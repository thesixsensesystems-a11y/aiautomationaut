// Email sender for reminders (AUT-09). In the pilot email is SIMULATED: the
// message is stored in public.email_messages and marked "sent" with a SIM-
// reference; nothing leaves the platform. The admin reads the messages on the
// dashboard (Email outbox).
//
//   The EMAIL automation posts { run_id, payload: { email_id } } here through
//   pg_net with the service key (no address or text in the payload). The
//   function loads the message, "sends" it with the provider named in
//   app_settings.email and reports back with automation_report, so logging,
//   duplicate prevention and retry come from the shared automation pattern.
//
// A real provider (e.g. an SMTP relay or an email API) plugs in at send():
// set app_settings.email.provider to its name and add its key as a secret.
// Single file on purpose: it can be pasted into the dashboard's function editor.

import { createClient } from 'npm:@supabase/supabase-js@2';

const url = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const db = createClient(url, serviceKey, { auth: { persistSession: false } });

// Only the platform (service keys) may call this function
async function isServiceCall(req: Request): Promise<boolean> {
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return false;
  const keys = [serviceKey];
  try {
    keys.push(...Object.values(JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}')) as string[]);
  } catch { /* not set on this platform version */ }
  if (keys.includes(token)) return true;
  try {
    const claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (claims.role !== 'service_role') return false;
    const res = await fetch(`${url}/auth/v1/admin/users?per_page=1`,
      { headers: { apikey: token, Authorization: `Bearer ${token}` } });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

interface Email {
  id: string;
  to_address: string;
  subject: string;
  body: string;
  status: 'queued' | 'sent' | 'failed';
  provider_message_id: string | null;
}
interface EmailSettings { provider?: string; from_name?: string; from_address?: string }

// Returns the provider's message id. Only the simulated provider exists in the pilot.
async function send(email: Email, settings: EmailSettings): Promise<{ provider: string; id: string }> {
  const provider = settings.provider ?? 'simulated';
  if (provider === 'simulated') {
    return { provider, id: `SIM-${email.id.replace(/-/g, '').slice(0, 12).toUpperCase()}` };
  }
  throw new Error(`Email provider "${provider}" is not set up in this pilot (use "simulated")`);
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (!(await isServiceCall(req))) return json({ error: 'Unauthorized' }, 401);

  let runId: string | undefined;
  try {
    const body = await req.json();
    runId = body.run_id;
    const emailId = body.payload?.email_id;
    if (!runId || !emailId) return json({ error: 'run_id and payload.email_id are required' }, 400);

    const { data: email, error } = await db.from('email_messages')
      .select('id, to_address, subject, body, status, provider_message_id').eq('id', emailId).maybeSingle<Email>();
    if (error) throw new Error(error.message);
    if (!email) throw new Error(`Email ${emailId} not found`);

    // A retry after a successful send must not send twice
    if (email.status === 'sent') {
      await db.rpc('automation_report', { p_run: runId, p_ok: true,
        p_result: { email_id: email.id, provider_message_id: email.provider_message_id, already_sent: true } });
      return json({ ok: true, already_sent: true });
    }

    const { data: s } = await db.from('app_settings').select('value').eq('key', 'email').maybeSingle();
    const settings = (s?.value ?? {}) as EmailSettings;
    try {
      const sent = await send(email, settings);
      const { error: upErr } = await db.from('email_messages').update({
        status: 'sent', provider: sent.provider, provider_message_id: sent.id,
        from_address: settings.from_address ?? null, sent_at: new Date().toISOString(), error: null,
      }).eq('id', email.id);
      if (upErr) throw new Error(upErr.message);
      await db.rpc('automation_report', { p_run: runId, p_ok: true,
        p_result: { email_id: email.id, provider: sent.provider, provider_message_id: sent.id } });
      return json({ ok: true, provider_message_id: sent.id });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await db.from('email_messages').update({ status: 'failed', error: message }).eq('id', email.id);
      throw e;
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (runId) await db.rpc('automation_report', { p_run: runId, p_ok: false, p_error: message });
    return json({ ok: false, error: message }, 500);
  }
});
