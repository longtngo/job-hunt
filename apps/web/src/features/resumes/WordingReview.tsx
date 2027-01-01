import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Check, ChevronLeftIcon, Columns2Icon, Download, PanelRightIcon } from 'lucide-react';
import { WORDING_REFUSED, lineOf, openAsk, plural, type Answer, type ReviewDraft, type ReviewView, type WordingChange, type WordingPut, type WordingView } from '@jh/shared';
import { ApiError } from '@/api/client';
import { downloadWording, useApproveWording, usePutWording, useWording } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { toast, unsay } from '@/lib/messages';
import { HANDLE, useSplit } from '@/lib/resize';
import { justBefore } from '@/lib/too-soon';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';
import { AskBox } from './AskBox';
import { DraftDocument, isChecked, quiet } from './DraftDocument';
import { FigureQuestion, tickedOf, type Figure, type FigureTyped } from './FigureQuestion';
import { alertLine, message } from './GeneralResume';
import { LineEditor } from './LineEditor';
import { putChanges, type Patch, type Pressed, type PutChange, type ReviewSource } from './review-source';
import { SideBySide } from './SideBySide';
import { BOX_TITLE, NOT_USED, TermBox } from './TermBox';
import { asked, focusTitle, LineSheet, mineOnly, WordingCard } from './WordingCard';
import { inText, lineEditor, useWordingDrafts } from './wording-drafts';
import { goneText } from './WordingRow';

/** The whole state as it stands, with one change or one answer set. */
function toPut(v: WordingView, patch: Patch): WordingPut {
  const changes = putChanges(v.draft?.changes, patch, v.draft?.missing);
  return { updatedAt: v.updatedAt!, changes, missing: v.draft!.missing.map((m) => ({ term: m.term, answer: m.term === patch.term ? patch.answer! : m.answer })) };
}

const conflict = (e: unknown) => e instanceof ApiError && e.status === 409;
const notSaved = (e: Error) => `Not saved: ${e.message.replace(/\.$/, '')}.`;
const KEPT = `${WORDING_REFUSED.otherWindow} Your text is kept.`;
/** Why typed words were not saved: only the other window's 409 is said as that, any other 409 in the server's words. */
const refusal = (e: Error) => !conflict(e) ? notSaved(e) : e.message === WORDING_REFUSED.otherWindow ? KEPT : e.message;
const UNSAVED = 'Save or cancel your edit first.';
// Large text on a phone: a window under 18 of the person's own ems (a container query's rem is theirs). Paddings and the two header
// buttons stop growing there, so words get the room. At the usual 16px text no phone is that narrow.
const HEAD_KEY = '@max-[18rem]:size-[44px]!';
const PRESSED = 'aria-pressed:bg-card aria-pressed:font-semibold aria-pressed:text-foreground aria-pressed:ring-2 aria-pressed:ring-primary';
/** What scrolls, with the ask box held at its end. */
const SCROLL = 'flex min-h-0 flex-col overflow-auto scroll-pb-24';
const VIEW = 'h-11 flex-1 @max-[18rem]:px-[4px] text-muted-foreground';
/** One list, so that the drafts see it change only when the server's does. */
const NONE: WordingChange[] = [];
const WORDS = { box: BOX_TITLE, legend: NOT_USED.legend, counts: true, none: 'No suggestions left' };

/** The general resume's wording draft as the window's source (backlog 247). */
function useGeneralSource(): ReviewSource {
  const wording = useWording(true);
  const approve = useApproveWording();
  const put = usePutWording();
  const download = useMutation({ mutationFn: downloadWording });
  const data = wording.data && { ...wording.data, gaps: [] };
  return {
    key: 'wording', title: 'Wording for your resume', back: 'Resumes', words: WORDS, anyLine: false,
    sub: (shown) => shown && <>From skills {plural(shown.draft!.jobs, 'job')} {shown.draft!.jobs === 1 ? 'asks' : 'ask'} for</>,
    view: { data, isPending: wording.isPending, refetch: wording.refetch },
    put: (patch) => put.mutateAsync((v) => toPut(v, patch)).then((v) => ({ ...v, gaps: [] })),
    putting: put.isPending,
    approve,
    download,
    empty: (close) => wording.isError && !wording.data
      ? message('Could not load your suggestions.', { label: 'Try again', press: () => { void wording.refetch(); } })
      : data?.draft && (data.state === 'ready' || data.state === 'finding')
        ? message('Your resume cannot be shown now.', { label: 'Back', press: close })
        : message('There are no suggestions to review.'),
    why: (v) => v.state === 'finding' ? 'New suggestions are being found. Approve waits for them.'
      : !v.draft!.changes.length ? 'There is nothing left to approve.' : null,
  };
}

/** The full-window review of the general resume's wording draft. */
export function GeneralReview(props: { onClose: () => void; onApproved: () => void }) {
  return <WordingReview source={useGeneralSource()} {...props} />;
}

/** The full-window review of a draft, the general resume's or a job's. */
export function WordingReview({ source, onClose, onApproved }: { source: ReviewSource; onClose: () => void; onApproved: () => void }) {
  const compact = useCompact();
  const { view: wording, approve, download } = source;
  const split = useSplit('wording');
  const title = useRef<HTMLHeadingElement>(null);
  const doc = useRef<HTMLDivElement>(null);
  const sending = useRef(false);
  const wishing = useRef(false);
  const [seg, setSeg] = useState<'notes' | 'resume' | 'both'>('notes');
  /** To the notes or the text, wherever that matters: Side-by-side has both. */
  const goTo = (to: 'notes' | 'resume') => setSeg((now) => (now === 'both' ? now : to));
  // What came of the last "Ask for a change".
  const [told, setTold] = useState<{ said: string; show: string | null }>({ said: '', show: null });
  const [picked, setPicked] = useState<string | null>(null);
  // The line pointed at (`asked`: by a refused press); a new object each time, so each one scrolls.
  const [point, setPoint] = useState<{ id: string; asked?: boolean; focus?: boolean } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [form, setForm] = useState<string | null>(null);
  // What takes the focus once it is drawn.
  const [focusAt, setFocusAt] = useState<{ at: string } | null>(null);
  const list = useRef<HTMLHeadingElement>(null);
  // The terms whose + is being sent. Not kept with the draft: a window opened again cannot hear how it ends.
  const [out, setOut] = useState<string[]>([]);
  const leaving = useRef(false);
  // The term the "added" message names: it goes when that + is undone.
  const added = useRef<string | null>(null);
  // Each card and badge holds its own buttons for a moment after its own redraw: a second tap on it presses nothing.
  const redraws = useRef(new Map<string, number>());
  const redrawn = (key: string) => redraws.current.set(key, Date.now());
  const early = (key: string, e: MouseEvent) => e.detail >= 2 || justBefore(e, redraws.current.get(key) ?? -Infinity);
  useEffect(() => { title.current?.focus(); }, []);
  useEffect(() => {
    if (!point) return;
    const line = doc.current?.querySelector<HTMLElement>(`[data-change="${point.id}"]`);
    line?.scrollIntoView({ block: 'center' });
    if (point.focus) line?.focus({ preventScroll: true });
  }, [point]);
  const focusEditor = (id: string) => setFocusAt({ at: `[data-editor="${id}"]` });

  // What was on screen stays while an Approve is out and until the window goes: the answer to it has no document.
  const last = useRef(wording.data);
  if (wording.data?.doc) last.current = wording.data;
  // Nothing under the header takes a press or a key while it is being approved: it would be left out, unsaid.
  const approving = approve.isPending || approve.isSuccess;
  const view = approving ? last.current : wording.data;
  const draft = view?.draft;
  const shown = draft && view.doc ? { view, draft, doc: view.doc } : null;
  /** The record lines the draft prints, by id. */
  const lines = useMemo(() => new Map((view?.doc?.sections ?? []).flatMap((s) => s.blocks).flatMap((b) => ('ids' in b && b.ids[0] ? [[b.ids[0], b.text] as const] : []))), [view?.doc]);
  const drafts = useWordingDrafts(source.key, draft?.changes ?? NONE, lines);
  // A renamed badge is drawn only once the view lands: what is not there yet is looked for again then.
  useEffect(() => {
    const el = focusAt && document.querySelector<HTMLElement>(focusAt.at);
    if (!el) return;
    el.focus();
    setFocusAt(null);
  }, [focusAt, draft]);
  const LINE = drafts.lineKey, TERM = drafts.termKey, ASK = drafts.askKey;
  const carded = draft?.changes.filter((c) => !quiet(c)) ?? [];
  const changes = carded.filter((c) => c.status === 'new');
  const n = changes.filter(isChecked).length;
  const asking = point?.asked ? draft?.changes.find((c) => c.id === point.id) : undefined;
  // Answered: its line at the top goes, and a later question about that change does not bring it back.
  useEffect(() => { if (point?.asked && !(asking && openAsk(asking))) setPoint(null); }, [point, asking]);
  // A question that opens on a phone is scrolled clear of the Approve bar.
  const asks = shown ? shown.draft.changes.filter(openAsk).map((c) => c.id) : null;
  const seenAsks = useRef<string[] | null>(null);
  useEffect(() => {
    if (!asks) return;
    const fresh = seenAsks.current && asks.find((id) => !seenAsks.current!.includes(id));
    seenAsks.current = asks;
    if (fresh && compact) (document.querySelector(`[data-question="${fresh}"]`) ?? document.querySelector(`[data-card="${fresh}"], [data-change="${fresh}"]`))?.scrollIntoView({ block: 'nearest' });
  }, [asks?.join()]);
  const why = shown && source.why(shown.view);
  const sub = source.sub(shown?.view);

  /** False, with the question pointed at, while one waits for its answer. */
  const answered = () => {
    const open = shown!.draft.changes.find(openAsk);
    if (!open) return true;
    setPoint({ id: open.id, asked: true });
    goTo('resume');
    return false;
  };
  // A save that goes through ends what an earlier refusal said at the top.
  const send = (patch: Patch) => source.put(patch).then((v) => {
    setSaid((now) => (now === UNSAVED ? now : null));
    setTold({ said: '', show: null });
    if (approve.error) approve.reset();
    return v;
  });
  const refusedPut = (e: Error) => {
    if (conflict(e)) void wording.refetch();
    setSaid(conflict(e) ? e.message : notSaved(e));
  };

  /** The change an editor saves to: its own, or the one its line has. */
  const changeOf = (id: string) => draft?.changes.find((c) => (inText(id) ? c.lineId === id.slice(1) : c.id === id));
  /** Where an editor hangs its card's hold on a second tap. */
  const after = (id: string) => { const c = changeOf(id); if (c) redrawn(`c:${c.id}`); };

  /** Saves a line's editor, if it holds anything new, and closes it. False: refused, and the editor stays with its words. */
  const save = (id: string): Promise<boolean> => {
    const key = LINE(id);
    const typed = drafts.words().find((w) => w.key === key)?.text;
    if (typed === undefined) {
      drafts.drop(key);
      return Promise.resolve(true);
    }
    const text = typed.trim();
    const c = changeOf(id);
    return send(c ? { id: c.id, set: () => ({ text, status: 'new', typed: true }) } : { line: { lineId: id.slice(1), text } }).then(
      () => {
        // Typed on while it was out: the editor stays with the newer words, also those typed back to the line as it was.
        const now = drafts.get(key);
        if (now?.text === typed) drafts.drop(key);
        else if (now) drafts.keep(key, { ...now, typed: true }, true);
        // Buttons come where Save was: a second tap must not press one.
        after(id);
        return true;
      },
      (e: Error) => {
        if (conflict(e)) void wording.refetch();
        drafts.fail(key, refusal(e));
        return false;
      },
    );
  };
  /** Saves every editor, one already refused aside: it waits for its own Try again. One whose line is gone waits to be discarded. */
  const saveAll = (but?: string) => Promise.all(drafts.editors().filter((id) => id !== but && drafts.current(id) !== undefined && !drafts.error(LINE(id))).map(save));
  const open = (id: string) => {
    const text = drafts.current(id);
    if (text === undefined || approving) return;
    void saveAll(id);
    if (!drafts.get(LINE(id))) drafts.keep(LINE(id), { text }, false);
    focusEditor(id);
  };
  const edit = (id: string) => {
    if (approving || !draft?.changes.some((c) => c.id === id)) return;
    open(id);
    goTo('notes');
  };
  /** The segment an editor is in. */
  const segOf = (id: string) => (inText(id) ? 'resume' : 'notes');
  /** To where a refused save says why: the notes, unless only an editor in the text was refused. */
  const toRefused = () => goTo(drafts.editors().some((id) => !inText(id) && drafts.error(LINE(id))) ? 'notes' : 'resume');
  /** A line in the text, once it is drawn again; a focus that has moved on stays where it is. */
  const focusLine = (lineId: string) => setTimeout(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    (doc.current?.querySelector<HTMLElement>(`[data-line="${lineId}"]`) ?? title.current)?.focus();
  });
  /** What an editor's own keys and buttons do; `done`: where the focus goes once it has closed. */
  const acts = (id: string, done: () => void) => ({
    onType: (text: string) => {
      // Typed means other than the line: typed back, the editor follows its line again.
      const typed = text.trim() !== drafts.current(id);
      drafts.type(LINE(id), { text, typed }, typed);
    },
    onSave: () => { void save(id).then((ok) => { if (ok) done(); else focusEditor(id); }); },
    onCancel: () => { drafts.drop(LINE(id)); after(id); done(); },
  });
  const editing = (id: string, lineId: string | null) => {
    const mine = drafts.get(LINE(id));
    // Words typed now would be saved without the term being put on this line.
    const adding = out.some((t) => draft?.missing.find((m) => m.term === t)?.home === lineId && lineId !== null);
    return mine && { text: mine.text!, unchanged: !drafts.words().some((w) => w.key === LINE(id)), readOnly: adding, error: drafts.error(LINE(id)) };
  };
  // Back waits for a save only when there is one to wait for.
  const back = () => {
    if (!drafts.words().some((w) => w.held && !drafts.error(w.key))) return onClose();
    if (leaving.current) return;
    leaving.current = true;
    void saveAll().then((ok) => {
      leaving.current = false;
      if (ok.every(Boolean)) onClose();
      else toRefused();
    });
  };
  // The browser's own Back takes the window without asking it.
  const flush = useRef<() => unknown>(() => undefined);
  flush.current = saveAll;
  useEffect(() => () => { void flush.current(); unsay('wording-line'); unsay('wording-added'); }, []);

  /** A button's answer. A second press of a double press, and one just after its own redraw, does nothing. */
  const press = (key: string, patch: Patch, e: MouseEvent | undefined, done?: (v: ReviewView) => void, failed: (e: Error) => void = refusedPut) => {
    if (e && early(key, e)) return;
    setSaid(null);
    void send(patch).then((v) => { redrawn(key); done?.(v); }, failed);
  };
  const change = (c: WordingChange, e: MouseEvent, set: Partial<PutChange>, done?: (v: ReviewView) => void) => {
    focusTitle(`c:${c.id}`);
    press(`c:${c.id}`, { id: c.id, set: () => set }, e, done);
  };
  const newVersion = (c: WordingChange, e: MouseEvent) => {
    // What it printed as their words, so Undo puts the same line back.
    const only = source.anyLine && mineOnly(c);
    const theirs = c.lineId !== null && c.text !== c.ai && !only ? { text: lineOf({ ...c, status: 'new' }), status: c.status } : null;
    change(c, e, c.lineId === null || only ? { status: 'new' } : { text: c.ai, status: 'new' }, theirs ? (v) => {
      const left = lineOf(v.draft!.changes.find((x) => x.id === c.id)!);
      toast('Your words were replaced.', {
        undo: { said: theirs.status === 'old' ? 'The old words are back.' : 'Your words are back.', failed: "Couldn't bring your words back.", run: () => send({
          id: c.id,
          set: (now) => {
            // Anything done to the line since is newer than what Undo would put back.
            if (lineOf(now) !== left) throw new ApiError(409, 'That line changed since.');
            return theirs;
          },
        }) },
      });
    } : undefined);
  };
  /** The draft as it is now, for a message's button pressed later. */
  const latest = useRef({ edit, draft });
  latest.current = { edit, draft };

  const answer = (term: string, a: Pressed, e?: MouseEvent) => {
    const key = `t:${term}`;
    if (e && early(key, e)) return;
    const m = draft?.missing.find((x) => x.term === term);
    const home = m?.home ?? null;
    const line = draft?.changes.find((c) => c.lineId !== null && c.lineId === home);
    const adding = a?.used === true;
    const was = a === null && m?.answer?.used ? m.answer : null;
    // With options the server renames the card to the one picked, and Undo gives the item its own name back.
    const picked = a?.used ? a.skill : undefined;
    const named = a?.used ? picked ?? term : was && m?.choices ? m.spellings[0] : term;
    const skill = m?.choices && was ? term : picked;
    focusTitle(key);
    const shownAnswer = m?.answer ?? null;
    // A restored note that is sent is the person's again: refused, it stops Approve like any other.
    const mine = drafts.get(TERM(term));
    if (adding && mine?.restored) drafts.keep(TERM(term), { job: mine.job, note: mine.note }, true);
    const go = () => press(key, { term, was: shownAnswer, answer: a }, undefined, () => {
      setOut((all) => all.filter((t) => t !== term));
      if (named !== term) setFocusAt({ at: `[data-title=${JSON.stringify(`t:${named}`)}]` });
      if (was) {
        if (added.current === term) unsay('wording-added');
        // Undo of + puts the note back in the + form, as it last read.
        const note = draft?.changes.find((c) => c.lineId === null && c.terms.includes(term))?.text ?? was.note;
        if (note && !drafts.get(TERM(named))?.note) drafts.keep(TERM(named), { job: was.job, note, restored: true, ...(skill && { skill }) }, false);
      }
      if (!adding) return;
      // A form typed in since (the window left and opened again) is not the one sent: it stays.
      const now = drafts.get(TERM(term));
      if (now?.job === a.job && (now.note ?? '') === a.note && now.skill === picked) {
        drafts.drop(TERM(term));
        setForm((open) => (open === term ? null : open));
      }
      const label = view?.lists.find((l) => l.id === home)?.label ?? view?.jobs.find((j) => j.id === a.job)?.employer;
      added.current = named;
      toast(`${named} added under ${label}.`, {
        id: 'wording-added',
        action: {
          label: 'Show it',
          onClick: () => {
            const all = latest.current.draft?.changes.filter((c) => c.terms.includes(named)) ?? [];
            const c = all.find((x) => x.lineId !== null) ?? all[0];
            if (!c) return;
            goTo('resume');
            setPoint({ id: c.id, focus: true });
          },
        },
      });
    }, (err) => {
      if (adding) {
        setOut((all) => all.filter((t) => t !== term));
        if (conflict(err)) void wording.refetch();
        drafts.fail(TERM(term), refusal(err));
      } else if (conflict(err) && err.message.startsWith(WORDING_REFUSED.yourWords)) {
        toast(err.message, { id: 'wording-line', action: line && { label: 'Edit line', onClick: () => latest.current.edit(line.id) } });
      } else refusedPut(err);
    });
    if (adding) setOut((all) => [...all, term]);
    // Typed words on the line go first, as they would by any other way out of the editor.
    const typedOn = line && [line.id, lineEditor(line.lineId!)].find((id) => drafts.words().some((w) => w.key === LINE(id)));
    if ((adding || was) && typedOn) void save(typedOn).then((ok) => { if (ok) go(); else if (adding) setOut((all) => all.filter((t) => t !== term)); });
    else go();
  };

  /** The open question about a figure a change's typed words add. */
  const question = (c: ReviewDraft['changes'][number]): Figure | undefined => {
    // The server says it only while the question is open.
    const figure = c.ask?.figure;
    if (!figure) return undefined;
    const key = ASK(c.id);
    const typed: FigureTyped = drafts.get(key) ?? {};
    const lineId = view!.ids[c.id];
    const printed = (id: string) => lines.has(id) || draft!.changes.some((x) => x.lineId === id);
    // The record line is printed as it reads, or under a change of it (the change's own line, too); or a ticked line is.
    const general = !('added' in figure) && ([...lines.values()].includes(figure.fact)
      || draft!.changes.some((x) => x.lineId !== null && x.old === figure.fact) || tickedOf(figure, typed).some(printed));
    // The buttons go with the question: the focus goes to the card's title, else back to the line.
    const answered = () => { drafts.drop(key); focusLine(lineId); };
    const refused = (e: Error) => {
      if (conflict(e)) void wording.refetch();
      if (!drafts.get(key)) drafts.keep(key, {}, false);
      drafts.fail(key, notSaved(e));
    };
    return {
      id: c.id, words: openAsk(c)!, figure, typed, general, busy: source.putting, error: drafts.error(key),
      onType: (value) => drafts.type(key, value, value.record !== undefined),
      onYes: (e) => {
        focusTitle(`c:${c.id}`);
        const record = 'edit' in figure && figure.edit ? (typed.record ?? figure.now).trim() : undefined;
        press(`c:${c.id}`, { yes: { id: c.id, also: tickedOf(figure, typed), ...(record !== undefined && { record }) } }, e, () => {
          answered();
          toast('Added to your record.');
        }, refused);
      },
      onBack: (e) => {
        focusTitle(`c:${c.id}`);
        const before = c.before;
        press(`c:${c.id}`, { id: c.id, set: () => (before ? { text: before.text, status: before.status } : { status: 'old' }) }, e, answered, refused);
      },
    };
  };
  const card = (c: ReviewDraft['changes'][number], editable?: boolean, under?: { was: boolean }) => (
    <WordingCard change={c} job={source.anyLine} question={question(c)} under={under}
      editing={editable ? editing(c.id, c.lineId) : undefined}
      onOld={(e) => change(c, e, { status: 'old' })}
      onNew={(e) => newVersion(c, e)}
      onRight={(e) => change(c, e, { ok: true })}
      onCheck={() => check(c)}
      onEdit={() => { setPicked(null); edit(c.id); }}
      {...acts(c.id, () => focusTitle(`c:${c.id}`))}
      onSave={() => { focusTitle(`c:${c.id}`); void save(c.id).then((ok) => { if (!ok) focusEditor(c.id); }); }} />
  );
  const job = source.anyLine && view ? {
    gaps: view.gaps,
    question: (c: ReviewDraft['changes'][number]) => { const q = question(c); return q && <FigureQuestion {...q} />; },
    editor: (lineId: string) => {
      const id = lineEditor(lineId);
      const mine = editing(id, lineId);
      return mine && <LineEditor id={id} editing={mine} {...acts(id, () => focusLine(lineId))} />;
    },
    onEdit: (lineId: string) => open(lineEditor(lineId)),
    career: source.career!,
  } : undefined;
  const words = drafts.words();
  const gone = words.filter((w) => w.id !== undefined && !w.held);
  // Its line goes with the words it was about: a later edit does not bring it back.
  useEffect(() => { if (!words.length) setSaid((now) => (now === UNSAVED ? null : now)); }, [words.length]);

  /** Words typed and not sent would be left out of a PDF: true, with the person taken to them, wherever they are. */
  const unsent = () => {
    const first = words[0];
    if (!first) return false;
    setSaid(UNSAVED);
    goTo(first.id !== undefined && first.held ? segOf(first.id) : 'notes');
    if (first.term !== undefined) {
      setForm(first.term);
      setFocusAt({ at: '[data-form-note]' });
    } else if (first.held) focusEditor(first.id);
    else setFocusAt({ at: `[data-gone="${first.id}"]` });
    return true;
  };
  /** Typed words that have no line to stand on, to be read or discarded. */
  const kept = (list: typeof words, said: string, home: () => void) => list.map(({ key, id, text }) => (
    <div key={key} data-gone={id} tabIndex={-1} className="mt-2.5 grid justify-items-start gap-2 rounded-xl border px-3 py-2.5 wrap-anywhere">
      <p role="alert">{said}</p>
      <p className="whitespace-pre-wrap">{text}</p>
      <Button variant="outline" className="compact:h-11" onClick={() => { drafts.drop(key); home(); }}>Discard</Button>
    </div>
  ));
  const approvePress = () => {
    if (sending.current || ask?.out || !answered() || unsent()) return;
    const { updatedAt, hash } = shown!.view;
    if (updatedAt === null || hash === null) return;
    sending.current = true;
    approve.mutateAsync({ updatedAt, hash }).then(onApproved, (e: unknown) => {
      if (conflict(e)) void wording.refetch();
    }).finally(() => { sending.current = false; });
  };
  const approveButton = (className?: string) => (
    <Button className={cn('compact:h-auto compact:min-h-11', className)} disabled={!shown || !!why || approve.isPending || source.putting || !!ask?.out} aria-describedby={why ? 'wording-why' : undefined} onClick={approvePress}>
      {approve.isPending ? 'Approving…' : <><Check aria-hidden />Approve</>}
    </Button>
  );
  const check = (c: WordingChange) => {
    setSaid(null);
    void send({ id: c.id, set: (now) => ({ checked: isChecked(now) ? null : lineOf(now) }) }).catch(refusedPut);
  };
  const sheet = carded.find((c) => c.id === picked);

  const { sides, ask } = source;
  const both = seg === 'both' && !!sides;
  const WISH = `review:${source.key}:ask-box`;
  const wish = drafts.get(WISH)?.text ?? '';
  const show = (id: string) => {
    // On a phone's notes the card is what is in sight. What was taken back or out is no marked line: its card, too.
    const line = compact && seg === 'notes' ? null : doc.current?.querySelector(`[data-change="${id}"]`);
    if (line) return setPoint({ id, focus: true });
    goTo('notes');
    document.querySelector(`[data-card="${id}"]`)?.scrollIntoView({ block: 'nearest' });
    focusTitle(`c:${id}`);
  };
  const sendWish = () => {
    const text = wish.trim();
    if (!ask || ask.out || wishing.current || !text || approving) return;
    // A line already refused waits for its own Try again: the wish waits for it.
    if (words.some((w) => w.held && drafts.error(w.key))) return toRefused();
    wishing.current = true;
    setTold({ said: '', show: null });
    // Typed words go first: the change is made on the draft that has them.
    void saveAll().then(async (ok) => {
      if (!ok.every(Boolean)) return toRefused();
      const { said, show: about, done } = await ask.send(text);
      setTold({ said, show: about });
      // Nothing done: the wish stays, to be said another way.
      if (done && drafts.get(WISH)?.text?.trim() === text) drafts.drop(WISH);
    }).catch((e: Error) => setTold({ said: `Not sent: ${e.message.replace(/\.$/, '')}.`, show: null })).finally(() => { wishing.current = false; });
  };
  const askBox = ask && shown && !(compact && drafts.editors().some((id) => drafts.current(id) !== undefined)) && (
    <AskBox text={wish} out={ask.out} said={told.said} onType={(text) => drafts.type(WISH, { text }, !!text.trim())} onSend={sendWish} onStop={ask.stop}
      onShow={told.show !== null && carded.some((c) => c.id === told.show) ? () => show(told.show!) : undefined} />
  );
  /** What stands over the changes in both views. */
  const top = shown && (
    <>
      {source.boxes}
      {shown.draft.removed > 0 && <p role="status" className="mb-3 rounded-lg border bg-muted px-3 py-2">{goneText(shown.draft.removed)}</p>}
      <TermBox words={source.words} missing={shown.draft.missing} changes={shown.draft.changes} jobs={shown.view.jobs}
        form={form === null ? null : {
          // Open for a term with no answer, and for as long as something typed is kept.
          term: form, job: drafts.get(TERM(form))?.job ?? '', note: drafts.get(TERM(form))?.note ?? '', skill: drafts.get(TERM(form))?.skill,
          kept: !!drafts.get(TERM(form)), out: out.includes(form), error: drafts.error(TERM(form)),
        }}
        onPlus={(term, e) => {
          if (early(`t:${term}`, e)) return;
          redrawn(`t:${term}`);
          setForm(form === term ? null : term);
          if (form !== term) setFocusAt({ at: '[data-form-first]' });
        }}
        onClose={() => { drafts.drop(TERM(form!)); setForm(null); focusTitle(`t:${form}`); }}
        onType={(v) => drafts.type(TERM(form!), v, !!v.note.trim())}
        onAnswer={answer} />
    </>
  );
  const tally = `${carded.length ? plural(changes.length, 'change') : source.words.none}${n > 0 ? `, ${n} of ${changes.length} checked` : ''}`;
  /** Typed words whose line is gone. */
  const lost = () => kept(gone, 'This line is gone. Your text:', () => (list.current ?? title.current)?.focus());
  const look = (v: typeof seg) => {
    // A refused save is said where its editor is: back to it.
    void saveAll().then((ok) => { if (!ok.every(Boolean)) toRefused(); });
    setSeg(v);
  };

  return (
    <section aria-label={source.title} className="@container flex h-full min-h-0 flex-col bg-card [@media(height<480px)]:overflow-auto">
      <div className="flex flex-none items-center gap-2 border-b px-2 py-2 @max-[18rem]:gap-[4px] @max-[18rem]:px-[4px]">
        <Button variant="ghost" size="icon" className={cn('compact:size-11', HEAD_KEY)} aria-label={`Back to ${source.back}`} title={`Back to ${source.back}`} onClick={back}><ChevronLeftIcon aria-hidden /></Button>
        <div className="min-w-0 flex-1 wrap-anywhere">
          <h2 ref={title} tabIndex={-1} data-focus-home className="text-base font-semibold outline-none">{source.title}</h2>
          {sub ? <p className="text-sm text-muted-foreground @max-[18rem]:hidden">{sub}</p>
            : wording.isPending && <Skeleton className="mt-1 h-4 w-40 @max-[18rem]:hidden" />}
        </div>
        {!compact && sides && (
          <div role="group" aria-label="View" inert={approving} className="flex gap-0.5 rounded-lg bg-muted p-0.5">
            {([['Side note', false, PanelRightIcon], ['Side-by-side', true, Columns2Icon]] as const).map(([label, v, Icon]) => (
              <Button key={label} variant="ghost" size="icon" aria-pressed={both === v} aria-label={label} title={label} className={cn('text-muted-foreground', PRESSED)} onClick={() => look(v ? 'both' : 'notes')}><Icon aria-hidden /></Button>
            ))}
          </div>
        )}
        <Button variant="outline" size={compact ? 'icon' : 'default'} className={cn('compact:size-11', HEAD_KEY)} aria-label="Download" title="Download" disabled={!shown || download.isPending} onClick={() => { if (answered() && !unsent()) download.mutate(); }}>
          <Download aria-hidden />{!compact && 'Download'}
        </Button>
        {!compact && approveButton()}
      </div>
      {compact && (
        <div role="group" aria-label="View" inert={approving} className="mx-3 my-2 flex flex-none flex-wrap gap-0.5 @max-[18rem]:mx-[8px] rounded-lg bg-muted p-0.5">
          {([['Side note', 'notes'], ['Resume', 'resume'], ...(sides ? [['Side-by-side', 'both'] as const] : [])] as const).map(([label, v]) => (
            <Button key={v} variant="ghost" aria-pressed={seg === v} className={cn(VIEW, PRESSED)} onClick={() => look(v)}>{label}</Button>
          ))}
        </div>
      )}
      {asking && openAsk(asking) && alertLine(`Answer the question about ${asked(asking, openAsk(asking)!.slice(0, 1))} first.`)}
      {approve.error && alertLine(approve.error.message)}
      {said && alertLine(said)}
      {why && <p id="wording-why" className="flex-none border-b px-4 py-2 text-sm text-muted-foreground">{why}</p>}

      {!shown && !wording.isPending ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-auto">
          {source.empty(onClose)}
          {words.length > 0 && <div className="mx-auto w-full max-w-md px-4 pb-4 text-sm">{kept(words, 'Not saved. Your text:', () => title.current?.focus())}</div>}
        </div>
      ) : both && shown?.view.general ? (
        <div ref={doc} inert={approving} className={cn(SCROLL, 'flex-1 bg-muted [@media(height<480px)]:flex-none [@media(height<480px)]:overflow-visible')}>
          <div className="px-2 pb-2 min-[840px]:px-4 min-[840px]:pb-4">
            {/* No padding over the columns' heads: a line would show above them as they stick. */}
            <div className="mx-auto max-w-[1240px] pt-2 text-sm [&>*]:bg-card">{top}{lost()}</div>
            <SideBySide heads={[sides[0], `${sides[1]}: ${tally}`]} general={shown.view.general} doc={shown.doc} draft={shown.draft} ids={shown.view.ids} gaps={shown.view.gaps}
              note={(c) => ({ body: card(c, true, { was: compact }), editing: !!editing(c.id, c.lineId) })} editor={job!.editor} onEdit={job!.onEdit} onCheck={check} career={source.career!} />
          </div>
          {askBox}
        </div>
      ) : (
        <div ref={split.row} inert={approving} className="flex min-h-0 flex-1 [@media(height<480px)]:flex-none">
          {(!compact || seg === 'resume') && (
            <div ref={doc} className={cn(SCROLL, 'min-w-0 flex-1 bg-muted')}>
              <div className="p-2 min-[840px]:p-4">
              {shown ? <DraftDocument contact={shown.view.contact} doc={shown.doc} draft={shown.draft} ids={shown.view.ids} job={job} onPick={(id) => { if (!approving) setPicked(id); }} onCheck={check} card={card} /> : <Skeleton className="h-full min-h-60 w-full" />}
              </div>
              {compact && askBox}
            </div>
          )}
          {!compact && <div {...split.handle} className={HANDLE} />}
          {(!compact || seg === 'notes') && (
            <aside aria-label="Notes" className={cn(SCROLL, 'min-w-0', compact ? 'flex-1' : 'border-l')} style={compact ? undefined : { width: split.width, flexShrink: 0 }}>
              <div className="flex-1 p-3 text-sm @max-[18rem]:p-[8px]">
              {!shown ? <div className="grid gap-3"><Skeleton className="h-24 w-full" /><Skeleton className="h-40 w-full" /></div> : (
                <>
                  {top}
                  <h3 ref={list} tabIndex={-1} className="text-base font-semibold outline-none">{tally}</h3>
                  {changes.length > 0 && <p className="mb-2 text-xs text-muted-foreground">Check marks are optional. They help you keep track.</p>}
                  <ul aria-label="Changes" className="grid gap-2.5">
                    {carded.map((c) => <li key={c.id} data-card={c.id} className="rounded-xl border px-3 py-2.5 @max-[18rem]:px-[8px]">{card(c, true)}</li>)}
                  </ul>
                  {lost()}
                </>
              )}
              </div>
              {askBox}
            </aside>
          )}
        </div>
      )}
      {compact && (
        <div className="flex flex-none flex-wrap items-center gap-3 border-t bg-card px-3 py-2 [@media(height<480px)]:sticky [@media(height<480px)]:bottom-0">
          {shown && <span className="text-xs whitespace-nowrap text-muted-foreground @max-[18rem]:hidden">{n} of {changes.length} checked</span>}
          {approveButton('flex-1')}
        </div>
      )}
      <LineSheet open={compact && !!sheet} onClose={() => setPicked(null)}>{sheet && card(sheet)}</LineSheet>
    </section>
  );
}
