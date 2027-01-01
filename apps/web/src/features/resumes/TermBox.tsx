import { type MouseEvent } from 'react';
import { Check } from 'lucide-react';
import { plural, usedBadge, WORDING_MAX_TEXT, type WordingChange, type WordingMissing, type WordingView } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { justOpened } from '@/lib/too-soon';
import type { Pressed } from './review-source';
import { ACT } from './LineEditor';

/** True of both kinds in the box: a skill the resume lacks, and one it shows in other words only. */
export const BOX_TITLE = 'Asked for by many jobs, not named on your resume';

/** The words for ×. */
export const NOT_USED = { title: (term: string) => `I have not used ${term}`, badge: (term: string) => `${term}: not used`, legend: '× I have not used it' };

export type TermForm = { job: string; note: string; skill?: string };
// The two keys go under the name, together, only when its longest word leaves them no room; the name breaks between words, inside one only when the word is wider than the box.
const BADGE = 'inline-flex flex-wrap min-h-8 max-w-full items-stretch rounded-lg border outline-none focus-visible:ring-3 focus-visible:ring-ring/50 compact:min-h-11';
const KEY = 'h-auto min-h-[30px] min-w-8 rounded-none border-l border-l-border text-base font-bold compact:min-h-[44px] compact:min-w-[44px]';
const SELECT = 'h-9 w-full rounded-lg border border-input bg-card px-2 compact:h-11 compact:text-base';
const NAME = 'flex min-w-0 flex-[1_1_min-content] flex-wrap items-center gap-x-1 px-2.5 wrap-break-word';

/** The skills many jobs ask for that the resume does not name. `form`: the term whose + is open, with what was typed. */
export function TermBox({ words, missing, changes, jobs, form, onPlus, onClose, onType, onAnswer }: {
  /** The box's title, the words for × under it, and whether a badge says how many jobs ask. */
  words: { box: string; legend: string; counts: boolean };
  missing: WordingMissing[];
  changes: WordingChange[];
  jobs: WordingView['jobs'];
  form: (TermForm & { term: string; kept: boolean; out: boolean; error?: string }) | null;
  onPlus: (term: string, e: MouseEvent) => void;
  onClose: () => void;
  onType: (values: TermForm) => void;
  onAnswer: (term: string, answer: Pressed, e?: MouseEvent) => void;
}) {
  const asked = missing.find((m) => m.term === form?.term);
  // What was typed stays in sight, also when the term was answered or dropped elsewhere.
  const open = form && (form.kept || (asked && !asked.answer)) ? form : null;
  if (!missing.length && !open) return null;
  const alone = asked?.home === null;
  const values: TermForm = { job: open?.job ?? '', note: open?.note ?? '', ...(open?.skill !== undefined && { skill: open.skill }) };
  return (
    <section aria-label={words.box} className="mb-3 rounded-xl border px-3 py-2.5 wrap-anywhere @max-[18rem]:px-[6px]">
      <h3 className="mb-2 font-semibold">{words.box}</h3>
      <ul className="flex flex-wrap gap-2">
        {missing.map(({ term, jobs: count, answer }) => {
          const badge = !answer ? null : !answer.used ? NOT_USED.badge(term) : usedBadge({ changes }, term) === 'added' ? `${term} added` : `${term}: taken out`;
          return (
            <li key={term} data-title={`t:${term}`} tabIndex={-1} className={BADGE}>
              {badge ? (
                <>
                  <span className={`${NAME} text-muted-foreground`}>
                    {/* Its own row, so a long badge wraps beside the tick, not under it. */}
                    <span className="flex min-w-0 items-start gap-x-1">{badge.endsWith(' added') && <Check aria-hidden className="mt-[0.1875rem] size-3.5 flex-none text-hi" />}<span className="min-w-0">{badge}</span></span>
                  </span>
                  <Button variant="ghost" className="h-auto min-h-[30px] rounded-none border-l border-l-border text-xs compact:min-h-[44px] compact:min-w-[44px]" aria-label={`Undo ${term}`} onClick={(e) => onAnswer(term, null, e)}>Undo</Button>
                </>
              ) : (
                <>
                  <span className={NAME}>{term} {words.counts && <span className="text-muted-foreground">{plural(count, 'job')}</span>}</span>
                  <span className="flex flex-none">
                    <Button variant="ghost" className={`${KEY} text-hi`} aria-label={`I have used ${term}`} title={`I have used ${term}`} aria-expanded={form?.term === term} onClick={(e) => onPlus(term, e)}>+</Button>
                    <Button variant="ghost" className={`${KEY} text-lo`} aria-label={NOT_USED.title(term)} title={NOT_USED.title(term)} onClick={(e) => onAnswer(term, { used: false }, e)}>×</Button>
                  </span>
                </>
              )}
            </li>
          );
        })}
      </ul>
      {missing.some((m) => !m.answer) && <p className="mt-1.5 text-xs text-muted-foreground">+ I have used it &nbsp; {words.legend}</p>}
      {open && (
        <form key={open.term} aria-label={`Where you used ${open.term}`} className="mt-3 grid gap-2"
          onSubmit={(e) => { e.preventDefault(); onAnswer(open.term, { used: true, job: open.job, note: open.note, ...(asked?.choices && { skill: open.skill }) }); }}>
          {/* An item of several options asks which was used: only that one is ever written. */}
          {asked?.choices && (
            <label className="grid gap-1">Which one?
              <select required data-form-first disabled={open.out} value={open.skill ?? ''} onChange={(e) => onType({ ...values, skill: e.target.value })} className={SELECT}>
                <option value="">Choose one</option>
                {asked.choices.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
          )}
          <label className="grid gap-1">Where did you use it?
            <select required data-form-job data-form-first disabled={open.out} value={open.job} onChange={(e) => onType({ ...values, job: e.target.value })} className={SELECT}>
              <option value="">Choose a job</option>
              {jobs.map((j) => <option key={j.id} value={j.id}>{[j.employer, j.title].filter(Boolean).join(', ')}</option>)}
            </select>
          </label>
          <label className="grid gap-1">{alone ? 'What did you do with it?' : 'What did you do with it? (optional)'}
            <Input data-form-note readOnly={open.out} required={alone} maxLength={WORDING_MAX_TEXT} value={open.note} placeholder="Example: moved the site to it" onChange={(e) => onType({ ...values, note: e.target.value })} className="h-9 compact:h-11" />
          </label>
          {open.error && <p role="alert" className="text-destructive">{open.error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button ref={justOpened} type="submit" disabled={open.out} className={ACT}>Add to my record</Button>
            <Button type="button" variant="outline" disabled={open.out} className={ACT} onClick={onClose}>Cancel</Button>
          </div>
        </form>
      )}
    </section>
  );
}
