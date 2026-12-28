import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { ApplyRecord, RunStep, SentField } from '@jh/shared';
import type { RunJson } from './db/schema';

/** A stored JSON column read back: anything malformed or of another shape reads as absent, never as a throw. */
const parsed = (s: string | null | undefined): unknown => {
  if (!s) return undefined;
  try { return JSON.parse(s); } catch { return undefined; }
};
export const storedObject = <T extends object>(s: string | null | undefined): Partial<T> | undefined => {
  const v = parsed(s);
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Partial<T>) : undefined;
};
export const storedArray = <T>(s: string | null | undefined): T[] | undefined => {
  const v = parsed(s);
  return Array.isArray(v) ? (v as T[]) : undefined;
};
/** `json_extract(col, path)` that reads NULL (no value) on a malformed row instead of throwing; AND does not short-circuit, CASE does. */
export const safeExtract = (col: SQLWrapper, path: string): SQL => sql`CASE WHEN json_valid(${col}) THEN json_extract(${col}, ${path}) END`;
/** `json_array_length(col, path)`, NULL unless the row is valid JSON and the value at `path` is an array. */
export const safeArrayLength = (col: SQLWrapper, path: string): SQL =>
  sql`CASE WHEN json_valid(${col}) THEN CASE WHEN json_type(${col}, ${path}) = 'array' THEN json_array_length(${col}, ${path}) END END`;

export const EMPTY: RunJson = { host: null, pages: 1, fields: [], answered: 0, tookControl: 0, confirmation: null, sent: [], filled: false, screenshot: null };
/** Every RunStep kind: a kind added to the union fails typecheck here until it is listed. */
const STEP_KINDS = { ok: true, now: true, you: true, youstep: true, bad: true, ask: true, sent: true } satisfies Record<RunStep['kind'], true>;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === 'string';
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const list = <T>(v: unknown, ok: (x: unknown) => x is T): T[] | undefined => (Array.isArray(v) ? v.filter(ok) : undefined);

/** Per RunJson key: the cleaned value, or undefined when the stored value has the wrong type. A key added to RunJson fails typecheck here until it is given a check. */
const CLEAN = {
  host: (v) => (str(v) ? v : undefined),
  pages: (v) => (num(v) ? v : undefined),
  answered: (v) => (num(v) ? v : undefined),
  tookControl: (v) => (num(v) ? v : undefined),
  confirmation: (v) => (str(v) ? v : undefined),
  filled: (v) => (typeof v === 'boolean' ? v : undefined),
  screenshot: (v) => (str(v) ? v : undefined),
  maybeSent: (v) => (typeof v === 'boolean' ? v : undefined),
  youSent: (v) => (typeof v === 'boolean' ? v : undefined),
  companyKey: (v) => (str(v) ? v : undefined),
  fields: (v) => list(v, (f): f is SentField => isObj(f) && num(f.page) && str(f.label) && str(f.value) && str(f.source)),
  sent: (v) => list(v, (x): x is ApplyRecord['sent'][number] => isObj(x) && str(x.method) && str(x.path) && (x.status === null || num(x.status))),
  cleanup: (v) => list(v, str),
  appliedBefore: (v) => (num(v) ? v : undefined),
  landedUrl: (v) => (str(v) ? v : undefined),
  waitOn: (v) => (num(v) ? v : undefined),
  lastUrl: (v) => (str(v) && v ? v : undefined),
  reopenOf: (v) => (num(v) && Number.isInteger(v) && v > 0 ? v : undefined),
} satisfies { [K in keyof RunJson]-?: (v: unknown) => RunJson[K] | undefined };

/** A stored run record read as a RunJson: EMPTY's defaults, a known key kept only when it has its type (bad items of a list dropped), unknown keys kept as stored so a rewrite loses nothing. Undefined when the column is not a JSON object. */
export const storedRun = (s: string | null | undefined): RunJson | undefined => {
  const o = storedObject<Record<string, unknown>>(s);
  if (!o) return undefined;
  const r: Record<string, unknown> = { ...EMPTY, ...o };
  for (const k of Object.keys(CLEAN) as (keyof RunJson)[]) {
    const v = CLEAN[k](o[k]);
    if (v !== undefined) r[k] = v;
    else if (k in EMPTY) r[k] = EMPTY[k];
    else delete r[k];
  }
  return r as RunJson;
};

/** Stored steps: only well-formed ones (a known kind, string text and time) are kept, each as stored. */
export const storedSteps = (s: string | null | undefined): RunStep[] =>
  (storedArray<unknown>(s) ?? []).filter((x): x is RunStep => isObj(x) && str(x.kind) && Object.prototype.hasOwnProperty.call(STEP_KINDS, x.kind) && str(x.text) && str(x.at) && (x.sub === undefined || str(x.sub)));
