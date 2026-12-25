// AUT-03-QR: draws the QR code for each case. The code opens the case's public
// page, <public_site_url>/c/<public_slug>, and is stored as an SVG in the public
// 'qr-codes' bucket. Called by the automation pattern through pg_net with
// { run_id }; reports the outcome with public.automation_report. Service role only.
//
// Single file on purpose: it can be pasted into the dashboard's function editor.

import { createClient } from 'npm:@supabase/supabase-js@2';
import QRCode from 'npm:qrcode@1.5.4';

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };

const CHUNK = 100;       // cases per database round trip
const PARALLEL = 8;      // uploads at the same time

const url = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const db = createClient(url, serviceKey, { auth: { persistSession: false } });

// The platform's JWT check is off (config.jsonc): it would let any signed-in
// user through and refuses the new sb_secret_ keys. Only service keys pass here.
async function isServiceCall(req: Request): Promise<boolean> {
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return false;
  const keys = [serviceKey];
  try {
    keys.push(...Object.values(JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}')) as string[]);
  } catch { /* not set on this platform version */ }
  if (keys.includes(token)) return true;
  // A legacy JWT service key may differ from the key this platform injects:
  // accept it only if it claims service_role and Auth's admin API takes it.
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

async function report(runId: string, ok: boolean, result: unknown, error: string | null) {
  const res = await db.rpc('automation_report', { p_run: runId, p_ok: ok, p_result: result, p_error: error });
  if (res.error) console.error(`Run ${runId}: could not report: ${res.error.message}`);
}

interface CaseRow { id: string; public_slug: string }

async function loadCases(payload: { all?: boolean; case_ids?: string[] }): Promise<CaseRow[]> {
  const rows: CaseRow[] = [];
  if (payload.all) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from('cases').select('id, public_slug')
        .order('id').range(from, from + 999);
      if (error) throw new Error(`Loading cases: ${error.message}`);
      rows.push(...data);
      if (data.length < 1000) break;
    }
  } else {
    const ids = payload.case_ids ?? [];
    for (let i = 0; i < ids.length; i += CHUNK) {
      const { data, error } = await db.from('cases').select('id, public_slug').in('id', ids.slice(i, i + CHUNK));
      if (error) throw new Error(`Loading cases: ${error.message}`);
      rows.push(...data);
    }
  }
  return rows;
}

async function drawAll(payload: { all?: boolean; case_ids?: string[] }) {
  const { data: setting, error } = await db.from('app_settings').select('value')
    .eq('key', 'public_site_url').maybeSingle();
  if (error) throw new Error(`Reading public_site_url: ${error.message}`);
  const site = String(setting?.value ?? '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(site)) throw new Error('Set the public_site_url setting to the frontend address');

  const cases = await loadCases(payload);
  for (let i = 0; i < cases.length; i += CHUNK) {
    const chunk = cases.slice(i, i + CHUNK);
    const saved: { id: string; path: string }[] = [];
    for (let j = 0; j < chunk.length; j += PARALLEL) {
      await Promise.all(chunk.slice(j, j + PARALLEL).map(async (c) => {
        const svg = await QRCode.toString(`${site}/c/${c.public_slug}`,
          { type: 'svg', errorCorrectionLevel: 'M', margin: 2, width: 512 });
        const path = `${c.public_slug}.svg`;
        const up = await db.storage.from('qr-codes')
          .upload(path, new Blob([svg], { type: 'image/svg+xml' }), { upsert: true, contentType: 'image/svg+xml' });
        if (up.error) throw new Error(`Storing ${path}: ${up.error.message}`);
        saved.push({ id: c.id, path });
      }));
    }
    const res = await db.rpc('case_qr_saved', { p_items: saved });
    if (res.error) throw new Error(`Saving QR paths: ${res.error.message}`);
  }
  return { generated: cases.length, site };
}

Deno.serve(async (req) => {
  if (!(await isServiceCall(req))) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const { run_id: runId } = await req.json().catch(() => ({}));
  if (!runId) return Response.json({ error: 'run_id is required' }, { status: 400 });

  // Trust the logged run, not the request body
  const { data: run } = await db.from('automation_runs').select('payload')
    .eq('id', runId).eq('automation', 'AUT-03-QR').eq('status', 'running').maybeSingle();
  if (!run) return Response.json({ error: 'No such running AUT-03-QR run' }, { status: 409 });

  // Answer at once (pg_net waits only 5 seconds) and finish in the background
  EdgeRuntime.waitUntil(
    drawAll(run.payload)
      .then((result) => report(runId, true, result, null))
      .catch((e) => report(runId, false, null, e instanceof Error ? e.message : String(e))),
  );
  return Response.json({ accepted: true }, { status: 202 });
});
