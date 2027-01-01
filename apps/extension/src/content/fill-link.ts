// The bar's part for a page that is another post of a job the person has (backlog 69): the picker, and what is said of a link.
// The jobs are the person's: their titles are drawn by the sheet, as all such words in the bar, and what is typed to find
// one is kept from the page (`keepTyping`).
import type { JobPick, JobPicks } from '@jh/shared';
import { TEXTS } from '../texts';
import type { Spec } from './fill-bar';

export type LinkState = {
  /** The head and the list take the bar's place. */
  mode?: 'loading' | 'pick' | 'off';
  picks?: JobPicks;
  q: string;
  /** The title being linked to, and the pick that failed with what was said of it. */
  saving?: string;
  failed?: { id: number; title: string; text?: string };
  /** What the last link, move, Undo or Unlink came to. */
  note?: { text: string; change?: number };
  /** When the list came up: a second press of what was there is no pick. */
  since: number;
};
/** The page's job, when it is another post of it. */
type Now = { id: number; title: string; company: string } | undefined;
export type LinkActs = { open: () => void; back: () => void; pick: (job: { id: number; title: string }) => void; unlink: () => void; undo: (change: number) => void; add: () => void };

const line = (k: string, t: string, cls = 'jh-s', attrs?: Record<string, string>): Spec => ({ k, cls, t, attrs });
const btn = (k: string, label: string, press: () => void, more: Partial<Spec> = {}): Spec => ({ k, tag: 'button', own: label, press, ...more });

/** The jobs that have every word typed, or null with none typed. */
export function found({ picks, q }: Pick<LinkState, 'picks' | 'q'>): JobPick[] | null {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length || !picks) return null;
  return [...picks.near, ...picks.rest].filter((j) => words.every((w) => `${j.title}, ${j.company}`.toLowerCase().includes(w)));
}

/** The whole bar while a job is picked. */
export function picker(s: LinkState, now: Now, adding: boolean, act: LinkActs): (Spec | false | undefined)[] {
  const head: Spec = { k: 'phead', cls: 'jh-head jh-row', kids: [
    btn('back', '‹', act.back, { attrs: { 'aria-label': TEXTS.back, title: TEXTS.back } }), { k: 'ph', tag: 'span', cls: 'jh-title', own: TEXTS.which }] };
  if (s.mode === 'off') return [head, line('off', TEXTS.linkOff, 'jh-t jh-err'), { k: 'offb', cls: 'jh-row', kids: [btn('reopen', TEXTS.tryAgain, act.open, { cls: 'jh-pri' })] }];
  if (s.mode === 'loading' || !s.picks) {
    return [head, line('getting', TEXTS.gettingJobs), { k: 'bones', cls: 'jh-rows', attrs: { 'aria-hidden': 'true' }, kids: [80, 55, 70, 45, 75, 50].map((w) => ({ k: `b${w}`, cls: 'jh-bone', attrs: { style: `width:${w}%` } })) }];
  }
  const { company, near, rest } = s.picks;
  const row = (j: JobPick): Spec => {
    const meta = [j.company, ...(now?.id === j.id ? [TEXTS.linkedNow] : [j.standing, j.site])].join(' · ');
    const kids: Spec[] = [{ k: 't', tag: 'span', cls: 'jh-pt', t: j.title, attrs: { 'aria-hidden': 'true' } }, { k: 'm', tag: 'span', cls: 'jh-pm', t: meta, attrs: { 'aria-hidden': 'true' } }];
    const attrs = { 'aria-label': `${j.title}, ${meta}`, title: `${j.title}, ${j.company}` };
    if (now?.id === j.id) return { k: `now${j.id}`, cls: 'jh-pick', attrs: { ...attrs, role: 'note' }, kids };
    return { k: `pick${j.id}`, tag: 'button', cls: 'jh-pick', attrs, kids, press: () => { if (performance.now() - s.since > 350) act.pick(j); } };
  };
  const hits = found(s);
  const rows: (Spec | false)[] = hits
    ? hits.length ? hits.map(row) : [line('none', TEXTS.noMatch(s.q.trim())), !now && { k: 'noneb', cls: 'jh-row', kids: [addJob(adding, act)] }]
    : [line('near', near.length ? TEXTS.atCompany(company ?? '') : TEXTS.noneAt(company), 'jh-s jh-ph'), ...near.map(row), rest.length > 0 && line('rest', TEXTS.otherJobs, 'jh-s jh-ph'), ...rest.map(row)];
  return [
    head,
    !!now && { k: 'nowrow', cls: 'jh-for', kids: [line('now', TEXTS.nowJob(now.title, now.company), 'jh-s jh-three'), btn('unlink', TEXTS.unlink, act.unlink, { guard: ['now'] })] },
    { k: 'find', tag: 'input', cls: 'jh-find', attrs: { type: 'text', placeholder: TEXTS.searchJobs, 'aria-label': TEXTS.searchLabel, autocomplete: 'off', spellcheck: 'false' } },
    { k: 'rows', cls: 'jh-rows', kids: rows },
  ];
}

export const addJob = (adding: boolean, act: LinkActs, guard: string[] = []): Spec =>
  btn('job', adding ? TEXTS.adding : TEXTS.addJob, act.add, { guard, attrs: { 'aria-disabled': String(adding) } });

/** "Add to Job hunt" and "I already have this job", under the line that says what they are for. */
export const twoButtons = (adding: boolean, act: LinkActs): Spec => ({ k: 'add', cls: 'jh-row', kids: [addJob(adding, act, ['draft']), btn('have', TEXTS.haveJob, act.open)] });

/** What the last act came to, above the page's job. */
export function linkNews(s: LinkState | undefined, act: LinkActs): (Spec | false | undefined)[] {
  if (!s) return [];
  const { saving, failed, note } = s;
  return [
    !!saving && line('saving', TEXTS.linking(saving), 'jh-t', { tabindex: '-1' }),
    !!failed && line('linkbad', failed.text ?? TEXTS.linkFailed(failed.title), 'jh-t jh-err'),
    !!failed && !failed.text && { k: 'againrow', cls: 'jh-row', kids: [btn('linkagain', TEXTS.tryAgain, () => act.pick(failed), { cls: 'jh-pri', guard: ['linkbad'] })] },
    !!note && { k: 'noterow', cls: 'jh-for', kids: [line('linked', note.text, 'jh-t', { tabindex: '-1' }), note.change !== undefined && btn('undolink', TEXTS.undoLink, () => act.undo(note.change!), { guard: ['linked'] })] },
  ];
}

/** Our words only: what a screen reader is told of it. */
export function linkSpoken(s: LinkState | undefined): string | undefined {
  if (!s) return undefined;
  if (s.mode === 'off') return TEXTS.linkOff;
  if (s.mode === 'loading') return TEXTS.gettingJobs;
  if (s.mode === 'pick') return s.q.trim() ? TEXTS.jobsFound(found(s)?.length ?? 0) : TEXTS.which;
  return undefined;
}

export const LINK_CSS = `
.jh-for{display:flex;align-items:center;gap:8px}
.jh-for>:first-child{flex:1;min-width:0;margin:0}
.jh-bar .jh-for button,.jh-bar input.jh-find{min-height:30px;padding:4px 10px;border:1px solid #d8dfdc;border-radius:10px;background:transparent}
.jh-bar input.jh-find{box-sizing:border-box;width:100%;flex:none;font:inherit;color:inherit}
.jh-for button:focus-visible,.jh-find:focus-visible,.jh-pick:focus-visible{outline:2px solid #2f6b5e;outline-offset:-2px}
.jh-rows{height:min(300px,45vh);flex:none;overflow:auto;overscroll-behavior:contain}
.jh-pick{display:block;box-sizing:border-box;width:100%;min-height:44px;padding:6px;border:0;border-radius:6px;background:none;text-align:left}
button.jh-pick:hover{background:#eef2f0}
.jh-pt::before,.jh-pm::before{content:attr(data-t);overflow-wrap:anywhere}
.jh-pt{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden;font-weight:600}
.jh-pm{display:block;font-size:12px;color:#5f6d73}
.jh-ph{font-weight:600;padding:0 6px}
.jh-bone{height:12px;margin:10px 6px;border-radius:6px;background:#e5eae8}
.jh-warn::before{display:block;padding:8px 10px;border-radius:8px;color:#845200;background:#fdf1dc}
@media (max-width:639px){.jh-bar input.jh-find{min-height:44px;font-size:16px}}
@media (prefers-color-scheme:dark){
  .jh-bar .jh-for button,.jh-bar input.jh-find{border-color:#34423f}
  button.jh-pick:hover{background:#232c2a}
  .jh-pm{color:#9aa8a4}
  .jh-bone{background:#2b3634}
  .jh-warn::before{color:#eeb765;background:#3a2d15}
}
`;

/* ---------- typing that the page does not hear ---------- */

/** The search box of the bar while it stands, with what its keys and its words do. */
let box: { el: HTMLInputElement; root: ShadowRoot; key: (e: KeyboardEvent) => void; input: () => void } | undefined;
export const typeInto = (b: typeof box): void => void (box = b);

/**
 * At the window, in capture, from before the page's first script: every event that tells of a key or of words in our box
 * ends here. What a key does in the box is the browser's own, so nothing is lost by it; ours is done from here too.
 */
export function keepTyping(e: Event): void {
  if (!box || box.root.activeElement === null || e.target !== box.root.host || !box.root.contains(box.el)) return;
  const key = e.type.startsWith('key') ? (e as KeyboardEvent) : undefined;
  // Tab and the arrows move the cursor out of the box; the rest of the bar takes its own keys.
  if (box.root.activeElement !== box.el && !(key && /^(Arrow(Up|Down)|Escape)$/.test(key.key))) return;
  e.stopImmediatePropagation();
  if (!e.isTrusted) return;
  if (e.type === 'keydown') box.key(key!);
  if (e.type === 'input') box.input();
}
for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'change', 'compositionstart', 'compositionupdate', 'compositionend', 'paste', 'copy', 'cut', 'textInput']) addEventListener(type, keepTyping, true);
