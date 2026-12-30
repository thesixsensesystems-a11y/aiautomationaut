// AUT-08: receives status updates from the financing provider (in the pilot
// the mock-provider function). The request is trusted only if its
// x-provider-signature header is the HMAC-SHA256 of the raw body with the
// shared secret (Vault: finance_webhook_secret); the database checks that,
// drops old and repeated events, and applies the status.
//
// Public URL on purpose (the provider has no Supabase key): Verify JWT off.
// Single file on purpose: it can be pasted into the dashboard's function editor.

import { createClient } from 'npm:@supabase/supabase-js@2';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false } });
const MAX_BYTES = 64 * 1024;

Deno.serve(async (req) => {
  if (req.method !== 'POST') return Response.json({ error: 'POST only' }, { status: 405 });
  const body = await req.text();
  if (body.length > MAX_BYTES) return Response.json({ error: 'Too large' }, { status: 413 });

  const { data, error } = await db.rpc('finance_webhook_receive', {
    p_body: body,
    p_signature: req.headers.get('x-provider-signature'),
  });
  if (error) {
    console.error(`finance_webhook_receive: ${error.message}`);
    return Response.json({ error: 'Not processed, try again' }, { status: 500 });
  }
  if (!data?.accepted) {
    return Response.json({ error: data?.error ?? 'refused' }, { status: data?.error === 'bad signature' ? 401 : 400 });
  }
  return Response.json(data, { status: 200 });
});
