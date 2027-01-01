import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Undo2, XIcon } from 'lucide-react';
import { plural, skillKey, type EffectiveSkill, type FoundSkill, type ReportAnswer, type SkillsData } from '@jh/shared';
import { api } from '@/api/client';
import { skillsQuery, useFoundSkills, useReportAnswer, useReportSkills } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { asEdit, stillOurs } from '@/features/detail/skill-edits';
import { CHANGED, notSaved, saidWithUndo } from '@/features/detail/skills/actions';
import { FILL, Have, NAME, Off, SHELL, SIGN, stay } from '@/features/detail/skills/Badge';
import { StateIcon } from '@/features/detail/skills/parts';
import { useBox } from '@/features/detail/skills/SkillBox';
import { shortDate } from '@/lib/format';
import { toast, unsay } from '@/lib/messages';
import { afterGone, focusLost, watchMoved } from '@/lib/return-focus';
import { refused, tooSoon } from '@/lib/too-soon';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';
import { BOX, CONTROL } from './SettingRow';
import { Fold, KINDS, type Folds } from './skill-parts';

type To = ReportAnswer['answer'];
type Answer = (s: FoundSkill, to: To, e: { detail: number; currentTarget?: Element }) => void;

const badgeOf = (name: string) => [...document.querySelectorAll<HTMLElement>('[data-found]')].find((x) => skillKey(x.dataset.found!) === skillKey(name)) ?? null;

/** What + and × on a found skill do, and their Undo. */
function useAnswer(): Answer {
  const qc = useQueryClient();
  const turn = useReportAnswer();
  const out = useRef(new Set<string>());
  const last = useRef({ name: '', at: 0 });
  const answer: Answer = (s, to, e) => {
    const { name } = s;
    // The buttons move as a badge changes, so a double press lands on another one: briefly on any badge, longer on the same.
    if (out.current.has(name)) return;
    if (tooSoon(e, last.current.at, last.current.name === name ? 800 : 350)) {
      if (e.currentTarget) refused(e.currentTarget);
      return;
    }
    last.current = { name, at: Date.now() };
    out.current.add(name);
    const id = `found-${name}`;
    const key = skillKey(name);
    const badge = badgeOf(name);
    const moved = watchMoved();
    const mine = (skills: SkillsData['skills']) => skills.find((x) => skillKey(x.name) === key);
    const list = () => qc.fetchQuery({ ...skillsQuery, staleTime: 0 });
    const put = (body: ReportAnswer) => api('PUT', 'report-skills/answer', body);
    let before: SkillsData | null = null;
    let saved: SkillsData | null = null;
    const takeBack = () => turn.mutateAsync(async () => {
      // The edit changed since in My skills (or in another window): nothing is taken back.
      if (!stillOurs({ edits: { [name]: null } }, saved!.skills, (await list()).skills)) return CHANGED;
      // An unanswered one that was in My skills was Off there: a `yes` with that edit puts it back, and reads as unanswered.
      const edit = s.answer === 'no' ? null : asEdit(mine(before!.skills));
      await put({ name, answer: edit ? 'yes' : s.answer, ...(edit && { edit }) });
    });
    void turn.mutateAsync(async () => {
      before = await list();
      await put({ name, answer: to });
      // The save stands: a list that will not load costs only the Undo.
      saved = await list().catch(() => null);
    }).then(
      () => {
        // A badge can go with its answer: focus is not left on nothing.
        if (badge) afterGone(() => !badge.isConnected, () => document.querySelector<HTMLElement>('[data-focus-home]')?.focus(), moved);
        if (to === null) return unsay(id); // its own Undo is the answer before, which the press just took back
        // One the resume names too is turned off, not removed.
        const kept = mine(before!.skills)?.added === false;
        const said = to === 'yes' ? `${name} added to My skills.` : s.answer !== 'yes' ? `${name} is marked not yours.`
          : kept ? `${name} is off for all jobs.` : `${name} removed from My skills.`;
        if (saved) saidWithUndo(said, id, takeBack, () => badgeOf(name));
        else toast(said, { id });
      },
      (err: Error) => notSaved(id, err, () => answer(s, to, { detail: 0 })),
    ).finally(() => out.current.delete(name));
  };
  return answer;
}

const inJobs = (n: number) => plural(n, 'job');

/** Why a skill was found. It holds no action: the badge behind it has them. */
function Why({ s, close }: { s: FoundSkill; close: () => void }) {
  const { reports, jobs } = s;
  const more = reports.n - reports.newest.length;
  return (
    <>
      <div className="relative">
        <h4 tabIndex={-1} className="pr-8 font-semibold wrap-anywhere outline-none compact:pr-11">{s.name}</h4>
        <Button variant="ghost" className="absolute -top-1 -right-1 size-8 compact:size-11" aria-label="Close" title="Close" onClick={close}><XIcon /></Button>
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">Used in {plural(reports.n, 'file')}</p>
      <ul className="divide-y text-xs">
        {reports.newest.map((r, n) => (
          <li key={n} className="py-1.5 wrap-anywhere">{r.title}<span className="block text-muted-foreground">{r.folder}, {shortDate(`${r.day}T00:00:00`)}</span></li>
        ))}
      </ul>
      {more > 0 && <p className="text-xs text-muted-foreground">and {more} more</p>}
      <p className="mt-2 text-xs text-muted-foreground">{jobs.n ? `${s.answer === 'yes' ? 'Was missing' : 'Missing'} in ${inJobs(jobs.n)}` : 'No job misses it now'}</p>
      {jobs.names.length > 0 && <p className="text-xs wrap-anywhere">{jobs.names.slice(0, 5).join(', ')}{jobs.names.length > 5 ? ', and others' : ''}</p>}
    </>
  );
}

function FoundBadge({ s, answer }: { s: FoundSkill; answer: Answer }) {
  const box = useBox();
  const on = s.answer === 'yes';
  const no = s.answer === 'no';
  const press = (to: To) => (e: React.MouseEvent<HTMLButtonElement>) => {
    stay(e.currentTarget);
    answer(s, to, e);
  };
  return (
    <Popover open={box.mode !== null} onOpenChange={(open) => { if (!open) box.close(); }}>
      <PopoverAnchor asChild>
        <li data-found={s.name} tabIndex={-1} className={cn(SHELL, FILL[on ? 'match' : 'missing'], no && 'opacity-75')}>
          <button type="button" aria-haspopup="dialog" aria-expanded={box.mode !== null} className={NAME} onClick={(e) => box.open('why', e)}>
            {on && <StateIcon result="match" />}
            <span className={cn('min-w-0 wrap-anywhere', no && 'line-through')}>
              {s.name}{!on && s.jobs.n > 0 && <> <span className="text-muted-foreground">{inJobs(s.jobs.n)}</span></>}
            </span>
          </button>
          {!on && <Have label={`I have ${s.name}`} onClick={press('yes')} />}
          {no
            ? <button type="button" title="Undo" aria-label={`Undo not mine: ${s.name}`} className={cn(SIGN, 'text-lo')} onClick={press(null)}><Undo2 aria-hidden className="size-[14px] stroke-[2.5]" /></button>
            : <Off label={on ? `Remove ${s.name}` : `Not mine: ${s.name}`} title={on ? 'Remove' : 'Not mine'} onClick={press('no')} />}
        </li>
      </PopoverAnchor>
      {box.mode !== null && (
        <PopoverContent aria-label={s.name} align="start"
          // As SkillBox: a second press on the name is heard here as an outside one, and would shut the box it just opened.
          onInteractOutside={(e) => { if (box.opener.current?.contains(e.target as Node)) e.preventDefault(); }}
          onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).querySelector<HTMLElement>('h4')?.focus({ preventScroll: true }); }}
          onCloseAutoFocus={(e) => { e.preventDefault(); if (focusLost(box.opener.current)) box.opener.current?.focus({ preventScroll: true }); }}
        >
          <Why s={s} close={box.close} />
        </PopoverContent>
      )}
    </Popover>
  );
}

const Badges = ({ all, answer }: { all: FoundSkill[]; answer: Answer }) => (
  <ul className="flex flex-wrap gap-2 pt-1 pb-2 text-sm">{all.map((s) => <FoundBadge key={skillKey(s.name)} s={s} answer={answer} />)}</ul>
);

const How = () => (
  <p className="text-sm text-muted-foreground">
    <b aria-hidden className="text-hi">+</b> I have it, <b aria-hidden className="text-lo">×</b> not mine. Only added ones count.<br />
    &quot;5 jobs&quot; ask for it and count it as missing.
  </p>
);

/** On My skills: the first ones not answered. Once listed on this visit they stay in place until the page is left,
 * but for one new choice when a reading ends: the skills most jobs miss are known only then. A new read date is an end
 * too: a quick read, or one from another window, is never seen running. */
export function FoundSection({ folds, onAll }: { folds: Folds; onAll: () => void }) {
  const { data: status } = useReportSkills();
  const { data: found, dataUpdatedAt } = useFoundSkills();
  const [since] = useState(Date.now);
  const save = useAnswer();
  const compact = useCompact();
  const kept = useRef<string[]>([]);
  /** Answered here on this visit. */
  const pressed = useRef(new Set<string>());
  /** When the reading seen on this visit ended; Infinity while it goes on, 0 with no new choice to make. */
  const ended = useRef(0);
  const readAt = useRef<string | null>(undefined);
  const answer: Answer = (s, to, e) => {
    ended.current = 0; // no badge moves after a press: a list may still be on its way
    pressed.current.add(skillKey(s.name));
    save(s, to, e);
  };
  if (!status || !found?.length) return null;
  const size = compact ? 12 : 30;
  const open = found.filter((s) => !s.answer);
  if (status.state === 'running') ended.current = Infinity;
  else if (ended.current === Infinity || (readAt.current !== undefined && readAt.current !== status.readAt)) ended.current = Date.now();
  readAt.current = status.readAt;
  // The first list that came in after the end.
  if (ended.current && dataUpdatedAt >= ended.current) {
    // One in use keeps its badge too: it has the focus, or its box is open.
    kept.current = kept.current.filter((key) => {
      const badge = badgeOf(key);
      return pressed.current.has(key) || !!badge?.contains(document.activeElement) || !!badge?.querySelector('[aria-expanded="true"]');
    });
    ended.current = 0;
  }
  // The list cached by the last visit is only shown: places are kept from one that came in during this visit.
  const places = dataUpdatedAt >= since ? kept.current : [...kept.current];
  // One found while the reading goes on joins at the end, while there is room.
  for (const s of open) if (places.length < size && !places.includes(skillKey(s.name))) places.push(skillKey(s.name));
  const top = places.slice(0, size).flatMap((key) => found.find((s) => skillKey(s.name) === key) ?? []);
  return (
    <Fold id="found" title="Found in your context folders" extra={open.length ? `${open.length} new` : 'all answered'} folds={folds}>
      {top.length ? <><How /><Badges all={top} answer={answer} /></> : <p className="text-sm text-muted-foreground">You answered every skill found.</p>}
      <button type="button" data-all-found className="flex min-h-11 w-full items-center gap-2 rounded-lg text-left text-sm font-semibold hover:bg-muted" onClick={onAll}>
        <span className="flex-1">See all {found.length} found {found.length === 1 ? 'skill' : 'skills'}</span><ChevronRight aria-hidden className="size-4 shrink-0" />
      </button>
    </Fold>
  );
}

/** Every found skill, by kind, the answered ones last. `mine`: My skills, for a search that finds nothing here. */
export function FoundPage({ mine, folds, q, onQuery }: { mine: EffectiveSkill[]; folds: Folds; q: string; onQuery: (q: string) => void }) {
  const { data: found = [] } = useFoundSkills();
  const answer = useAnswer();
  // Each keeps its place as first shown, the answered last then: nothing moves under a press. One found since goes to the end.
  const was = useRef(new Map<string, number>());
  const unseen = found.filter((s) => !was.current.has(skillKey(s.name)));
  for (const s of unseen.sort((a, b) => Number(!!a.answer) - Number(!!b.answer))) was.current.set(skillKey(s.name), was.current.size);
  const find = q.trim().toLowerCase();
  const hit = found.filter((s) => s.name.toLowerCase().includes(find));
  const have = mine.find((s) => skillKey(s.name) === skillKey(q.trim()));
  const count = (to: To) => found.filter((s) => s.answer === to).length;
  return (
    <>
      <p className="text-sm text-muted-foreground">{count(null)} new, {count('yes')} added, {count('no')} not yours. Skills you already have are not listed.</p>
      <div className="flex py-3">
        <Input type="search" className={cn(CONTROL, BOX, 'bg-card')} aria-label="Find a found skill" placeholder="Find a skill" value={q} onChange={(e) => onQuery(e.target.value)} />
      </div>
      <How />
      {hit.length ? KINDS.map(([kind, title]) => {
        const of = hit.filter((s) => s.kind === kind).sort((a, b) => was.current.get(skillKey(a.name))! - was.current.get(skillKey(b.name))!);
        return of.length > 0 && (
          <Fold key={kind} id={find ? `q-found-${kind}` : `found-${kind}`} title={title} extra={of.length} folds={folds}><Badges all={of} answer={answer} /></Fold>
        );
      }) : find && (
        <p className="py-6 text-center text-sm wrap-anywhere">{have ? `${have.name} is already in My skills.` : `No found skill called "${q.trim()}".`}</p>
      )}
    </>
  );
}
