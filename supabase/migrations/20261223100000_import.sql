-- Day 3: AUT-01, CSV/JSON import.
--
-- Flow: the admin uploads a file to the 'imports' bucket and inserts a row in
-- import_batches. The trigger below starts AUT-01, which calls the Edge
-- Function 'import-records'. That function parses, cleans and validates the
-- rows, then hands the valid ones to public.import_apply, which writes
-- everything in one transaction.
--
-- PLACEHOLDER duplicate rule (see docs/open-inputs.md): an entity is identified
-- by external_ref, a sub-unit by (external_ref, subunit_ref). The last row wins.

alter table public.import_batches
  add column file_name          text,                    -- original name, for display
  add column rows_duplicate     int not null default 0,  -- repeated within the file
  add column rows_unchanged     int not null default 0,  -- already stored, identical
  add column entities_created   int not null default 0,
  add column entities_updated   int not null default 0,
  add column entities_no_region int not null default 0,  -- outside every region
  alter column created_by set default auth.uid();
-- rows_total = created + updated + unchanged + duplicate + rejected

-- ---------------------------------------------------------------------------
-- Write the validated rows and complete the batch. All or nothing, and safe to
-- repeat: importing the same file again changes nothing.
-- p_rows: [{row_no, external_ref, entity_name, address, postal_code,
--           municipality, lat, lng, entity_attributes, subunit_ref,
--           subunit_name, subunit_attributes}]
-- p_errors: [{row, external_ref, reasons[]}] for the rejected rows
-- ---------------------------------------------------------------------------
create or replace function public.import_apply(
  p_batch uuid, p_rows jsonb, p_rows_total int, p_rows_rejected int, p_errors jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '120s'
as $$
declare
  v_valid            int := jsonb_array_length(p_rows);
  v_unique           int;
  v_created          int;
  v_updated          int;
  v_entities_created int;
  v_entities_updated int;
  v_updated_refs     text[];
  v_no_region        int;
  b                  public.import_batches;
begin
  -- one import at a time, so two files cannot deadlock on the same entities
  perform pg_advisory_xact_lock(hashtext('AUT-01'));

  with src as (
    select distinct on (r.external_ref) r.*,
           extensions.st_setsrid(extensions.st_makepoint(r.lng, r.lat), 4326) as geom
      from jsonb_to_recordset(p_rows) as r(
        row_no int, external_ref text, entity_name text, address text, postal_code text,
        municipality text, lat float8, lng float8, entity_attributes jsonb)
     order by r.external_ref, r.row_no desc
  ), up as (
    insert into public.entities as e
      (external_ref, name, address, postal_code, municipality, region_id, geom, attributes, import_batch_id)
    select s.external_ref, s.entity_name, s.address, s.postal_code, s.municipality,
           (select g.id from public.regions g
             where extensions.st_covers(g.geom, s.geom) order by g.code limit 1),
           s.geom, coalesce(s.entity_attributes, '{}'), p_batch
      from src s
     order by s.external_ref
    on conflict (external_ref) do update
      -- an empty optional field in the file does not erase a stored value
      set name            = excluded.name,
          address         = coalesce(excluded.address, e.address),
          postal_code     = coalesce(excluded.postal_code, e.postal_code),
          municipality    = coalesce(excluded.municipality, e.municipality),
          region_id       = excluded.region_id,
          geom            = excluded.geom,
          attributes      = e.attributes || excluded.attributes,
          import_batch_id = excluded.import_batch_id
      where e.name         is distinct from excluded.name
         or e.address      is distinct from coalesce(excluded.address, e.address)
         or e.postal_code  is distinct from coalesce(excluded.postal_code, e.postal_code)
         or e.municipality is distinct from coalesce(excluded.municipality, e.municipality)
         or e.region_id    is distinct from excluded.region_id
         or extensions.st_x(e.geom) is distinct from extensions.st_x(excluded.geom)
         or extensions.st_y(e.geom) is distinct from extensions.st_y(excluded.geom)
         or e.attributes   is distinct from e.attributes || excluded.attributes
    returning e.external_ref, (e.xmax = 0) as inserted
  )
  select count(*) filter (where inserted),
         count(*) filter (where not inserted),
         coalesce(array_agg(external_ref) filter (where not inserted), '{}')
    into v_entities_created, v_entities_updated, v_updated_refs
    from up;

  with src as (
    select distinct on (r.external_ref, r.subunit_ref) r.*, e.id as entity_id
      from jsonb_to_recordset(p_rows) as r(
        row_no int, external_ref text, subunit_ref text, subunit_name text, subunit_attributes jsonb)
      join public.entities e on e.external_ref = r.external_ref
     order by r.external_ref, r.subunit_ref, r.row_no desc
  ), up as (
    insert into public.subunits as u (entity_id, external_ref, name, attributes)
    select s.entity_id, s.subunit_ref, s.subunit_name, coalesce(s.subunit_attributes, '{}')
      from src s
     order by s.external_ref, s.subunit_ref
    on conflict (entity_id, external_ref) do update
      set name       = coalesce(excluded.name, u.name),
          attributes = u.attributes || excluded.attributes
      where u.name       is distinct from coalesce(excluded.name, u.name)
         or u.attributes is distinct from u.attributes || excluded.attributes
    returning u.entity_id, u.external_ref, (u.xmax = 0) as inserted
  )
  -- a row counts as updated when its sub-unit or its entity changed
  select count(*),
         count(*) filter (where up.inserted),
         count(*) filter (where not up.inserted
                             or (up.inserted is null and s.external_ref = any (v_updated_refs)))
    into v_unique, v_created, v_updated
    from src s
    left join up on up.entity_id = s.entity_id and up.external_ref = s.subunit_ref;

  select count(*) into v_no_region
    from public.entities e
   where e.region_id is null
     and e.external_ref in (select r ->> 'external_ref' from jsonb_array_elements(p_rows) r);

  update public.import_batches
     set status             = 'completed',
         rows_total         = p_rows_total,
         rows_rejected      = p_rows_rejected,
         rows_duplicate     = v_valid - v_unique,
         rows_created       = v_created,
         rows_updated       = v_updated,
         rows_unchanged     = v_unique - v_created - v_updated,
         entities_created   = v_entities_created,
         entities_updated   = v_entities_updated,
         entities_no_region = v_no_region,
         errors             = p_errors
   where id = p_batch
  returning * into b;
  if not found then
    raise exception 'Import batch % does not exist', p_batch;
  end if;

  return to_jsonb(b) - array['errors', 'created_by', 'created_at', 'updated_at', 'file_path', 'file_format'];
end;
$$;
revoke execute on function public.import_apply(uuid, jsonb, int, int, jsonb) from public, anon, authenticated;
grant execute on function public.import_apply(uuid, jsonb, int, int, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- Start AUT-01 for every new batch
-- ---------------------------------------------------------------------------
insert into automation.handlers (automation, kind, target, description)
values ('AUT-01', 'http', 'import-records', 'Imports an uploaded CSV/JSON file');

create or replace function automation.on_import_batch_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform automation.run('AUT-01', 'import:' || new.id, jsonb_build_object('batch_id', new.id));
  return null;
end;
$$;
create trigger import_batches_start_import
  after insert on public.import_batches
  for each row execute function automation.on_import_batch_created();

-- A failed run (function unreachable, timeout, crash) shows on the batch too.
-- The retry job picks it up again and a later success overwrites this.
create or replace function automation.on_import_run_failed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.import_batches
     set status = 'failed',
         errors = jsonb_build_array(jsonb_build_object('reasons', jsonb_build_array(new.last_error)))
   where id = (new.payload ->> 'batch_id')::uuid
     and status <> 'completed';
  return null;
end;
$$;
create trigger automation_runs_import_failed
  after update of status on public.automation_runs
  for each row
  when (new.automation = 'AUT-01' and new.status in ('failed', 'dead'))
  execute function automation.on_import_run_failed();
