-- Day 2: storage buckets and their access rules.
--   imports    private, admin only (CSV/JSON uploads for AUT-01)
--   documents  private, path '<customer_case_id>/<file>', case parties only
--   qr-codes   public read, written by the QR Edge Function (service role)

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('imports',   'imports',   false, 52428800, array['text/csv', 'application/json', 'text/plain']),
  ('documents', 'documents', false, 20971520, array['application/pdf', 'image/png', 'image/jpeg']),
  ('qr-codes',  'qr-codes',  true,  1048576,  array['image/png', 'image/svg+xml'])
on conflict (id) do nothing;

create policy "admin manages imports" on storage.objects
  for all to authenticated
  using (bucket_id = 'imports' and public.is_admin())
  with check (bucket_id = 'imports' and public.is_admin());

create policy "case parties read documents" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'documents'
    and public.can_access_customer_case(((storage.foldername(name))[1])::uuid));

create policy "case parties upload documents" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'documents'
    and public.can_access_customer_case(((storage.foldername(name))[1])::uuid));
