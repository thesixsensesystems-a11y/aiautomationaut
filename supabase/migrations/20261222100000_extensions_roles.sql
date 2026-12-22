-- Day 2: extensions, roles, profiles and access helpers.

create extension if not exists postgis with schema extensions;
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- ---------------------------------------------------------------------------
-- Roles
-- ---------------------------------------------------------------------------
create type public.app_role as enum ('admin', 'partner', 'customer');

-- Generic updated_at trigger, reused by every table that has the column.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Regions (partner territories, PostGIS polygons)
-- ---------------------------------------------------------------------------
create table public.regions (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,
  name        text not null,
  geom        extensions.geometry(MultiPolygon, 4326) not null,
  created_at  timestamptz not null default now()
);
create index regions_geom_idx on public.regions using gist (geom);

-- ---------------------------------------------------------------------------
-- Partners (30 in the pilot, one login each)
-- ---------------------------------------------------------------------------
create table public.partners (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid unique references auth.users (id) on delete set null,
  name        text not null,
  email       text not null unique,
  region_id   uuid references public.regions (id),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index partners_region_idx on public.partners (region_id);
create trigger partners_updated_at before update on public.partners
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Profiles: one per auth user. The role comes from app_metadata, which only
-- the service role can set, never from user-editable user_metadata.
-- ---------------------------------------------------------------------------
create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  role        public.app_role not null default 'customer',
  email       text,
  full_name   text,
  phone       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name, role)
  values (
    new.id,
    new.email,
    nullif(new.raw_user_meta_data ->> 'full_name', ''),
    coalesce((new.raw_app_meta_data ->> 'role')::public.app_role, 'customer')
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Auth often writes app_metadata in a second statement after the insert, and
-- an admin may change a role later, so keep profiles.role in step with it.
create or replace function public.sync_user_role()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles
     set role = coalesce((new.raw_app_meta_data ->> 'role')::public.app_role, 'customer')
   where id = new.id;
  return new;
end;
$$;

create trigger on_auth_user_role_changed
  after update of raw_app_meta_data on auth.users
  for each row
  when (old.raw_app_meta_data ->> 'role' is distinct from new.raw_app_meta_data ->> 'role')
  execute function public.sync_user_role();

-- ---------------------------------------------------------------------------
-- Access helpers used by row-level security policies
-- ---------------------------------------------------------------------------
create or replace function public.current_app_role()
returns public.app_role
language sql
stable
security definer
set search_path = ''
as $$
  select role from public.profiles where id = (select auth.uid());
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.current_app_role() = 'admin', false);
$$;

create or replace function public.current_partner_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select id from public.partners where user_id = (select auth.uid()) and active;
$$;

create or replace function public.current_partner_region_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select region_id from public.partners where user_id = (select auth.uid()) and active;
$$;
