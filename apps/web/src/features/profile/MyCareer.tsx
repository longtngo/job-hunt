import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { normDates, type CareerQuestion, type CareerView, type Choice } from '@jh/shared';
import { useCareer, useCareerRead, useCareerStop, useIntegrations, useLinkedinTask, useUploadResume } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { shortDate } from '@/lib/format';
import { toast } from '@/lib/messages';
import { refused } from '@/lib/too-soon';
import { cn } from '@/lib/utils';
import { CareerForm, CareerRecord, DATES, useCareerSend, useOpen, type Send } from './CareerRecord';
import { Act, CONTROL, useKeepFocus, WARN } from './SettingRow';
import { Fold, SourceBox, StopButton, useBoxPress, useFolds, type Folds } from './skill-parts';

const day = (at: number) => shortDate(new Date(at).toISOString());
const openOf = (v: CareerView) => v.questions.filter((q) => q.open);
/** The number on the page's row in the list: none while reading or failed. */
export const careerCount = (v: CareerView | undefined) => (v && v.state !== 'running' && v.state !== 'failed' ? openOf(v).length : 0);

/** The box on the Resume card. */
export function CareerEntry({ onOpen }: { onOpen: () => void }) {
  const { data } = useCareer();
  if (!data?.on || !data.career) return null;
  const open = openOf(data);
  const differ = open.filter((q) => q.kind === 'field').length;
  const adds = open.length - differ;
  if (!open.length) {
    if (!data.linkedin) return null;
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <p>Nothing left to settle with LinkedIn.</p>
        <Button type="button" variant="outline" className={CONTROL} onClick={onOpen}>Open My career</Button>
      </div>
    );
  }
  const says = [differ > 0 && `differs in ${differ} ${differ === 1 ? 'place' : 'places'}`, adds > 0 && `adds ${adds}`].filter(Boolean).join(' and ');
  return (
    <div className={cn(WARN, 'mt-2 border border-mid text-foreground')}>
      <p className="font-semibold">LinkedIn {says}</p>
      <p>Say once what is right.</p>
      <Button type="button" className={cn(CONTROL, 'mt-2')} onClick={onOpen}>{open.length === 1 ? 'Settle it' : `Settle all ${open.length}`}</Button>
    </div>
  );
}

const name = (q: CareerQuestion) => {
  if (q.kind === 'field') return `${q.job!.employer}, ${q.job!.title}: ${q.field}`;
  if (q.kind === 'job') return `${q.job!.title}, ${q.job!.employer}`;
  if (q.kind === 'line') return q.job ? `${q.job.employer}: one more line` : 'One more line, no job named';
  return q.kind === 'education' ? 'One more education entry' : 'One more certification';
};

function Option({ label, value, pressed, recommended, onClick }: { label: string; value: string; pressed: boolean; recommended?: boolean; onClick: () => void }) {
  return (
    <Button type="button" variant="ghost" aria-pressed={pressed} onClick={onClick}
      className="grid h-auto min-h-15 w-full shrink grid-cols-[minmax(0,1fr)_1.25rem] content-start items-center gap-x-1.5 border-muted-foreground px-2.5 py-2 text-left whitespace-normal aria-pressed:border-hi aria-pressed:bg-hi-soft compact:min-h-13">
      <span className="col-start-1 flex flex-wrap gap-x-2 text-xs font-normal text-muted-foreground">{label}{recommended && <span className="font-semibold text-hi">Recommended</span>}</span>
      {pressed && <Check aria-hidden className="col-start-2 row-span-2 row-start-1 size-5 text-hi" />}
      <span className="col-start-1 font-semibold wrap-anywhere">{value}</span>
    </Button>
  );
}

/** The value typed where neither source is right. */
function Own({ q, api }: { q: CareerQuestion; api: Send }) {
  const key = `career:typed:${q.id}`;
  const [open, setOpen] = useOpen(key);
  const label = q.field === 'dates' ? 'Dates' : 'Title';
  if (open) {
    return (
      <div className="basis-full"><CareerForm draft={key} label={`${label}: ${name(q)}`} home={`own-${q.id}`} onClose={() => setOpen(false)}
        saved={{ v: q.value ?? q.options[0]?.value ?? '' }} fields={[{ key: 'v', label }]}
        check={(v, changed) => {
          if (!changed.length) return undefined;
          if (!v.v.trim()) return ['v', 'Type what is right.'];
          return q.field === 'dates' && !normDates(v.v) ? ['v', DATES] : undefined;
        }}
        send={(v, changed) => (changed.length ? api.send({ op: 'answer', answers: { [q.id]: { value: v.v } } }) : null)} /></div>
    );
  }
  if (!q.open && q.picked === 'you') {
    return <div className="mt-2 basis-full"><Button type="button" variant="ghost" data-f={`own-${q.id}`} aria-pressed onClick={() => setOpen(true)} className="grid h-auto min-h-15 w-full shrink justify-start border-hi bg-hi-soft px-2.5 py-2 text-left whitespace-normal">
      <span className="text-xs font-normal text-muted-foreground">Your own words</span><span className="font-semibold wrap-anywhere">{q.value}</span>
    </Button></div>;
  }
  return <Button type="button" variant="link" data-f={`own-${q.id}`} aria-label={`Neither is right: ${name(q)}`} className={cn(CONTROL, 'px-0 underline')} onClick={() => setOpen(true)}>Neither is right</Button>;
}

function Card({ q, news, api }: { q: CareerQuestion; news: number | null; api: Send }) {
  const answer = (choice: Choice) => void api.send({ op: 'answer', answers: { [q.id]: choice } });
  // What is pressed: the option that says what was picked. An open question has none.
  const on = q.open || q.picked === 'you' ? undefined : (q.options.find((o) => o.choice === q.picked && (q.kind !== 'field' || o.value === q.value)) ?? q.options.find((o) => o.value === q.value))?.choice;
  const source = (o: CareerQuestion['options'][number]) => {
    if (o.choice === 'mine') return q.open ? 'My career' : 'Your own words';
    const what = o.choice === 'linkedin' ? 'LinkedIn' : news ? 'New resume' : 'Resume';
    return o.at ? `${what}, ${day(o.at)}` : what;
  };
  const d = q.detail;
  return (
    <article data-q={q.id} className="mb-2.5 rounded-[10px] border px-3.5 py-3 text-sm">
      <h3 tabIndex={-1} className="font-semibold wrap-anywhere outline-none">{name(q)}</h3>
      {d && (
        <>
          <p className="text-muted-foreground">{[d.dates, d.place].filter(Boolean).join(' · ')}</p>
          <ul className="mt-1.5 list-disc pl-5 wrap-anywhere">{d.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
        </>
      )}
      {!d && q.text && <p className="mt-1 wrap-anywhere">{q.text}</p>}
      <div role="group" aria-label={name(q)} className="mt-2 grid grid-cols-2 gap-2 compact:grid-cols-1">
        {q.kind === 'field'
          // A pick in the person's own words is shown once: by `Own`, below.
          ? q.options.filter((o) => q.open || q.picked !== 'you' || o.choice !== 'mine').map((o) => <Option key={o.choice} label={source(o)} value={o.value || 'Not given'} recommended={o.choice === q.recommended} pressed={on === o.choice} onClick={() => answer(o.choice)} />)
          : (
            <>
              <Option label="Add" value="Yes, I did this" recommended={q.recommended === 'add'} pressed={q.picked === 'add'} onClick={() => answer('add')} />
              <Option label="Leave out" value={q.kind === 'job' ? 'Keep it off my career' : 'Not true, or not needed'} recommended={q.recommended === 'skip'} pressed={q.picked === 'skip'} onClick={() => answer('skip')} />
            </>
          )}
      </div>
      {q.kind === 'field' ? (
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-4 compact:grid compact:justify-items-start">
          <span className="text-muted-foreground">{q.why}</span>
          <Own q={q} api={api} />
        </div>
      ) : <p className="mt-2 text-muted-foreground">{q.why}</p>}
    </article>
  );
}

function Picks({ questions, folds, onChange }: { questions: CareerQuestion[]; folds: Folds; onChange: (id: string) => void }) {
  if (!questions.length) return null;
  const said = (q: CareerQuestion) => {
    if (q.kind !== 'field') return q.picked === 'add' ? 'Added from LinkedIn' : 'Left out';
    return `${q.value || 'Not given'} (${q.picked === 'you' ? 'your words' : q.picked === 'linkedin' ? 'LinkedIn' : 'resume'})`;
  };
  return (
    <div className="border-t">
      <Fold id="career-picks" title="Your picks" extra={questions.length} def={false} folds={folds}>
        {questions.map((q) => (
          <div key={q.id} className="flex items-center justify-between gap-3 border-b py-2 text-sm last:border-b-0">
            <div className="min-w-0 wrap-anywhere">{name(q)}<p className="text-muted-foreground">{said(q)}</p></div>
            <Button type="button" variant="outline" className={CONTROL} aria-label={`Change ${name(q)}${q.text ? `: ${q.text}` : ''}`} onClick={() => onChange(q.id)}>Change</Button>
          </div>
        ))}
      </Fold>
    </div>
  );
}

function Unplaced({ view, api }: { view: CareerView; api: Send }) {
  const n = view.unplaced.length;
  if (!n) return null;
  return (
    <section data-mark className={cn(WARN, 'mt-2.5 border border-mid text-foreground')}>
      <h2 tabIndex={-1} className="font-semibold outline-none">{n === 1 ? '1 line of your resume found no place' : `${n} lines of your resume found no place`}</h2>
      <p>Say where each one belongs.</p>
      {view.unplaced.map((l) => (
        <label key={l.id} data-row className="mt-2 grid gap-1 border-t border-mid/40 pt-2 wrap-anywhere">
          {l.text}
          <select data-f={`place-${l.id}`} className={cn(CONTROL, 'max-w-85 rounded-lg border border-input bg-card px-2')} value="" onChange={(e) => {
            const to = e.target.value;
            void api.send({ op: 'place', id: l.id, to }).then((r) => { if (r) api.undoable(to === 'out' ? 'Line left out' : 'Line placed', `career-place-${l.id}`, r.undo, () => document.querySelector<HTMLElement>(`[data-f="place-${l.id}"]`)); });
          }}>
            <option value="" disabled>Where does it belong?</option>
            {view.career?.jobs.map((j) => <option key={j.id} value={j.id}>{j.title}, {j.employer}</option>)}
            <option value="summary">Summary</option>
            <option value="out">Leave it out</option>
          </select>
        </label>
      ))}
    </section>
  );
}

const WORDS = { '10': 'Reading your resume', '01': 'Reading your LinkedIn', '11': 'Reading your resume and LinkedIn' };
const NOT_READ = ['Your resume could not be read.', 'LinkedIn could not be read.'];

export function MyCareer({ onAccounts }: { onAccounts: () => void }) {
  const { data, isError, refetch } = useCareer();
  const li = useIntegrations().data?.linkedin;
  const read = useCareerRead();
  const stop = useCareerStop();
  const profile = useLinkedinTask('profile');
  const upload = useUploadResume();
  const api = useCareerSend();
  const folds = useFolds();
  const file = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const press = useBoxPress(box);
  const keep = useKeepFocus();
  const qc = useQueryClient();
  // The questions shown in this visit: an answered card stays where it was.
  const [visit, setVisit] = useState<ReadonlySet<string>>(new Set());
  const [jump, setJump] = useState<string>();
  // "New resume read" is marked seen on Done, or on leaving the page after it was shown with no question left open.
  const news = data?.news ?? null;
  const shown = useRef(false);
  const seenOnLeave = useRef(false);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    // A tick later: StrictMode takes the page away and puts it straight back.
    return () => { gone.current = true; queueMicrotask(() => { if (gone.current && seenOnLeave.current) void api.send({ op: 'seen' }); }); };
  }, []);
  // A LinkedIn read that just ended may have started the career read.
  const fetching = li?.task?.kind === 'profile' && li.task.running;
  const was = useRef(fetching);
  useEffect(() => {
    if (was.current && !fetching) for (const key of ['career', 'profile']) void qc.invalidateQueries({ queryKey: [key] });
    was.current = fetching;
  }, [fetching, qc]);
  useEffect(() => {
    if (!jump) return;
    const h = document.querySelector<HTMLElement>(`[data-q="${jump}"] h3`);
    if (!h) return;
    setJump(undefined);
    h.scrollIntoView({ block: 'center' });
    h.focus({ preventScroll: true });
  });
  // A double press lands on what the first one brought: the second is not taken where it is near and on something else.
  const last = useRef<{ x: number; y: number; t: number; b: Element }>(undefined);
  // A press elsewhere in between (the message's Undo) makes the next one a new press.
  useEffect(() => {
    const elsewhere = (e: Event) => { if (!keep.box.current?.contains(e.target as Node)) last.current = undefined; };
    document.addEventListener('pointerdown', elsewhere, true);
    return () => document.removeEventListener('pointerdown', elsewhere, true);
  }, [keep.box]);
  const hold = (e: React.MouseEvent) => {
    const b = (e.target as Element).closest('button');
    if (!b || !e.detail) return;
    const l = last.current;
    if (l && l.b !== b && Date.now() - l.t < 800 && Math.hypot(e.clientX - l.x, e.clientY - l.y) < 40) {
      e.preventDefault();
      e.stopPropagation();
      refused(b);
      return;
    }
    last.current = { x: e.clientX, y: e.clientY, t: Date.now(), b };
  };

  const open = data ? openOf(data) : [];
  if (open.some((q) => !visit.has(q.id))) setVisit(new Set([...visit, ...open.map((q) => q.id)]));
  const cards = data?.questions.filter((q) => q.open || visit.has(q.id)) ?? [];
  const left = open.length;
  const count = !left ? 'Nothing left to settle' : `${left === cards.length ? left : `${left} of ${cards.length}`} to settle`;

  const running = data?.state === 'running';
  const reading = running || !!fetching;
  const sources = fetching ? '01' : `${data?.reading.includes('resume') ? 1 : 0}${data?.reading.includes('linkedin') ? 1 : 0}`;
  const title = WORDS[sources as keyof typeof WORDS] ?? WORDS['10'];
  const stopped = data?.state === 'stopped' && (data.reading.includes('resume') ? 'Stopped. Nothing was changed.' : 'Stopped. Your resume was read.');
  const said = !data ? '' : reading ? title : [data.state === 'failed' ? data.error : stopped, cards.length > 0 && count].filter(Boolean).join(' ');

  /** LinkedIn that was read from LinkedIn is read there again; anything else is read from what the app holds. */
  const again = (detail: number) => {
    if (li?.profile?.source !== 'linkedin') return press(read, detail);
    if (li.login.state !== 'ok') return onAccounts();
    press({ mutate: (v, o) => profile.mutate(v, { ...o, onError: (e) => toast.error(e.message, { id: 'career-linkedin' }) }) }, detail);
  };
  const uploadButton = () => file.current?.click();

  let body: React.ReactNode;
  if (!data) {
    body = isError
      ? <div role="alert" className="flex flex-wrap items-center gap-3 py-2 text-sm"><p>Couldn&apos;t load your career.</p><Button type="button" variant="outline" className={CONTROL} onClick={() => void refetch()}>Try again</Button></div>
      : <div className="py-4"><Skeleton className="h-40 w-full" /></div>;
  } else if (!reading && !data.resume && !data.career) {
    body = (
      <div className="grid justify-items-center gap-3 py-16 text-center text-sm">
        <p>Your career starts from your resume.</p>
        <Button type="button" className={CONTROL} aria-disabled={upload.isPending || undefined} onClick={() => { if (!upload.isPending) uploadButton(); }}>Upload resume</Button>
        {upload.isError && <p role="alert" className="text-destructive">{upload.error.message}</p>}
      </div>
    );
  } else {
    const failed = !reading && data.state === 'failed';
    const older = !reading && !failed && !stopped && !!data.linkedin?.older;
    const fresh = !reading && !failed && !stopped && !older && news !== null;
    const none = !reading && !failed && !stopped && !older && !fresh && !data.linkedin;
    const tone = failed || older ? 'border-mid bg-mid-soft' : fresh ? 'border-new bg-new-soft' : undefined;
    const button = (label: string, onClick: (e: React.MouseEvent) => void, variant: 'outline' | 'default' = 'outline') =>
      <Button key={label} type="button" variant={variant} data-next className={CONTROL} onClick={onClick}>{label}</Button>;
    const when = (what: string, at: number | null | undefined) => `${what} read${at ? ` ${day(at)}` : ''}`;
    let words: React.ReactNode;
    let act: React.ReactNode = null;
    /** What a new resume brought: seen once it has been on screen. */
    const brought = () => {
      shown.current = true;
      const lines = (n: number, one: string, many: string) => n > 0 && `${n} ${n === 1 ? `line ${one}` : `lines ${many}`}`;
      return (
        <>
          <p>Your picks and own lines stayed. {lines(data.added, 'is new.', 'are new.')}</p>
          {data.gone > 0 && <p>{lines(data.gone, 'is no longer on it. It stays here.', 'are no longer on it. They stay here.')}</p>}
        </>
      );
    };
    if (reading) {
      words = <><p className="font-semibold">{title}</p><p>A few minutes. You can leave this page.</p></>;
      if (running) act = <StopButton type="button" variant="outline" data-next className={CONTROL} onClick={(e) => press(stop, e.detail)}>Stop</StopButton>;
    } else if (failed) {
      const known = NOT_READ.includes(data.error ?? '');
      words = <><p className="font-semibold">{data.error}</p><p>{known && 'The AI gave no usable answer. '}{data.career ? 'Your uploaded resume still goes out.' : 'Nothing was changed, and your uploaded resume still goes out.'}</p></>;
      act = button('Try again', (e) => press(read, e.detail), 'default');
    } else if (stopped) {
      words = <p>{stopped}</p>;
      // Not `again`: a LinkedIn text that comes back unchanged would leave the resume unread.
      act = button('Read again', (e) => press(read, e.detail));
    } else if (older) {
      words = <><p className="font-semibold">LinkedIn was read before your resume.</p><p>Read it again first. Your picks stay.</p>{news !== null && brought()}</>;
      // Pasted or uploaded text is replaced on Accounts: reading the stored text again changes nothing.
      act = button('Read LinkedIn again', (e) => (li?.profile?.source === 'linkedin' ? again(e.detail) : onAccounts()));
    } else if (fresh) {
      words = <><p className="font-semibold">New resume read {day(news!)}</p>{brought()}</>;
    } else if (none) {
      words = <><p>{when('Resume', data.resume?.at)}. LinkedIn not added.</p><p className="text-muted-foreground">Your resume is enough. LinkedIn can add older jobs.</p></>;
      act = button('Add LinkedIn', () => onAccounts());
    } else {
      const both = [data.resume && when('Resume', data.resume.at), data.linkedin && when('LinkedIn', data.linkedin.at)].filter(Boolean).join(', ');
      words = <><p>{both}.</p><p className="text-muted-foreground">Your uploaded file is never changed.</p></>;
      act = button('Read again', (e) => again(e.detail));
    }
    body = (
      <>
        <SourceBox ref={box} busy={reading} words={words} className={tone}>{act}</SourceBox>
        {!reading && li?.task?.kind === 'profile' && li.task.error && <p className="mt-2 text-sm text-destructive">{li.task.error}</p>}
        {!reading && (
          <>
            <Unplaced view={data} api={api} />
            {cards.length > 0 ? (
              <>
                <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b bg-card py-2.5">
                  <b tabIndex={-1} data-f="career-count" className="outline-none">{count}</b>
                  {left > 0 ? (
                    <Act key="all" variant="default" busy={api.busy} className="h-auto min-h-9 shrink whitespace-normal compact:min-h-11" onClick={(e) => {
                      // This button goes: the count beside it takes the focus, before the answer redraws the bar.
                      e.currentTarget.parentElement!.querySelector('b')!.focus();
                      void api.send({ op: 'answer', answers: Object.fromEntries(open.map((q) => [q.id, q.recommended])) })
                        .then((r) => { if (r) api.undoable(`${left} settled as recommended`, 'career-all', r.undo, () => document.querySelector<HTMLElement>('[data-f="career-count"]')); });
                    }}>{left === 1 ? 'Use the recommended' : left === cards.length ? `Use the recommended for all ${left}` : `Use the recommended for the other ${left}`}</Act>
                  ) : <Button key="done" type="button" className={CONTROL} onClick={() => {
                    // Drawn at once, so the Jobs heading is there to take the focus this button had.
                    flushSync(() => setVisit(new Set()));
                    document.querySelector<HTMLElement>('[data-f="career-jobs"]')?.focus();
                    if (news !== null && shown.current) void api.send({ op: 'seen' });
                  }}><Check aria-hidden />Done</Button>}
                </div>
                {([[news ? 'Changed' : 'Different', cards.filter((q) => q.kind === 'field')], ['Only on LinkedIn', cards.filter((q) => q.kind !== 'field')]] as const).map(([group, qs]) => qs.length > 0 && (
                  <section key={group} data-mark>
                    <h2 tabIndex={-1} className="mt-4 mb-2 text-base font-semibold outline-none">{group} {qs.length}</h2>
                    {qs.map((q) => <Card key={q.id} q={q} news={news} api={api} />)}
                  </section>
                ))}
              </>
            ) : data.career && <p className="my-3 flex items-center gap-2 text-sm font-semibold text-hi"><Check aria-hidden className="size-4" />Nothing left to settle</p>}
            {data.career && (cards.length ? (
              <div className="border-t">
                <Fold id="career-so-far" title="My career so far" extra={`${data.career.jobs.length} ${data.career.jobs.length === 1 ? 'job' : 'jobs'}`} def={false} folds={folds}>
                  <CareerRecord career={data.career} folds={folds} api={api} picks={null} />
                </Fold>
              </div>
            ) : (
              <CareerRecord career={data.career} folds={folds} api={api} picks={
                <Picks folds={folds} questions={data.questions.filter((q) => !q.open)} onChange={(id) => { setVisit(new Set([id])); setJump(id); }} />
              } />
            ))}
          </>
        )}
      </>
    );
  }

  seenOnLeave.current = shown.current && news !== null && !left;

  return (
    <div ref={keep.ref} onClickCapture={hold} onKeyDownCapture={(e) => { if (e.repeat && e.key === 'Enter' && (e.target as Element).closest('button')) e.preventDefault(); }}>
      <p className="text-sm text-muted-foreground">What every resume you make is built from.</p>
      <p role="status" className="sr-only">{said}</p>
      {body}
      <input ref={file} type="file" className="sr-only" tabIndex={-1} aria-label="Resume file" accept=".pdf,.docx" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ''; }} />
    </div>
  );
}
