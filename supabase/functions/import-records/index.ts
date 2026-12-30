// AUT-01: imports one uploaded CSV/JSON file.
// Called by the automation pattern through pg_net with { run_id }; reports the
// outcome with public.automation_report. Service role only.
//
// Single file on purpose: it can be pasted into the dashboard's function editor.

import { createClient } from 'npm:@supabase/supabase-js@2';
import Papa from 'npm:papaparse@5.5.3';

// ===========================================================================
// Parsing, cleaning and validation of an import file. No I/O in this part.
// The columns are the PLACEHOLDER template of scripts/generate-test-data.mjs.
// When the client's field definitions arrive, this is the part to change.
// ===========================================================================

const MAX_ROWS = 20_000;
const REQUIRED = ['entity_name', 'subunit_ref', 'lat', 'lng']; // plus the key column

/**
 * The duplicate rule (app_settings.import_rules): key_column identifies a
 * record; a row without it is put on the review list ("review") or rejected
 * ("reject"), never merged.
 */
interface ImportRules { key_column: string; missing_key: 'review' | 'reject' }
const DEFAULT_RULES: ImportRules = { key_column: 'external_ref', missing_key: 'review' };
const ENERGY_LABELS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

/** The file as a whole is unusable. Retrying cannot help. */
class FileError extends Error {}

interface RowError {
  row: number; // as shown in a spreadsheet for CSV, 1-based position for JSON
  external_ref: string | null;
  reasons: string[];
}

interface ReviewRow {
  row_no: number;
  record: Raw;
  reasons: string[];
}

interface ParsedFile {
  total: number;
  valid: Record<string, unknown>[];
  errors: RowError[];
  review: ReviewRow[];
}

type Raw = Record<string, unknown>;

function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes); // also drops a BOM
  } catch {
    return new TextDecoder('windows-1252').decode(bytes); // CSV saved by older Excel
  }
}

const normalizeKey = (key: string) => key.trim().toLowerCase();

function readCsv(text: string, required: string[]): Raw[] {
  // The delimiter is detected, so semicolon files from a European Excel work too
  const parsed = Papa.parse<Raw>(text, {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: normalizeKey,
  });
  const broken = parsed.errors.find((e: { type: string }) => e.type === 'Quotes');
  if (broken) throw new FileError(`The CSV has a broken quote near row ${(broken.row ?? 0) + 2}`);
  const missing = required.filter((c) => !parsed.meta.fields?.includes(c));
  if (missing.length) throw new FileError(`Missing column(s): ${missing.join(', ')}`);
  return parsed.data;
}

function readJson(text: string): Raw[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new FileError(`Not valid JSON: ${(e as Error).message}`);
  }
  if (!Array.isArray(data)) throw new FileError('The JSON file must contain a list of records');
  return data.map((item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).map(([k, v]) => [normalizeKey(k), v]))
      : {}
  );
}

function cleanRow(raw: Raw, rowNo: number, rules: ImportRules):
  { value: Raw } | { error: RowError } | { review: ReviewRow } {
  const reasons: string[] = [];

  const text = (key: string): string | null => {
    const v = raw[key];
    if (v === null || v === undefined) return null;
    if (typeof v === 'object') {
      reasons.push(`${key} must be a single value`);
      return null;
    }
    return String(v).trim().replace(/\s+/g, ' ') || null;
  };
  const required = (key: string) => {
    const v = text(key);
    if (v === null) reasons.push(`${key} is missing`);
    return v;
  };
  const number = (key: string, min: number, max: number, opts: { required?: boolean; integer?: boolean } = {}) => {
    const v = opts.required ? required(key) : text(key);
    if (v === null) return null;
    if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(v)) {
      reasons.push(`${key} is not a number: "${v.slice(0, 40)}"`);
      return null;
    }
    const n = Number(v);
    if (n < min || n > max) reasons.push(`${key} must be between ${min} and ${max}: ${v}`);
    else if (opts.integer && !Number.isInteger(n)) reasons.push(`${key} must be a whole number: ${v}`);
    return n;
  };

  const externalRef = text(rules.key_column);
  const keyMissing = externalRef === null;
  if (keyMissing) reasons.push(`${rules.key_column} (record ID) is missing`);
  const energyLabel = text('energy_label')?.toUpperCase() ?? null;
  if (energyLabel && !ENERGY_LABELS.includes(energyLabel)) {
    reasons.push(`energy_label must be A to G: "${energyLabel.slice(0, 40)}"`);
  }
  const email = text('contact_email')?.toLowerCase() ?? null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    reasons.push(`contact_email is not an email address: "${email.slice(0, 60)}"`);
  }

  // Empty optional values are left out, so they never overwrite stored ones
  const present = (o: Raw) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));
  const value = {
    row_no: rowNo,
    external_ref: externalRef,
    entity_name: required('entity_name'),
    address: text('address'),
    postal_code: text('postal_code')?.toUpperCase() ?? null,
    municipality: text('municipality'),
    lat: number('lat', -90, 90, { required: true }),
    lng: number('lng', -180, 180, { required: true }),
    entity_attributes: present({
      building_year: number('building_year', 1000, new Date().getFullYear() + 5, { integer: true }),
    }),
    subunit_ref: required('subunit_ref'),
    subunit_name: text('subunit_name'),
    subunit_attributes: present({
      area_m2: number('area_m2', 1, 10_000_000),
      annual_consumption: number('annual_consumption', 0, 10_000_000_000),
      energy_label: energyLabel,
      contact_email: email,
    }),
  };

  if (keyMissing && rules.missing_key === 'review') {
    // Without a record ID the row cannot be matched safely: an admin decides
    const record = Object.fromEntries(Object.entries(raw).map(([k, v]) =>
      [k, v === null || v === undefined || typeof v === 'object' ? v ?? null : String(v).slice(0, 500)]));
    return { review: { row_no: rowNo, record, reasons } };
  }
  return reasons.length ? { error: { row: rowNo, external_ref: externalRef, reasons } } : { value };
}

function parseFile(bytes: Uint8Array, format: string, rules: ImportRules = DEFAULT_RULES): ParsedFile {
  const text = decode(bytes).replaceAll('\u0000', ''); // Postgres cannot store NUL
  const rows = format === 'json' ? readJson(text) : readCsv(text, [rules.key_column, ...REQUIRED]);
  if (rows.length === 0) throw new FileError('The file contains no records');
  if (rows.length > MAX_ROWS) {
    throw new FileError(`The file has ${rows.length} records; the maximum is ${MAX_ROWS}. Split it up.`);
  }

  const firstRow = format === 'json' ? 1 : 2; // CSV row 1 is the header
  const result: ParsedFile = { total: rows.length, valid: [], errors: [], review: [] };
  rows.forEach((raw, i) => {
    const r = cleanRow(raw, i + firstRow, rules);
    if ('error' in r) result.errors.push(r.error);
    else if ('review' in r) result.review.push(r.review);
    else result.valid.push(r.value);
  });
  return result;
}

// ===========================================================================
// Import run
// ===========================================================================

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };

const MAX_STORED_ERRORS = 1000;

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

function must<T>(res: { data: T; error: { message: string } | null }, what: string): NonNullable<T> {
  if (res.error || res.data === null) throw new Error(`${what}: ${res.error?.message ?? 'not found'}`);
  return res.data as NonNullable<T>;
}

async function report(runId: string, ok: boolean, result: unknown, error: string | null) {
  const res = await db.rpc('automation_report', { p_run: runId, p_ok: ok, p_result: result, p_error: error });
  if (res.error) console.error(`Run ${runId}: could not report: ${res.error.message}`);
}

async function loadRules(): Promise<ImportRules> {
  const { data } = await db.from('app_settings').select('value').eq('key', 'import_rules').maybeSingle();
  const v = (data?.value ?? {}) as Partial<ImportRules>;
  const key = typeof v.key_column === 'string' && v.key_column.trim() ? normalizeKey(v.key_column) : DEFAULT_RULES.key_column;
  return { key_column: key, missing_key: v.missing_key === 'reject' ? 'reject' : 'review' };
}

async function importBatch(batchId: string): Promise<unknown> {
  const batch = must<{ file_path: string; file_format: 'csv' | 'json' } | null>(
    await db.from('import_batches').update({ status: 'processing', errors: [] }).eq('id', batchId)
      .select('file_path, file_format').single(),
    'Import batch');
  const file = must<Blob | null>(await db.storage.from('imports').download(batch.file_path), 'Uploaded file');

  try {
    const parsed = parseFile(new Uint8Array(await file.arrayBuffer()), batch.file_format, await loadRules());
    // Review rows first (a retry replaces them), then the records themselves
    must(await db.from('import_review_rows').delete().eq('import_batch_id', batchId).select('id'), 'Review list');
    if (parsed.review.length) {
      must(await db.from('import_review_rows').insert(
        parsed.review.slice(0, MAX_STORED_ERRORS).map((r) => ({ import_batch_id: batchId, ...r }))).select('id'),
        'Review list');
    }
    must(await db.from('import_batches').update({ rows_review: parsed.review.length }).eq('id', batchId).select('id'),
      'Import batch');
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
  if (!(await isServiceCall(req))) return Response.json({ error: 'Forbidden' }, { status: 403 });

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
