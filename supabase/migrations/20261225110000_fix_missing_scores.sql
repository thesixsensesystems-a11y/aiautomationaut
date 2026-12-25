-- Fix: a missing value scored 100 points instead of 0 (AUT-02).
--
-- greatest() and least() skip NULLs, so least(1, NULL) is 1: a linear rule
-- with no value gave full points. The import scores entities once before their
-- sub-units arrive, so for a moment every new entity looked like an
-- opportunity and AUT-03 gave each one a case.
--
-- This migration
--   1. replaces automation.score_entities with the corrected formula,
--   2. rescores every entity through AUT-02 (logged), and
--   3. removes the cases the wrong scores created: cases of entities that are
--      not opportunities and that nobody has touched (status 'new', no
--      inquiries, no customer cases).

create or replace function automation.score_entities(p_entity_ids uuid[] default null)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_threshold numeric;
  v_count     int;
begin
  select (value #>> '{}')::numeric into v_threshold
    from public.app_settings where key = 'opportunity_threshold';
  v_threshold := coalesce(v_threshold, 60);

  with targets as (
    select e.id, e.attributes
      from public.entities e
     where p_entity_ids is null or e.id = any (p_entity_ids)
  ), rules as (
    select r.criterion, r.weight, r.config,
           coalesce(r.config ->> 'type', 'linear')       as rtype,
           coalesce(r.config ->> 'source', 'subunits')   as source,
           coalesce(r.config ->> 'aggregate',
                    case when r.config ->> 'type' = 'map' then 'max' else 'sum' end) as agg,
           (r.config ->> 'min')::numeric                 as vmin,
           (r.config ->> 'max')::numeric                 as vmax
      from public.scoring_rules r
     where r.active and r.weight > 0
  ), raw as (
    -- every source value for every (entity, rule): one row from the entity,
    -- or one per sub-unit
    select t.id as entity_id, r.criterion, t.attributes ->> r.criterion as txt
      from targets t join rules r on r.source = 'entity'
    union all
    select t.id, r.criterion, s.attributes ->> r.criterion
      from targets t
      join rules r on r.source = 'subunits'
      join public.subunits s on s.entity_id = t.id
  ), per_value as (
    select x.entity_id, x.criterion, x.txt,
           case when x.txt ~ '^[+-]?(\d+\.?\d*|\.\d+)$' then x.txt::numeric end as num,
           (r.config -> 'values' ->> upper(x.txt))::numeric                    as mapped
      from raw x join rules r using (criterion)
     where x.txt is not null
  ), combined as (
    -- one value per (entity, rule); linear rules combine values, map rules points
    select t.id as entity_id, r.criterion, r.weight, r.rtype, r.vmin, r.vmax,
           case r.agg when 'avg' then avg(v.num) when 'min' then min(v.num)
                      when 'max' then max(v.num) else sum(v.num) end          as value_num,
           case r.agg when 'avg' then avg(v.mapped) when 'min' then min(v.mapped)
                      when 'sum' then sum(v.mapped) else max(v.mapped) end    as map_points,
           count(v.txt)                                                      as n_values,
           (array_agg(v.txt order by v.mapped desc nulls last))[1]           as worst_text
      from targets t
      cross join rules r
      left join per_value v on v.entity_id = t.id and v.criterion = r.criterion
     group by t.id, r.criterion, r.weight, r.rtype, r.vmin, r.vmax, r.agg
  ), pointed as (
    select c.*,
           -- greatest/least skip NULLs, so a missing value must be caught first:
           -- least(1, NULL) is 1, which would give a missing value full points
           round(case
             when c.rtype in ('linear', 'linear_inverse') and c.value_num is null then null
             when c.rtype = 'map' and c.map_points is null then null
             when c.rtype = 'linear' then
               greatest(0, least(1, (c.value_num - c.vmin) / nullif(c.vmax - c.vmin, 0))) * 100
             when c.rtype = 'linear_inverse' then
               greatest(0, least(1, (c.vmax - c.value_num) / nullif(c.vmax - c.vmin, 0))) * 100
             when c.rtype = 'map' then least(100, greatest(0, c.map_points))
           end, 1) as points
      from combined c
  ), scored as (
    select p.entity_id,
           coalesce(round(sum(coalesce(p.points, 0) * p.weight) / nullif(sum(p.weight), 0), 1), 0) as score,
           jsonb_object_agg(p.criterion, jsonb_build_object(
             'value',  case when p.rtype = 'map' then to_jsonb(p.worst_text) else to_jsonb(p.value_num) end,
             'points', coalesce(p.points, 0),
             'weight', p.weight,
             'missing', p.points is null)) as breakdown
      from pointed p
     group by p.entity_id
  ), all_targets as (
    -- entities when no rule is active still get a (zero) score
    select t.id as entity_id, coalesce(s.score, 0) as score, coalesce(s.breakdown, '{}') as breakdown
      from targets t left join scored s on s.entity_id = t.id
  ), up as (
    insert into public.opportunities as o (entity_id, score, score_breakdown, is_opportunity, scored_at)
    select a.entity_id, a.score, a.breakdown, a.score >= v_threshold, now()
      from all_targets a
     order by a.entity_id
    on conflict (entity_id) do update
      set score           = excluded.score,
          score_breakdown = excluded.score_breakdown,
          is_opportunity  = excluded.is_opportunity,
          scored_at       = excluded.scored_at
    returning 1
  )
  select count(*) into v_count from up;

  return v_count;
end;
$$;

select automation.run('AUT-02', format('fix-missing-values:%s', clock_timestamp()),
                      '{"all": true, "source": "fix"}');

delete from public.cases c
 where c.status = 'new'
   and not exists (select 1 from public.opportunities o
                    where o.entity_id = c.entity_id and o.is_opportunity)
   and not exists (select 1 from public.inquiries i where i.case_id = c.id)
   and not exists (select 1 from public.customer_cases cc where cc.case_id = c.id);
