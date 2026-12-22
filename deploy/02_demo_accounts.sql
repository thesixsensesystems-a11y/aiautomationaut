-- Creates the pilot demo accounts in the Supabase dashboard SQL Editor:
-- 1 admin, 30 partners (one per region R01..R30) and 2 customers.
-- Run AFTER 01_schema_and_seed.sql. Safe to run again: existing emails are skipped.
--
-- BEFORE RUNNING: on the line `demo_password constant text := ...` below,
-- put the demo password (at least 10 characters) between the quotes, in the
-- SQL Editor only. Do not save the password back into this file: the
-- repository is public. Test accounts only, never real people.
--
-- To use real partners instead of placeholders, edit the `partner_list` rows
-- (name, email, region code) before running.

do $$
declare
  demo_password constant text := 'CHANGE_ME';
  rec    record;
  uid    uuid;
begin
  -- the marker is split so that a "replace all" in the editor cannot alter this check
  if demo_password = 'CHANGE' || '_ME' or length(demo_password) < 10 then
    raise exception 'Set demo_password (line 1 of the DO block) to a password of at least 10 characters';
  end if;

  for rec in
    select * from (values
      ('admin@example.test',     'Pilot Admin',        'admin',    null),
      ('customer1@example.test', 'Demo Customer One',  'customer', null),
      ('customer2@example.test', 'Demo Customer Two',  'customer', null)
    ) as t(email, full_name, role, region_code)
    union all
    select format('partner%s@example.test', lpad(n::text, 2, '0')),
           format('Partner %s', lpad(n::text, 2, '0')),
           'partner',
           format('R%s', lpad(n::text, 2, '0'))
    from generate_series(1, 30) as n
  loop
    select id into uid from auth.users where email = rec.email;

    if uid is null then
      uid := gen_random_uuid();
      insert into auth.users (
        instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
        confirmation_token, recovery_token, email_change, email_change_token_new,
        email_change_token_current, phone_change, phone_change_token, reauthentication_token)
      values (
        '00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated',
        rec.email, extensions.crypt(demo_password, extensions.gen_salt('bf')), now(),
        jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email'), 'role', rec.role),
        jsonb_build_object('full_name', rec.full_name), now(), now(),
        '', '', '', '', '', '', '', '');

      insert into auth.identities (
        id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
      values (
        gen_random_uuid(), uid, uid::text, 'email',
        jsonb_build_object('sub', uid::text, 'email', rec.email, 'email_verified', true),
        now(), now(), now());
    end if;

    if rec.role = 'partner' then
      insert into public.partners (user_id, name, email, region_id)
      select uid, rec.full_name, rec.email, r.id
      from public.regions r where r.code = rec.region_code
      on conflict (email) do update set user_id = excluded.user_id, region_id = excluded.region_id;
    end if;
  end loop;
end;
$$;

select role, count(*) from public.profiles group by role order by role;
