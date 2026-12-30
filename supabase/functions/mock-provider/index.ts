// Mock financing provider (simulation only: no real credit check or decision).
// It stands in for an external provider during the pilot:
//
//   AUT-07 posts { run_id, payload } here through pg_net (service key). The
//   mock answers 202, then sends signed status updates to the platform's
//   finance-webhook: first "under_review", and after delay_seconds a decision
//   from the test rules in app_settings.mock_provider:
//     a required document type is missing   -> documents_missing
//     requested amount above decline_above  -> declined_in_simulation
//     otherwise                             -> approved_in_simulation
//   { simulate: { application_id, status, ... } } (admin, through
//   simulate_provider_status) sends that one status, to demo every response.
//
// A real provider would replace this function; the webhook contract stays.
// Single file on purpose: it can be pasted into the dashboard's function editor.

import { createClient } from 'npm:@supabase/supabase-js@2';

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };

const url = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const db = createClient(url, serviceKey, { auth: { persistSession: false } });

const STATUSES = ['under_review', 'documents_missing', 'approved_in_simulation', 'declined_in_simulation'];

// Only the platform (service keys) may call the mock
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

interface Request07 {
  application_id: string;
  submission: number;
  requested_amount: number | null;
  currency: string;
  documents: string[];
  callback?: string;
}
interface Rules { required_documents: string[]; decline_above: number; delay_seconds: number }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const providerRef = (applicationId: string) => `MOCK-${applicationId.replace(/-/g, '').slice(0, 10).toUpperCase()}`;

async function rules(): Promise<Rules> {
  const { data } = await db.from('app_settings').select('value').eq('key', 'mock_provider').maybeSingle();
  const v = (data?.value ?? {}) as Partial<Rules>;
  return {
    required_documents: Array.isArray(v.required_documents) ? v.required_documents : [],
    decline_above: Number(v.decline_above ?? 300000),
    delay_seconds: Math.min(Math.max(Number(v.delay_seconds ?? 2), 0), 60),
  };
}

async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
}

// One signed status update to the platform's webhook, retried a few times
async function send(event: Record<string, unknown>, callback = 'finance-webhook') {
  const { data: secret, error } = await db.rpc('mock_provider_secret');
  if (error || !secret) throw new Error(`No webhook secret: ${error?.message ?? 'missing'}`);
  const body = JSON.stringify({ event_id: crypto.randomUUID(), sent_at: new Date().toISOString(), ...event });
  const signature = await hmacHex(secret as string, body);
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`${url}/functions/v1/${callback}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-provider-signature': signature },
        body,
      });
      const text = await res.text();
      if (res.ok) return;
      console.error(`Webhook answered ${res.status}: ${text.slice(0, 200)}`);
      if (res.status < 500) return; // refused: a retry would not help
    } catch (e) {
      console.error(`Webhook call failed: ${(e as Error).message}`);
    }
    await sleep(1000 * attempt);
  }
}

async function handleSubmission(runId: string, r: Request07) {
  const rule = await rules();
  const base = { application_id: r.application_id, submission: r.submission, provider_ref: providerRef(r.application_id) };
  await send({ ...base, request_id: runId, status: 'under_review', message: 'Application received by the mock provider' }, r.callback);
  await sleep(rule.delay_seconds * 1000);

  const missing = rule.required_documents.filter((d) => !(r.documents ?? []).includes(d));
  const amount = Number(r.requested_amount ?? 0);
  const decision = missing.length
    ? { status: 'documents_missing', message: `Missing documents: ${missing.join(', ')}` }
    : amount > rule.decline_above
      ? { status: 'declined_in_simulation', message: `Simulation rule: amounts above ${rule.decline_above} ${r.currency} are declined` }
      : { status: 'approved_in_simulation', message: `Approved in simulation for ${amount} ${r.currency}` };
  await send({ ...base, ...decision }, r.callback);
}

Deno.serve(async (req) => {
  if (!(await isServiceCall(req))) return Response.json({ error: 'Forbidden' }, { status: 403 });
  const body = await req.json().catch(() => null);

  if (body?.simulate) {
    const s = body.simulate;
    if (!s.application_id || !STATUSES.includes(s.status)) {
      return Response.json({ error: 'application_id and a known status are required' }, { status: 400 });
    }
    EdgeRuntime.waitUntil(send({
      application_id: s.application_id, submission: s.submission ?? null,
      provider_ref: s.provider_ref ?? providerRef(s.application_id), status: s.status, message: s.message ?? null,
    }).catch((e) => console.error(e)));
    return Response.json({ accepted: true }, { status: 202 });
  }

  const runId = body?.run_id;
  const payload = body?.payload as Request07 | undefined;
  if (!runId || !payload?.application_id) {
    return Response.json({ error: 'run_id and payload.application_id are required' }, { status: 400 });
  }
  // Answer at once (pg_net waits only a few seconds) and decide in the background
  EdgeRuntime.waitUntil(handleSubmission(runId, payload).catch((e) => console.error(e)));
  return Response.json({ accepted: true, provider_ref: providerRef(payload.application_id) }, { status: 202 });
});
