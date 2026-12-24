-- Local seed data, loaded by `supabase db reset`.
-- Everything here is a PLACEHOLDER until the client inputs arrive
-- (see docs/open-inputs.md): regions, scoring rules, threshold and consent text.

-- ---------------------------------------------------------------------------
-- 30 partner regions: a 6 x 5 grid over a placeholder bounding box.
-- Replace with the client's real region polygons. Keep the same bounding box
-- as scripts/generate-test-data.mjs (BBOX) so the test records fall inside.
-- ---------------------------------------------------------------------------
do $$
declare
  min_lon constant numeric := 4.0;
  min_lat constant numeric := 51.5;
  max_lon constant numeric := 6.8;
  max_lat constant numeric := 53.2;
  cols    constant int := 6;
  rows_n  constant int := 5;
  dx numeric := (max_lon - min_lon) / cols;
  dy numeric := (max_lat - min_lat) / rows_n;
  c int; r int; n int := 0;
begin
  for r in 0 .. rows_n - 1 loop
    for c in 0 .. cols - 1 loop
      n := n + 1;
      insert into public.regions (code, name, geom)
      values (
        format('R%s', lpad(n::text, 2, '0')),
        format('Region %s', lpad(n::text, 2, '0')),
        extensions.st_multi(extensions.st_makeenvelope(
          min_lon + c * dx, min_lat + r * dy,
          min_lon + (c + 1) * dx, min_lat + (r + 1) * dy, 4326))
      );
    end loop;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
insert into public.app_settings (key, value, description) values
  ('opportunity_threshold', '60', 'Score (0-100) at or above which an entity is an opportunity'),
  ('functions_base_url', '"http://host.docker.internal:54321/functions/v1"',
   'Base URL pg_net uses to call Edge Functions. Local default; set to https://<ref>.supabase.co/functions/v1 in production'),
  ('reminder_after_days', '3', 'Days before an open task gets a reminder (AUT-09)'),
  ('escalate_after_days', '7', 'Days before an open task is escalated to admin (AUT-09)');

-- ---------------------------------------------------------------------------
-- Placeholder scoring rules (weights sum to 1.0). Config keys are explained
-- at the top of supabase/migrations/*_scoring.sql.
-- ---------------------------------------------------------------------------
insert into public.scoring_rules (criterion, weight, config) values
  ('area_m2',            0.35, '{"type": "linear", "min": 100, "max": 5000, "source": "subunits", "aggregate": "sum"}'),
  ('annual_consumption', 0.35, '{"type": "linear", "min": 10000, "max": 500000, "source": "subunits", "aggregate": "sum"}'),
  ('building_year',      0.15, '{"type": "linear_inverse", "min": 1950, "max": 2020, "source": "entity"}'),
  ('energy_label',       0.15, '{"type": "map", "values": {"A": 0, "B": 20, "C": 40, "D": 60, "E": 80, "F": 90, "G": 100}, "source": "subunits", "aggregate": "max"}');

-- ---------------------------------------------------------------------------
-- Placeholder consent text (replace with the legally approved version)
-- ---------------------------------------------------------------------------
insert into public.consent_texts (consent_type, version, body) values
  ('data_processing', 1, 'PLACEHOLDER - replace with the consent text approved by legal.'),
  ('finance_application', 1, 'PLACEHOLDER - replace with the consent text approved by legal.');
