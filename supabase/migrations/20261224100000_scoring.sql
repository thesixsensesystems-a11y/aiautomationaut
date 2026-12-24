-- Day 4: AUT-02, rules-based opportunity scoring.
--
-- Every entity gets one score from 0 to 100 in public.opportunities:
--   points per rule    0..100, from the rule's config (see below)
--   score              sum(points x weight) / sum(weight) over the active rules
--   is_opportunity     score >= app_settings.opportunity_threshold
-- A rule whose value is missing scores 0 points; the breakdown says "missing".
--
-- Rule config (scoring_rules.config):
--   type       'linear'         min -> 0 points, max -> 100 points, clamped
--              'linear_inverse' min -> 100 points, max -> 0 points, clamped
--              'map'            {"values": {"A": 0, ...}} text value -> points
--   source     'entity'   read entities.attributes ->> criterion
--              'subunits' read every sub-unit's attributes ->> criterion (default)
--   aggregate  how sub-unit values combine: 'sum' (default), 'avg', 'min', 'max'.
--              For 'map' rules the mapped points are combined; 'max' = the worst
--              sub-unit decides.
--
-- When it runs (through the shared automation pattern, one run per statement):
--   entities inserted or updated, sub-units inserted, updated or deleted
--   scoring_rules changed, or the opportunity threshold changed -> rescore all
--
-- The criteria, weights, aggregation and threshold are PLACEHOLDERS until the
-- client's scoring input arrives (docs/open-inputs.md).

-- ---------------------------------------------------------------------------
-- Scoring itself: set-based, null = every entity. Returns the number scored.
-- ---------------------------------------------------------------------------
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
           round(case c.rtype
             when 'linear' then
               greatest(0, least(1, (c.value_num - c.vmin) / nullif(c.vmax - c.vmin, 0))) * 100
             when 'linear_inverse' then
               greatest(0, least(1, (c.vmax - c.value_num) / nullif(c.vmax - c.vmin, 0))) * 100
             when 'map' then least(100, greatest(0, c.map_points))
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

-- ---------------------------------------------------------------------------
-- AUT-02 handler: payload {"entity_ids": [...]} or {"all": true}
-- ---------------------------------------------------------------------------
create or replace function automation.aut02_score(p_run uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payload jsonb;
  v_ids     uuid[];
  v_count   int;
begin
  select payload into v_payload from public.automation_runs where id = p_run;
  if coalesce((v_payload ->> 'all')::boolean, false) then
    v_count := automation.score_entities(null);
  else
    select array_agg(value::uuid) into v_ids from jsonb_array_elements_text(v_payload -> 'entity_ids');
    v_count := automation.score_entities(coalesce(v_ids, '{}'));
  end if;
  return jsonb_build_object('scored', v_count);
end;
$$;

insert into automation.handlers (automation, kind, target, description)
values ('AUT-02', 'sql', 'automation.aut02_score', 'Scores entities against the scoring rules');

-- Start one AUT-02 run for a set of entity ids (or all). Each statement is its
-- own event, so the key includes the transaction and the statement's time.
create or replace function automation.request_scoring(p_source text, p_entity_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payload jsonb;
begin
  if p_entity_ids is not null and cardinality(p_entity_ids) = 0 then
    return;
  end if;
  -- very large sets: rescoring everything is as fast and keeps the run log small
  v_payload := case when p_entity_ids is null or cardinality(p_entity_ids) > 5000
                    then jsonb_build_object('all', true, 'source', p_source)
                    else jsonb_build_object('entity_ids', to_jsonb(p_entity_ids), 'source', p_source) end;
  perform automation.run('AUT-02',
    format('%s:%s:%s', p_source, txid_current(), clock_timestamp()), v_payload);
end;
$$;

-- ---------------------------------------------------------------------------
-- Triggers (statement level, with transition tables)
-- ---------------------------------------------------------------------------
create or replace function automation.on_entities_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform automation.request_scoring('entities',
    (select coalesce(array_agg(distinct id), '{}') from changed_rows));
  return null;
end;
$$;

create trigger entities_score_on_insert
  after insert on public.entities
  referencing new table as changed_rows
  for each statement execute function automation.on_entities_changed();
create trigger entities_score_on_update
  after update on public.entities
  referencing new table as changed_rows
  for each statement execute function automation.on_entities_changed();

create or replace function automation.on_subunits_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform automation.request_scoring('subunits',
    (select coalesce(array_agg(distinct c.entity_id), '{}')
       from changed_rows c
      where exists (select 1 from public.entities e where e.id = c.entity_id)));
  return null;
end;
$$;

create trigger subunits_score_on_insert
  after insert on public.subunits
  referencing new table as changed_rows
  for each statement execute function automation.on_subunits_changed();
create trigger subunits_score_on_update
  after update on public.subunits
  referencing new table as changed_rows
  for each statement execute function automation.on_subunits_changed();
create trigger subunits_score_on_delete
  after delete on public.subunits
  referencing old table as changed_rows
  for each statement execute function automation.on_subunits_changed();

create or replace function automation.on_scoring_config_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform automation.request_scoring(tg_table_name, null);
  return null;
end;
$$;

create trigger scoring_rules_rescore
  after insert or update or delete on public.scoring_rules
  for each statement execute function automation.on_scoring_config_changed();
create trigger threshold_rescore
  after insert or update on public.app_settings
  for each row
  when (new.key = 'opportunity_threshold')
  execute function automation.on_scoring_config_changed();

-- ---------------------------------------------------------------------------
-- Admin: rescore everything on demand
-- ---------------------------------------------------------------------------
create or replace function public.rescore_all()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run uuid;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can rescore' using errcode = '42501';
  end if;
  v_run := automation.run('AUT-02', format('manual:%s:%s', txid_current(), clock_timestamp()),
                          jsonb_build_object('all', true, 'source', 'manual'));
  return v_run;
end;
$$;
revoke execute on function public.rescore_all() from public, anon;
grant execute on function public.rescore_all() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Ranked opportunity list (also feeds the map). security_invoker: each user
-- ranks only the rows RLS lets them see.
-- ---------------------------------------------------------------------------
create view public.opportunity_ranking
with (security_invoker = true) as
select
  e.id,
  e.external_ref,
  e.name,
  e.address,
  e.municipality,
  e.region_id,
  r.code                   as region_code,
  r.name                   as region_name,
  extensions.st_y(e.geom)  as lat,
  extensions.st_x(e.geom)  as lng,
  (select count(*) from public.subunits s where s.entity_id = e.id)::int as subunit_count,
  o.score,
  coalesce(o.is_opportunity, false) as is_opportunity,
  o.score_breakdown,
  o.scored_at,
  rank() over (order by o.score desc nulls last)                        as rank_overall,
  rank() over (partition by e.region_id order by o.score desc nulls last) as rank_in_region
from public.entities e
left join public.regions r on r.id = e.region_id
left join public.opportunities o on o.entity_id = e.id;

-- Summary per region for the filters and the dashboard
create view public.region_opportunity_summary
with (security_invoker = true) as
select
  r.id   as region_id,
  r.code as region_code,
  r.name as region_name,
  count(e.id)::int                                   as entities,
  count(o.entity_id) filter (where o.is_opportunity)::int as opportunities,
  round(avg(o.score), 1)                             as avg_score,
  max(o.score)                                       as max_score
from public.regions r
left join public.entities e on e.region_id = r.id
left join public.opportunities o on o.entity_id = e.id
group by r.id, r.code, r.name;

grant select on public.opportunity_ranking, public.region_opportunity_summary to authenticated, service_role;

grant execute on all functions in schema automation to service_role;

-- ---------------------------------------------------------------------------
-- Placeholder rules on projects seeded before Day 4: say where each value
-- comes from (no-op on a fresh database, where seed.sql runs afterwards)
-- ---------------------------------------------------------------------------
update public.scoring_rules set config = config || '{"source": "subunits", "aggregate": "sum"}'
 where criterion in ('area_m2', 'annual_consumption') and not config ? 'source';
update public.scoring_rules set config = config || '{"source": "entity"}'
 where criterion = 'building_year' and not config ? 'source';
update public.scoring_rules set config = config || '{"source": "subunits", "aggregate": "max"}'
 where criterion = 'energy_label' and not config ? 'source';

-- Score whatever is already there
select automation.score_entities(null);
