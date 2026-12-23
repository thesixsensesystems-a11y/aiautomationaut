// Parsing, cleaning and validation of an import file. No I/O in here.
//
// The columns are the PLACEHOLDER template of scripts/generate-test-data.mjs.
// When the client's field definitions arrive, this is the file to change.

import Papa from 'npm:papaparse@5.5.3';

export const MAX_ROWS = 20_000;
const REQUIRED = ['external_ref', 'entity_name', 'subunit_ref', 'lat', 'lng'];
const ENERGY_LABELS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

/** The file as a whole is unusable. Retrying cannot help. */
export class FileError extends Error {}

export interface RowError {
  row: number; // as shown in a spreadsheet for CSV, 1-based position for JSON
  external_ref: string | null;
  reasons: string[];
}

export interface ParsedFile {
  total: number;
  valid: Record<string, unknown>[];
  errors: RowError[];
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

function readCsv(text: string): Raw[] {
  // The delimiter is detected, so semicolon files from a European Excel work too
  const parsed = Papa.parse<Raw>(text, {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: normalizeKey,
  });
  const broken = parsed.errors.find((e: { type: string }) => e.type === 'Quotes');
  if (broken) throw new FileError(`The CSV has a broken quote near row ${(broken.row ?? 0) + 2}`);
  const missing = REQUIRED.filter((c) => !parsed.meta.fields?.includes(c));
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

function cleanRow(raw: Raw, rowNo: number): { value: Raw } | { error: RowError } {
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

  const externalRef = required('external_ref');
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

  return reasons.length ? { error: { row: rowNo, external_ref: externalRef, reasons } } : { value };
}

export function parseFile(bytes: Uint8Array, format: string): ParsedFile {
  const text = decode(bytes).replaceAll('\u0000', ''); // Postgres cannot store NUL
  const rows = format === 'json' ? readJson(text) : readCsv(text);
  if (rows.length === 0) throw new FileError('The file contains no records');
  if (rows.length > MAX_ROWS) {
    throw new FileError(`The file has ${rows.length} records; the maximum is ${MAX_ROWS}. Split it up.`);
  }

  const firstRow = format === 'json' ? 1 : 2; // CSV row 1 is the header
  const result: ParsedFile = { total: rows.length, valid: [], errors: [] };
  rows.forEach((raw, i) => {
    const r = cleanRow(raw, i + firstRow);
    if ('error' in r) result.errors.push(r.error);
    else result.valid.push(r.value);
  });
  return result;
}
