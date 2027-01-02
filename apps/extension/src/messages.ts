// The message allowlist between a content script and the service worker (invariant 3). A message that does not
// parse is null and the worker ignores it; nothing else the page can send reaches the network.
import type { SentAnswer } from '@jh/shared';

/** How many links one `known` message may ask about. The answer costs the page one screen update, however many. */
export const KNOWN_MAX = 200;

export type Msg =
  // `mark`: a plus sent it, so the link's plus in every frame shows the check. The corner drop leaves it out.
  | { type: 'send'; url: string; mark?: true }
  // Which of these links Job hunt already has.
  | { type: 'known'; urls: string[] }
  | { type: 'state' }
  | { type: 'hello' }
  | { type: 'hide' }
  // The corner menu's Hide / Show the Fill button.
  | { type: 'show-fill'; on: boolean }
  | { type: 'pos'; x: number; y: number }
  | { type: 'open'; page?: 'options' }
  // Fill the form (fill/runs.ts says which document of which tab may send each).
  | { type: 'fill-form'; n: number }
  | { type: 'fill-start' }
  // `resume`: after the page's job changed, whether the file of the one before is out of the form.
  /** `gaps`: what the form asks and the reader could not read, as kinds only: for the app's log. */
  | { type: 'fill-ask'; fields: Record<string, unknown>[]; gaps?: Record<string, unknown>[]; resume?: 'out' | 'stuck' }
  | { type: 'fill-poll' }
  // That essay of that ask again, without the context folders (backlog 300).
  | { type: 'fill-plain'; id: string; field: string }
  // The AI reads the form (backlog 5): its outline, what we wrote into it, and which page of the application it is.
  | { type: 'fill-read'; outline: string; wrote: string[]; page: string; one?: true }
  | { type: 'fill-read-poll'; id: string }
  | { type: 'fill-read-stop'; id: string }
  | { type: 'fill-stop' }
  | { type: 'fill-state'; state: Record<string, unknown> }
  // From a frame being filled: is the page around it quiet?
  | { type: 'fill-quiet' }
  // `value`: with 'draft', the text the person said may go in.
  | { type: 'fill-do'; what: FillDo; id?: string; value?: string }
  // The page is another post of a job the person has (backlog 69): the jobs to pick from, the pick, and its Undo by the change's number.
  | { type: 'fill-jobs' }
  | { type: 'fill-link'; id: number }
  | { type: 'fill-unlink' }
  | { type: 'fill-link-undo'; change: number }
  // The form was submitted, or a step of it (backlog 287): what it held, self-ID answers and secrets left out by then. `form`: which one of the page's.
  | { type: 'fill-sent'; kind: 'send' | 'step'; form: number; answers: NotedAnswer[]; selfId: number; file?: { name: string; ours?: true } }
  // What the form's own document shows after it: the site's word that it went, or did not, or another address.
  | { type: 'fill-sent-sign'; what: 'accepted' | 'refused' | 'moved' }
  // Our answers stand in a form: the worker is to be awake for the press.
  | { type: 'fill-sent-awake' }
  // The panel's answers about a form that was submitted.
  | { type: 'fill-sent-do'; what: SentDo }
  | { type: 'fill-sent-jobs' }
  | { type: 'fill-sent-link'; id: number; title: string }
  // From a frame being filled: where its focused field (with a number naming it) and its send buttons stand.
  | { type: 'fill-rects'; field: number[] | null; submits: number[][] };

export type FillMsg = Extract<Msg, { type: `fill-${string}` }>;
const FILL_DO = ['undo', 'clear-changed', 'put-back', 'go', 'retry', 'more', 'add-job', 'job', 'check', 'general', 'own', 'update-resume', 'missing', 'read', 'point', 'unpoint', 'draft', 'draft-plain'] as const;
export type FillDo = (typeof FILL_DO)[number];
const SENT_DO = ['yes', 'no', 'undo', 'back', 'retry', 'drop', 'close', 'see', 'add', 'again', 'is', 'is-not'] as const;
export type SentDo = (typeof SENT_DO)[number];
/** `q`: names the question, so that a step sent twice is one. */
export type NotedAnswer = SentAnswer & { q: string };
export type SentMsg = Extract<Msg, { type: `fill-sent${string}` }>;
const ANSWERS_MAX = 300;
const WROTE_MAX = 200;
function answer(v: unknown): NotedAnswer[] {
  const o = v as Record<string, unknown> | null;
  if (!isPlainObject(o) || typeof o.label !== 'string' || typeof o.value !== 'string' || typeof o.q !== 'string') return [];
  const from = (['details', 'ai', 'saved'] as const).find((f) => f === o.from);
  return [{ q: o.q, label: o.label, value: o.value, ...(o.long === true && { long: true }), ...(from && { from }), ...(o.changed === true && { changed: true }) }];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

const numbers = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every(isFiniteNumber);

export function parseMessage(m: unknown): Msg | null {
  if (typeof m !== 'object' || m === null) return null;
  const o = m as Record<string, unknown>;
  switch (o.type) {
    case 'send':
      return isHttpUrl(o.url) ? { type: 'send', url: o.url, ...(o.mark === true && { mark: true }) } : null;
    case 'known':
      return Array.isArray(o.urls) && o.urls.length > 0 && o.urls.length <= KNOWN_MAX && o.urls.every(isHttpUrl) ? { type: 'known', urls: o.urls } : null;
    case 'state':
      return { type: 'state' };
    case 'hello':
      return { type: 'hello' };
    case 'hide':
      return { type: 'hide' };
    case 'show-fill':
      return typeof o.on === 'boolean' ? { type: 'show-fill', on: o.on } : null;
    case 'pos':
      return isFiniteNumber(o.x) && isFiniteNumber(o.y) ? { type: 'pos', x: o.x, y: o.y } : null;
    case 'open':
      if (o.page === undefined) return { type: 'open' };
      return o.page === 'options' ? { type: 'open', page: 'options' } : null;
    case 'fill-form':
      return Number.isInteger(o.n) && (o.n as number) >= 0 ? { type: 'fill-form', n: o.n as number } : null;
    case 'fill-start':
    case 'fill-poll':
    case 'fill-stop':
    case 'fill-quiet':
    case 'fill-jobs':
    case 'fill-sent-awake':
    case 'fill-sent-jobs':
    case 'fill-unlink':
      return { type: o.type };
    case 'fill-rects':
      return (o.field === null || numbers(o.field, 5)) && Array.isArray(o.submits) && o.submits.length <= 8 && o.submits.every((r) => numbers(r, 4))
        ? { type: 'fill-rects', field: o.field, submits: o.submits as number[][] }
        : null;
    case 'fill-ask':
      // The app checks each field's shape.
      return Array.isArray(o.fields) && o.fields.every(isPlainObject)
        ? { type: 'fill-ask', fields: o.fields, ...(Array.isArray(o.gaps) && o.gaps.every(isPlainObject) && { gaps: o.gaps }), ...((o.resume === 'out' || o.resume === 'stuck') && { resume: o.resume }) } : null;
    case 'fill-read':
      return typeof o.outline === 'string' && typeof o.page === 'string' && Array.isArray(o.wrote) && o.wrote.every((w) => typeof w === 'string')
        ? { type: 'fill-read', outline: o.outline, wrote: o.wrote.slice(0, WROTE_MAX), page: o.page, ...(o.one === true && { one: true }) } : null;
    case 'fill-plain':
      return typeof o.id === 'string' && typeof o.field === 'string' ? { type: 'fill-plain', id: o.id, field: o.field } : null;
    case 'fill-read-poll':
    case 'fill-read-stop':
      return typeof o.id === 'string' ? { type: o.type, id: o.id } : null;
    case 'fill-link':
      return isId(o.id) ? { type: 'fill-link', id: o.id } : null;
    case 'fill-link-undo':
      return isId(o.change) ? { type: 'fill-link-undo', change: o.change } : null;
    case 'fill-sent': {
      if ((o.kind !== 'send' && o.kind !== 'step') || !Number.isInteger(o.form) || !Array.isArray(o.answers) || !Number.isInteger(o.selfId)) return null;
      const file = isPlainObject(o.file) && typeof o.file.name === 'string' ? { name: o.file.name, ...(o.file.ours === true && { ours: true as const }) } : undefined;
      return { type: 'fill-sent', kind: o.kind, form: o.form as number, answers: o.answers.slice(0, ANSWERS_MAX).flatMap(answer), selfId: o.selfId as number, ...(file && { file }) };
    }
    case 'fill-sent-sign':
      return o.what === 'accepted' || o.what === 'refused' || o.what === 'moved' ? { type: 'fill-sent-sign', what: o.what } : null;
    case 'fill-sent-do': {
      const what = SENT_DO.find((w) => w === o.what);
      return what === undefined ? null : { type: 'fill-sent-do', what };
    }
    case 'fill-sent-link':
      return isId(o.id) && typeof o.title === 'string' ? { type: 'fill-sent-link', id: o.id, title: o.title } : null;
    case 'fill-state':
      return isPlainObject(o.state) ? { type: 'fill-state', state: o.state } : null;
    case 'fill-do': {
      const what = FILL_DO.find((w) => w === o.what);
      if (what === undefined || (o.id !== undefined && typeof o.id !== 'string')) return null;
      return { type: 'fill-do', what, ...(o.id !== undefined && { id: o.id }), ...(what === 'draft' && typeof o.value === 'string' && { value: o.value }) };
    }
    default:
      return null;
  }
}