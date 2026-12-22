-- Day 2: domain data model.
-- Field lists are placeholders until the client's field definitions arrive
-- (see docs/open-inputs.md). Client-specific fields go in the `attributes`
-- jsonb columns so the schema stays stable while the definitions settle.

-- ---------------------------------------------------------------------------
-- Settings and frozen business rules
-- ---------------------------------------------------------------------------
create table public.app_settings (
  key         text primary key,
  value       jsonb not null,
  description text,
  updated_at  timestamptz not null default now()
);
create trigger app_settings_updated_at before update on public.app_settings
  for each row execute function public.set_updated_at();

create table public.scoring_rules (
  id          uuid primary key default gen_random_uuid(),
  criterion   text not null unique,       -- e.g. 'area_m2'
  weight      numeric not null check (weight >= 0),
  config      jsonb not null default '{}', -- thresholds / bands per criterion
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Import (AUT-01)
-- ---------------------------------------------------------------------------
create type public.import_status as enum ('uploaded', 'processing', 'completed', 'failed');

create table public.import_batches (
  id            uuid primary key default gen_random_uuid(),
  file_path     text not null,              -- storage path in the 'imports' bucket
  file_format   text not null check (file_format in ('csv', 'json')),
  status        public.import_status not null default 'uploaded',
  rows_total    int not null default 0,
  rows_created  int not null default 0,
  rows_updated  int not null default 0,
  rows_rejected int not null default 0,
  errors        jsonb not null default '[]',
  created_by    uuid references auth.users (id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create trigger import_batches_updated_at before update on public.import_batches
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Entities (primary entity) and sub-units
-- ---------------------------------------------------------------------------
create table public.entities (
  id              uuid primary key default gen_random_uuid(),
  external_ref    text not null unique,     -- duplicate rule placeholder: one row per external_ref
  name            text not null,
  address         text,
  postal_code     text,
  municipality    text,
  region_id       uuid references public.regions (id),
  geom            extensions.geometry(Point, 4326),
  attributes      jsonb not null default '{}',
  image_analysis  jsonb,                    -- placeholder only (drone/satellite is out of scope)
  import_batch_id uuid references public.import_batches (id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index entities_geom_idx on public.entities using gist (geom);
create index entities_region_idx on public.entities (region_id);
create trigger entities_updated_at before update on public.entities
  for each row execute function public.set_updated_at();

create table public.subunits (
  id            uuid primary key default gen_random_uuid(),
  entity_id     uuid not null references public.entities (id) on delete cascade,
  external_ref  text not null,
  name          text,
  attributes    jsonb not null default '{}',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (entity_id, external_ref)
);
create trigger subunits_updated_at before update on public.subunits
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Opportunities and scoring (AUT-02)
-- ---------------------------------------------------------------------------
create table public.opportunities (
  id              uuid primary key default gen_random_uuid(),
  entity_id       uuid not null unique references public.entities (id) on delete cascade,
  score           numeric not null default 0,
  score_breakdown jsonb not null default '{}',
  is_opportunity  boolean not null default false,  -- score >= threshold
  scored_at       timestamptz not null default now()
);
create index opportunities_score_idx on public.opportunities (score desc);

-- ---------------------------------------------------------------------------
-- Digital cases, public page and QR (AUT-03)
-- ---------------------------------------------------------------------------
create type public.case_status as enum ('new', 'contacted', 'in_progress', 'won', 'lost', 'closed');

create sequence public.case_number_seq;

create table public.cases (
  id           uuid primary key default gen_random_uuid(),
  case_number  text not null unique
               default 'CASE-' || lpad(nextval('public.case_number_seq')::text, 6, '0'),
  entity_id    uuid not null unique references public.entities (id) on delete cascade,
  public_slug  text not null unique default encode(extensions.gen_random_bytes(9), 'hex'),
  qr_path      text,                       -- storage path in the 'qr-codes' bucket
  partner_id   uuid references public.partners (id),
  status       public.case_status not null default 'new',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index cases_partner_idx on public.cases (partner_id);
create trigger cases_updated_at before update on public.cases
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Website inquiries (AUT-04)
-- ---------------------------------------------------------------------------
create type public.inquiry_status as enum ('new', 'assigned', 'contacted', 'converted', 'rejected');

create table public.inquiries (
  id          uuid primary key default gen_random_uuid(),
  case_id     uuid references public.cases (id),
  name        text not null,
  email       text not null,
  phone       text,
  message     text,
  address     text,
  geom        extensions.geometry(Point, 4326),
  region_id   uuid references public.regions (id),
  partner_id  uuid references public.partners (id),
  status      public.inquiry_status not null default 'new',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index inquiries_partner_idx on public.inquiries (partner_id);
create trigger inquiries_updated_at before update on public.inquiries
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Customer cases: one per customer per sub-unit, several under one entity (AUT-05)
-- ---------------------------------------------------------------------------
create type public.customer_case_status as enum ('open', 'proposal_sent', 'accepted', 'financing', 'closed');

create table public.customer_cases (
  id           uuid primary key default gen_random_uuid(),
  entity_id    uuid not null references public.entities (id),
  subunit_id   uuid references public.subunits (id),
  customer_id  uuid not null references public.profiles (id) on delete cascade,
  case_id      uuid references public.cases (id),
  partner_id   uuid references public.partners (id),
  status       public.customer_case_status not null default 'open',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (customer_id, subunit_id)
);
create index customer_cases_customer_idx on public.customer_cases (customer_id);
create index customer_cases_partner_idx on public.customer_cases (partner_id);
create trigger customer_cases_updated_at before update on public.customer_cases
  for each row execute function public.set_updated_at();

-- Access helper: admin, the owning customer, or the assigned partner.
create or replace function public.can_access_customer_case(p_customer_case_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.customer_cases cc
    where cc.id = p_customer_case_id
      and (
        public.is_admin()
        or cc.customer_id = (select auth.uid())
        or cc.partner_id = public.current_partner_id()
      )
  );
$$;

-- ---------------------------------------------------------------------------
-- Proposals, versioned (AUT-06)
-- ---------------------------------------------------------------------------
create type public.proposal_status as enum ('draft', 'sent', 'accepted', 'rejected', 'superseded');

create table public.proposals (
  id                uuid primary key default gen_random_uuid(),
  customer_case_id  uuid not null references public.customer_cases (id) on delete cascade,
  version           int not null,
  assumptions       jsonb not null default '{}',
  scenarios         jsonb not null default '[]',
  total_price       numeric,
  total_value       numeric,
  status            public.proposal_status not null default 'draft',
  created_by        uuid references auth.users (id),
  created_at        timestamptz not null default now(),
  unique (customer_case_id, version)
);

-- ---------------------------------------------------------------------------
-- Documents and consents
-- ---------------------------------------------------------------------------
create table public.documents (
  id                uuid primary key default gen_random_uuid(),
  customer_case_id  uuid not null references public.customer_cases (id) on delete cascade,
  doc_type          text not null,
  storage_path      text not null unique,  -- '<customer_case_id>/<file>' in the 'documents' bucket
  uploaded_by       uuid references auth.users (id) default auth.uid(),
  created_at        timestamptz not null default now()
);

create table public.consent_texts (
  id            uuid primary key default gen_random_uuid(),
  consent_type  text not null,
  version       int not null,
  body          text not null,
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  unique (consent_type, version)
);

-- Consent is a record (text version, time, user), not a legal e-signature.
create table public.consents (
  id                uuid primary key default gen_random_uuid(),
  customer_case_id  uuid not null references public.customer_cases (id) on delete cascade,
  user_id           uuid not null references auth.users (id) default auth.uid(),
  consent_text_id   uuid not null references public.consent_texts (id),
  given_at          timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Financing via the Mock Provider (AUT-07, AUT-08)
-- ---------------------------------------------------------------------------
create table public.finance_applications (
  id                uuid primary key default gen_random_uuid(),
  customer_case_id  uuid not null references public.customer_cases (id) on delete cascade,
  proposal_id       uuid references public.proposals (id),
  status            text not null default 'draft',  -- mock statuses come from the client inputs
  provider_ref      text unique,
  payload           jsonb not null default '{}',
  submitted_at      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create trigger finance_applications_updated_at before update on public.finance_applications
  for each row execute function public.set_updated_at();

create table public.finance_status_events (
  id              uuid primary key default gen_random_uuid(),
  application_id  uuid not null references public.finance_applications (id) on delete cascade,
  status          text not null,
  raw             jsonb not null default '{}',
  received_at     timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Tasks: partner follow-ups, reminders, escalations, admin tasks (AUT-09)
-- ---------------------------------------------------------------------------
create type public.task_status as enum ('open', 'done', 'cancelled');

create table public.tasks (
  id                uuid primary key default gen_random_uuid(),
  title             text not null,
  description       text,
  assignee_role     public.app_role not null default 'partner',
  partner_id        uuid references public.partners (id),
  related_table     text,
  related_id        uuid,
  due_at            timestamptz,
  status            public.task_status not null default 'open',
  escalation_level  int not null default 0,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index tasks_partner_idx on public.tasks (partner_id) where status = 'open';
create trigger tasks_updated_at before update on public.tasks
  for each row execute function public.set_updated_at();
