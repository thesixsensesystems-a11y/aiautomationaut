-- Day 2: read views for the frontend. security_invoker makes each view obey
-- the RLS policies of the person querying it.

create view public.entity_map_points
with (security_invoker = true) as
select
  e.id,
  e.external_ref,
  e.name,
  e.municipality,
  r.code              as region_code,
  extensions.st_y(e.geom) as lat,
  extensions.st_x(e.geom) as lng,
  o.score,
  coalesce(o.is_opportunity, false) as is_opportunity
from public.entities e
left join public.regions r on r.id = e.region_id
left join public.opportunities o on o.entity_id = e.id
where e.geom is not null;
