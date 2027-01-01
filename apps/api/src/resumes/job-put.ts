import { openAsk, skillKey, WORDING_REFUSED, type Career, type JobResumePut, type ReviewDraft, type WordingChange, type WordingDraft, type WordingMissing } from '@jh/shared';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import { applyEdit } from '../career/edit';
import { allLines, inLines } from '../career/merge';
import { readCareer, saveCareer } from '../career/state';
import type { DbHandle } from '../db/db';
import type { SkillsView } from '../skills/skills-view';
import { putList, readSettings } from '../skills/state';
import { itChanged, keptOff, mySkills, recordOf, setKeptOff } from './draft-run';
import { carried, figureQuestion, lostFigures, openFigure } from './job-check';
import type { JobTerm } from './job-terms';
import type { CheckContext } from './wording-check';
import { add, missingOf, takeOut } from './wording-draft';
import { keyOf, says } from './wording-find';

/** Backlog 248, the review's save (design 6.3): what +, x and "Yes, add it to my record" write outside the job's draft. The caller's
 * transaction holds every write here and the draft's. */

/** The box as shown. "Not used" is read from the shared list, never stored: a term is not used when its own name or all of its
 * options are on it. `asks` are the post's box terms with nothing left out, for those an earlier x kept out of the draft. */
export function boxOf(draft: WordingDraft, asks: JobTerm[], kept: string[]): WordingDraft {
  const off = new Set(kept.map(keyOf));
  const isOff = (key: string, choices?: string[]) => off.has(key) || !!choices?.every((c) => off.has(keyOf(c)));
  const held = new Set(draft.missing.flatMap((m) => [m.key, ...m.spellings.map(keyOf)]));
  const back = asks.filter((t) => isOff(t.key, t.choices) && ![t.term, ...(t.choices ?? [])].some((n) => held.has(keyOf(n))));
  return {
    ...draft,
    terms: [...draft.terms, ...back.map(({ term, key, spellings }) => ({ term, key, spellings, jobs: 1, group: 'missing' as const }))],
    missing: [
      ...draft.missing.map((m) => (m.answer === null && isOff(m.key, m.choices) ? { ...m, answer: { used: false as const } } : m)),
      ...back.map((t) => missingOf({ ...t, spellings: [t.term, ...(t.choices ?? [])], jobs: 1 }, null, { used: false })),
    ],
  };
}

/** The draft as the window reads it. */
export function shownOf(draft: WordingDraft, record: Career, asks: JobTerm[], kept: string[]): ReviewDraft {
  const box = boxOf(draft, asks, kept);
  return {
    ...box,
    changes: box.changes.map((c) => {
      const figure = openAsk(c) ? openFigure(record, c) : null;
      return figure ? { ...c, ask: { ...c.ask!, figure } } : c;
    }),
  };
}

export type Writes = {
  h: DbHandle;
  skills: SkillsView;
  /** The post's. */
  technologies: string[];
  now: number;
};

/** The one term pressed, on `next`: + and its Undo, x and its Undo. `shown` is the box the window was given, of the same draft. */
export function answerTerm(next: WordingDraft, { term, was, now }: NonNullable<JobResumePut['answer']>, shown: WordingDraft, ctx: CheckContext, newId: () => string, w: Writes): void {
  const seen = shown.missing.find((m) => m.term === term && isDeepStrictEqual(m.answer, was));
  if (!seen) throw new ConflictException(WORDING_REFUSED.otherWindow);
  if (isDeepStrictEqual(was, now)) return;
  let m = next.missing.find((x) => x.term === seen.term && x.key === seen.key);
  // One an earlier x kept out of this draft comes into it on its first press.
  if (!m) {
    m = { ...seen, answer: null };
    next.missing.push(m);
    next.terms.push(shown.terms.find((t) => t.key === seen.key)!);
  }
  const names = [m.key, ...m.spellings.map(keyOf)];
  if (was === null && now?.used) plus(next, m, now, ctx, newId, w);
  else if (was?.used && now === null) unplus(next, m, was.note, w);
  else if (was === null && now?.used === false) setKeptOff(w.h, [...new Set([...keptOff(w.h), ...names])], w.now);
  else if (was?.used === false && now === null) setKeptOff(w.h, keptOff(w.h).filter((t) => !names.includes(keyOf(t))), w.now);
  else throw new BadRequestException('Undo that answer first.');
}

function plus(next: WordingDraft, m: WordingMissing, { job, note, skill }: { job: string; note: string; skill?: string }, ctx: CheckContext, newId: () => string, w: Writes): void {
  // The item's name is the post's text: where there are options only the one picked is ever written.
  const name = m.choices ? m.choices.find((c) => c === skill) : skill === undefined || skill === m.term ? m.term : undefined;
  if (name === undefined) throw new BadRequestException(m.choices ? 'Pick which one you used.' : 'That is not the term asked about.');
  // Two cards of one name could not be told apart, and one's Undo would take the other's words.
  if (next.missing.some((x) => x !== m && keyOf(x.term) === keyOf(name))) throw new BadRequestException(`${name} is asked on its own card.`);
  // Used now: neither this name nor the item's own stays on the "not used" list.
  const used = [name, m.spellings[0]].map(keyOf);
  const off = keptOff(w.h);
  if (off.some((t) => used.includes(keyOf(t)))) setKeptOff(w.h, off.filter((t) => !used.includes(keyOf(t))), w.now);
  m.term = name;
  add(next, m, { job, note }, ctx, newId, `The post asks for ${name}.`);
  const wrote: NonNullable<WordingMissing['wrote']> = {};
  const key = skillKey(name);
  if (!mySkills(w.h, w.now).some((s) => s.state !== 'no' && skillKey(s.name) === key)) {
    if (name.length > 80) throw new BadRequestException(`${name} is too long for My skills.`);
    // A Map: a skill named "constructor" has no edit.
    const was = new Map(Object.entries(readSettings(w.h).edits ?? {})).get(key) ?? null;
    w.skills.put({ edits: [[name, { counts: 'always', kind: w.technologies.some((t) => keyOf(t) === keyOf(name)) ? 'tool' : 'practice' }]] });
    wrote.skill = { name, was, now: readSettings(w.h).edits![key] };
  }
  if (note) {
    const { career } = applyEdit(recordOf(readCareer(w.h)), { op: 'addLine', job, text: note }, w.now);
    const line = career.jobs.find((j) => j.id === job)!.lines.at(-1)!;
    line.off = true;
    saveCareer(w.h, career);
    wrote.fact = line.id;
    next.changes.at(-1)!.facts = [{ id: line.id, text: line.text }];
    ctx.record.set(line.id, line.text);
  }
  if (wrote.skill || wrote.fact) next.wrote = true;
  m.answer = { used: true, job, note };
  m.wrote = wrote;
}

/** Undo of +: each thing it wrote, only if it is still what was written. */
function unplus(next: WordingDraft, m: WordingMissing, note: string, w: Writes): void {
  takeOut(next, m);
  const { fact, skill } = m.wrote ?? {};
  // A request made since then may have put it on another line, as a skill of yours (backlog 250): asked there now, also when words were
  // typed over it, which "Use the new version" takes back.
  for (const c of next.changes) {
    const held = c.old || (c.facts ?? []).map((f) => f.text).join(' | ');
    if (!c.terms.includes(m.term) && says(c.ai, m.term) && !says(held, m.term)) c.aiAsk = [...new Set([...(c.aiAsk ?? c.ask?.words ?? []), m.term])];
  }
  const record = recordOf(readCareer(w.h));
  if (allLines(record).some(({ line }) => line.id === fact && line.status === 'in' && line.off && line.text === note && line.src === note))
    saveCareer(w.h, applyEdit(record, { op: 'remove', id: fact! }, w.now).career);
  // Changed since, so it stays.
  else if (fact) next.stays = true;
  const edits = skill && readSettings(w.h).edits;
  if (edits && isDeepStrictEqual(edits[skillKey(skill.name)], skill.now)) {
    const rest = { ...edits };
    if (skill.was) rest[skillKey(skill.name)] = skill.was;
    else delete rest[skillKey(skill.name)];
    // Written as it stood: `SkillsView.put` would merge our kind into it.
    putList(w.h, { editsJson: JSON.stringify(rest) });
  } else if (skill) next.stays = true;
  // An item with options asks under its own name again.
  if (m.choices) m.term = m.spellings[0];
  m.answer = null;
  delete m.wrote;
  if (!next.stays && !next.missing.some((x) => x.wrote?.skill || x.wrote?.fact)) delete next.wrote;
}

/** "Yes, add it to my record": the typed line's new figure goes to the record, and every change of this draft on the lines written
 * follows, so the question answers itself and the AI's words do not bring the old figure back. Returns the new record; `draft` is
 * changed in place. */
export function sayYes(draft: WordingDraft, record: Career, yes: NonNullable<JobResumePut['yes']>): Career {
  const c = draft.changes.find((x) => x.id === yes.id);
  const q = c && openAsk(c) ? openFigure(record, c) : null;
  if (!c || !q) throw itChanged();
  const next = structuredClone(record);
  draft.wrote = draft.stays = true;
  if ('added' in q) {
    if (yes.also.length) throw itChanged();
    // Kept beside the line it came from, and off the general resume.
    const box = allLines(next).find((l) => l.line.id === c.lineId)?.box ?? c.job;
    const lines = box === 'summary' || box === 'lists' ? next[box] : next.jobs.find((j) => j.id === box)?.lines;
    if (!lines) throw itChanged();
    const id = `c${next.next++}`;
    lines.push({ id, source: 'you', status: 'in', src: c.text, text: c.text, off: true });
    c.facts = [...(c.facts ?? []), { id, text: c.text }];
    return next;
  }
  const lines = inLines(next);
  const fact = [c.lineId, ...(c.facts ?? []).map((f) => f.id)].map((id) => lines.get(id ?? '')).find((l) => l?.text === q.fact);
  const corrected = q.edit ? yes.record : q.now;
  if (!fact) throw itChanged();
  if (!corrected) throw new BadRequestException('Correct the line in your record first.');
  const swaps = new Map([[fact.id, corrected]]);
  for (const id of yes.also) {
    const now = q.also.find((a) => a.lineId === id)?.now;
    if (!now) throw itChanged();
    swaps.set(id, now);
  }
  for (const [id, now] of swaps) {
    const line = lines.get(id)!;
    follow(draft, c, id, line.text, now);
    line.text = now;
  }
  if (figureQuestion(next, c, c.text)) throw new BadRequestException('The line in your record must hold the new figures.');
  return next;
}

/** `typed` keeps its own words: they are the ones confirmed. The person's words on another line are never replaced: where the
 * swap is not plain in them they stay, and are asked about. */
function follow(draft: WordingDraft, typed: WordingChange, id: string, was: string, now: string): void {
  const gone = new Set<WordingChange>();
  for (const c of draft.changes) {
    const fact = c.facts?.find((f) => f.id === id);
    if (c.lineId !== id && !fact) continue;
    if (fact) fact.text = now;
    if (c.lineId === id) c.old = now;
    const theirs = c === typed || c.text !== c.ai;
    const ai = c.ai ? carried(c.ai, was, now) : c.ai;
    // An added line of the AI that cannot take the figure goes; on the line itself its words are the line's new ones.
    if (ai === null && c.lineId === null && !theirs) gone.add(c);
    // Elsewhere AI words that keep the old figure never print unasked: the words confirmed take their place, or the question stays
    // with them.
    if (ai === null && c.lineId !== id) {
      if (c === typed) c.ai = c.text;
      else c.aiAsk = lostFigures(c.ai, was, now);
    }
    c.ai = ai ?? (c.lineId === id ? now : c.ai);
    if (!theirs) c.text = c.ai;
    else if (c !== typed && c.text) c.text = carried(c.text, was, now) ?? c.text;
    // The AI's words are theirs from here: no request changes them (backlog 250).
    if (theirs && c.text === c.ai) c.yours = true;
    if (c.before) c.before.text = carried(c.before.text, was, now) ?? c.before.text;
    // A question about the figure that left is gone with it.
    if (c.aiAsk) c.aiAsk = c.aiAsk.filter((w) => c.ai.includes(w));
  }
  draft.changes = draft.changes.filter((c) => !gone.has(c));
  draft.removed += gone.size;
}
