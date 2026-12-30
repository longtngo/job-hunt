import { isDeepStrictEqual } from 'node:util';
import { ASKED, Career, FIELDS, normDates, type Asked, type CareerEdit, type CareerPatch, type Choice, type Field, type ItemState, type Job } from '@jh/shared';
import { allItems, allLines } from './merge';

/** The person's own changes to the record, and their Undo. */

/** `gone`: the record no longer holds what was edited. Otherwise the message is for the person. */
export class EditRefused extends Error {
  constructor(message: string, readonly gone = false) {
    super(message);
  }
}
const gone = () => new EditRefused('This changed meanwhile.', true);
const bad = (message: string) => new EditRefused(message);
const must = <T>(x: T | undefined): T => {
  if (x === undefined) throw gone();
  return x;
};

/** A typed field value as it is stored. */
function typed(field: Field, value: string): string {
  if (field === 'dates') {
    const dates = normDates(value);
    if (dates === null) throw bad('Write dates like "May 2026 - Nov 2026" or "May 2026 - Present", start first.');
    return dates;
  }
  if (!value && field !== 'place') throw bad('Type the text.');
  return value;
}
const text = (value: string) => {
  if (!value) throw bad('Type the text.');
  return value;
};

/** The value becomes the pick; what each source shown says now is kept beside it. */
function pick(j: Job, f: Field, by: 'resume' | 'linkedin' | 'you', value: string, at: number): void {
  const saw = { ...j.picks[f]?.saw };
  for (const s of ['resume', 'linkedin'] as const) if (j.heads[s]) saw[s] = j.heads[s][f];
  j.picks[f] = { by, value, at, saw };
}

function answer(c: Career, id: string, choice: Choice | { value: string }, at: number): void {
  const [jobId, field, rest] = id.split(':');
  if (field !== undefined) {
    const j = must(c.jobs.find((j) => j.id === jobId && j.status === 'in'));
    if (rest !== undefined || !(ASKED as readonly string[]).includes(field)) throw gone();
    const f = field as Asked;
    if (typeof choice === 'object') pick(j, f, 'you', typed(f, choice.value), at);
    else if (choice === 'resume' || choice === 'linkedin') pick(j, f, choice, must(j.heads[choice])[f], at);
    else if (choice === 'mine') {
      const was = must(j.picks[f]);
      pick(j, f, was.by, was.value, at);
    } else throw gone();
    return;
  }
  if (choice !== 'add' && choice !== 'skip') throw gone();
  // Only what `view` asks: a LinkedIn thing, not on the resume, not removed, and a line only under a job that is in.
  const item = must(allItems(c).find((x) => x.id === id && x.source === 'linkedin' && !x.onResume && x.status !== 'removed'));
  const line = allLines(c).find((l) => l.line === item);
  if (line && c.jobs.some((j) => j.id === line.box && j.status !== 'in')) throw gone();
  item.status = choice === 'add' ? 'in' : 'out';
  if (line) line.line.adds ??= '';
  const job = c.jobs.find((j) => j === item);
  if (!job) return;
  // The lines the job brought go with its answer, both ways.
  const [from, to] = choice === 'add' ? (['ask', 'in'] as const) : (['in', 'ask'] as const);
  for (const l of job.lines) if (l.source === 'linkedin' && l.adds === undefined && l.status === from && l.text === l.src) l.status = to;
  if (choice === 'add') for (const f of ASKED) if (!job.picks[f] && job.heads.linkedin) pick(job, f, 'linkedin', job.heads.linkedin[f], at);
}

const newId = (c: Career) => `c${c.next++}`;

function apply(c: Career, edit: Exclude<CareerEdit, { op: 'undo' }>, at: number): void {
  const liveJob = (id: string) => must(c.jobs.find((j) => j.id === id && j.status === 'in'));
  switch (edit.op) {
    case 'answer':
      for (const [id, choice] of Object.entries(edit.answers)) answer(c, id, choice, at);
      return;
    case 'job': {
      const j = liveJob(edit.id);
      for (const f of FIELDS) if (edit.set[f] !== undefined) pick(j, f, 'you', typed(f, edit.set[f]), at);
      return;
    }
    case 'line':
      must(allLines(c).find((l) => l.line.id === edit.id && l.line.status === 'in')).line.text = text(edit.text);
      return;
    case 'addLine': {
      const lines = edit.job === 'summary' ? c.summary : liveJob(edit.job).lines;
      const words = text(edit.text);
      lines.push({ id: newId(c), source: 'you', status: 'in', src: words, text: words });
      return;
    }
    case 'remove':
      must(allItems(c).find((x) => x.id === edit.id && x.status === 'in')).status = 'removed';
      return;
    case 'cert': {
      if (!edit.name) throw bad('Type the name.');
      if (!/^((19|20)\d{2})?$/.test(edit.year)) throw bad('Write the year as four digits.');
      const set = { name: edit.name, issuer: edit.issuer, year: edit.year };
      if (edit.id === null) c.certifications.push({ id: newId(c), source: 'you', status: 'in', ...set });
      else Object.assign(must(c.certifications.find((x) => x.id === edit.id && x.status === 'in')), set, { edited: true });
      return;
    }
    case 'place': {
      const line = must(c.unplaced.find((l) => l.id === edit.id && l.status === 'in'));
      if (edit.to === 'out') line.status = 'removed';
      else {
        const lines = edit.to === 'summary' ? c.summary : liveJob(edit.to).lines;
        c.unplaced.splice(c.unplaced.indexOf(line), 1);
        lines.push(line);
      }
      return;
    }
    case 'seen':
      c.news = null;
  }
}

/** JSON drops the unset keys, so a state compares equal after a round trip through the browser. */
const clean = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** Every slot of the record an edit can write: each item's own fields, and each job's picks. */
function slots(c: Career) {
  const items = new Map<string, ItemState>();
  for (const { line, box } of allLines(c)) items.set(line.id, clean({ ...line, box }));
  for (const j of c.jobs) items.set(j.id, clean({ ...j, heads: undefined, picks: undefined, lines: undefined }));
  for (const x of [...c.education, ...c.certifications]) items.set(x.id, clean(x));
  return items;
}

function patches(before: Career, after: Career): CareerPatch[] {
  const out: CareerPatch[] = [];
  const was = slots(before);
  for (const [id, now] of slots(after)) {
    // A new item's Undo takes it out; its id stays used.
    const old = was.get(id) ?? { ...now, status: 'removed' as const };
    if (!isDeepStrictEqual(old, now)) out.push({ kind: 'item', id, was: old, now });
  }
  for (const j of after.jobs) {
    const old = before.jobs.find((b) => b.id === j.id);
    for (const field of FIELDS) {
      const a = old?.picks[field] ?? null;
      const b = j.picks[field] ?? null;
      if (!isDeepStrictEqual(a, b)) out.push({ kind: 'pick', job: j.id, field, was: a, now: b });
    }
  }
  return out;
}

/** Writes a patch's `was` where the record still holds its `now`; false when it changed since. */
function revert(c: Career, p: CareerPatch): boolean {
  if (p.kind === 'pick') {
    const j = c.jobs.find((j) => j.id === p.job);
    if (!j || !isDeepStrictEqual(clean(j.picks[p.field] ?? null), p.now)) return false;
    if (p.was) j.picks[p.field] = p.was;
    else delete j.picks[p.field];
    return true;
  }
  const current = slots(c).get(p.id);
  if (!current || !isDeepStrictEqual(current, clean(p.now))) return false;
  const item = allItems(c).find((x) => x.id === p.id) as unknown as Record<string, unknown>;
  const { box, ...was } = p.was;
  if (box !== current.box) {
    const to = box === 'summary' || box === 'lists' || box === 'unplaced' ? c[box] : c.jobs.find((j) => j.id === box)?.lines;
    if (!to) return false;
    const from = current.box === 'summary' || current.box === 'lists' || current.box === 'unplaced' ? c[current.box] : must(c.jobs.find((j) => j.id === current.box)).lines;
    to.push(...from.splice(from.findIndex((l) => l.id === p.id), 1));
  }
  for (const key of Object.keys(current)) if (key !== 'id' && key !== 'box' && !(key in was)) delete item[key];
  Object.assign(item, was, { id: p.id });
  return true;
}

/** The record after the edit, with what its Undo sends back. An Undo counts the slots it wrote. Throws `EditRefused`; the record is not changed then. */
export function applyEdit(record: Career, edit: CareerEdit, at: number): { career: Career; undo: CareerPatch[]; undone?: number } {
  const c = structuredClone(record);
  if (edit.op === 'undo') {
    const undone = edit.patches.filter((p) => revert(c, p)).length;
    // An Undo comes from the browser: what it wrote must still be a record.
    return { career: Career.parse(c), undo: [], undone };
  }
  apply(c, edit, at);
  return { career: c, undo: patches(record, c) };
}
