// AUT-01: imports one uploaded CSV/JSON file.
// Called by the automation pattern through pg_net with { run_id }; reports the
// outcome with public.automation_report. Service role only.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { FileError, parseFile } from './rows.ts';

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };

const MAX_STORED_ERRORS = 1000;

const url = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const db = createClient(url, serviceKey, { auth: { persistSession: false } });

// The platform's JWT check is off (config.jsonc): it would let any signed-in
// user through and refuses the new sb_secret_ keys. Only secret keys pass here.
function isServiceCall(req: Request): boolean {
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return false;
  const keys = [serviceKey];
  try {
    keys.push(...Object.values(JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}')) as string[]);
  } catch { /* not set on this platform version */ }
  return keys.includes(token);
}

function must<T>(res: { data: T; error: { message: string } | null }, what: string): NonNullable<T> {
  if (res.error || res.data === null) throw new Error(`${what}: ${res.error?.message ?? 'not found'}`);
  return res.data as NonNullable<T>;
}

async function report(runId: string, ok: boolean, result: unknown, error: string | null) {
  const res = await db.rpc('automation_report', { p_run: runId, p_ok: ok, p_result: result, p_error: error });
  if (res.error) console.error(`Run ${runId}: could not report: ${res.error.message}`);
}

async function importBatch(batchId: string): Promise<unknown> {
  const batch = must(
    await db.from('import_batches').update({ status: 'processing', errors: [] }).eq('id', batchId)
      .select('file_path, file_format').single(),
    'Import batch');
  const file = must(await db.storage.from('imports').download(batch.file_path), 'Uploaded file');

  try {
    const parsed = parseFile(new Uint8Array(await file.arrayBuffer()), batch.file_format);
    return must(
      await db.rpc('import_apply', {
        p_batch: batchId,
        p_rows: parsed.valid,
        p_rows_total: parsed.total,
        p_rows_rejected: parsed.errors.length,
        p_errors: parsed.errors.slice(0, MAX_STORED_ERRORS),
      }),
      'Saving the records');
  } catch (e) {
    if (!(e instanceof FileError)) throw e;
    // Bad file: tell the admin, and finish the run because a retry cannot fix it
    must(
      await db.from('import_batches').update({ status: 'failed', errors: [{ reasons: [e.message] }] })
        .eq('id', batchId).select('id').single(),
      'Import batch');
    return { file_rejected: e.message };
  }
}

Deno.serve(async (req) => {
  if (!isServiceCall(req)) return Response.json({ error: 'Forbidden' }, { status: 403 });

  const { run_id: runId } = await req.json().catch(() => ({}));
  if (!runId) return Response.json({ error: 'run_id is required' }, { status: 400 });

  // Trust the logged run, not the request body
  const { data: run } = await db.from('automation_runs').select('payload')
    .eq('id', runId).eq('automation', 'AUT-01').eq('status', 'running').maybeSingle();
  if (!run) return Response.json({ error: 'No such running AUT-01 run' }, { status: 409 });

  // Answer at once (pg_net waits only 5 seconds) and finish in the background
  EdgeRuntime.waitUntil(
    importBatch(run.payload.batch_id)
      .then((result) => report(runId, true, result, null))
      .catch((e) => report(runId, false, null, (e as Error).message)),
  );
  return Response.json({ accepted: true }, { status: 202 });
});
