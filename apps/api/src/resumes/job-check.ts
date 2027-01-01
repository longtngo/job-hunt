import { escapeRegExp, lineOf, normNfc, standsIn, WORDING_MAX_TEXT, type Career, type FigureAsk, type WordingChange } from '@jh/shared';
import { inLines } from '../career/merge';
import { askOf, checkChange, holdsFigure, newWords, type CheckContext } from './wording-check';
import { one, sameWord, small, together } from './job-terms';
import { tokens } from '../career/text';
import { says } from './wording-find';
import { figuresOf, follows, key, low, newLimits, sameFigures, unkept, type Figure } from './figures';
import { type PrintedLine } from './wording-lines';

/** Backlog 248, Check (design 4.4, 6.3): what a job's lines add to 247's rules. A figure here is also a number said in words. */

type Result = { drop: string } | { ask: string[] | null };

/** `list` without one of each of `other`. */
const minus = (list: string[], other: string[]) => {
  const left = [...other];
  return list.filter((x) => {
    const i = left.indexOf(x);
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
};

/** A claim about the person, which no list of names sees. "head" and "direct" alone are nouns and adjectives too, and "found" is
 * another word. */
const STANDING = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:${[
    'certif(?:y|ies|ied|ying|ications?|icates?)', 'licen[cs](?:es?|ed|ing)', 'degrees?', "bachelor(?:['’]?s)?", "master(?:['’]s|s)", 'doctorates?', String.raw`ph\.?d`,
    'clearances?', 'citizen(?:s|ship)?', 'authori(?:[sz]e[sd]?|[sz]ations?)', 'led|lead(?:s|ing|ers?)?', 'manag(?:e[sd]?|ing|ers?)', 'own(?:s|ed|ing|ers?)?',
    String.raw`head(?:s|ed|ing|\s+of)`, 'direct(?:s|ed|ing|ors?)', 'found(?:ed|ing|ers?)', 'supervis(?:e[sd]?|ing|ors?)', 'overs(?:ee[sn]?|eeing|aw)', 'mentor(?:s|ed|ing)?',
  ].join('|')})(?![\p{L}\p{N}])`,
  'giu',
);
/** "LED" is a lamp. */
const standing = (s: string) => (s.normalize('NFC').match(STANDING) ?? []).filter((w) => w !== 'LED');
/** The words of standing in `text` that no source has: the word itself, as "the manager" does not say "managed". */
const unheld = (text: string, sources: string[]) => {
  const same = (w: string) => low(w).replace('’', "'").replace(/\s+/g, ' ');
  const held = new Set(sources.flatMap(standing).map(same));
  return standing(text).filter((w) => !held.has(same(w)));
};

/** Words that make a claim smaller: as the old line says one (not as a compound's end, "AI-assisted"), then every form that still says it. */
const SMALLER = ([
  ['help(?:s|ed|ing)', 'help\\p{L}*'], ['assist(?:s|ed|ing)?', 'assist\\p{L}*'], ['support(?:ed|ing)', 'support\\p{L}*'], ['contribut\\p{L}+', 'contribut\\p{L}+'],
  ['prototyp\\p{L}+', 'prototyp\\p{L}+'], ['pilot(?:ed|ing|s)?', 'pilot\\p{L}*'], ['plann(?:ed|ing)', 'plan(?:s|ned|ning)?'], ['propos(?:ed|als?)', 'propos\\p{L}+'],
  ['tried|attempt\\p{L}*', 'tried|attempt\\p{L}*'], ['partly|partially|part of', 'partly|partially|part of'], ['basics?', 'basics?'], ['some', 'some'],
  ['familiar\\p{L}*', 'familiar\\p{L}*'], ['exposure', 'exposure'], ['not|never', 'not|never'], ['junior', 'junior'], ['trainee', 'trainee'],
  ['co-\\p{L}+', 'co-\\p{L}+'], ['participat\\p{L}+', 'participat\\p{L}+'], ['shadow(?:ed|ing)', 'shadow\\p{L}*'], ['proof[- ]of[- ]concept', 'proof[- ]of[- ]concept'],
] as const).map((pair) => pair.map((w, i) => new RegExp(`(?<![\\p{L}\\p{N}${i ? '' : '-'}])(?:${w})(?![\\p{L}\\p{N}])`, 'iu')));
const shrunk = (old: string, text: string) => SMALLER.some(([was, still]) => was.test(old) && !still.test(text));
/** Words that make a claim wider, each where the old words do not have that one. */
const WIDER = /(?<![\p{L}\p{N}])(?:all|every|entire|whole|multiple)(?![\p{L}\p{N}])/giu;
const widened = (old: string, text: string) => {
  const had = new Set(old.match(WIDER)?.map(low));
  return (text.match(WIDER) ?? []).filter((w) => !had.has(low(w)));
};

export function checkReword(ctx: CheckContext, c: { lineId: string; old: string; text: string; spellings: string[] }): Result {
  const out = checkChange(ctx, { ...c, job: null, typed: false, needTerm: false, others: new Set() });
  if ('drop' in out) return out;
  if (!sameFigures(c.old, c.text)) return { drop: 'numbers changed' };
  if (shrunk(c.old, c.text)) return { drop: 'a limiting word gone' };
  return askOf([...(out.ask ?? []), ...widened(c.old, c.text), ...swapped(figuresOf(c.old), figuresOf(c.text)), ...newLimits(c.old, c.text), ...newResults(c.old, c.text), ...unheld(c.text, [c.old])]);
}

/** A result said without a number, and what it is of: "halved the build time" is not "halved the release time". */
const RESULT = /(?<!\p{L})(?:halv|doubl|tripl|quadrupl)(?:e[sd]?|ing)\s+(?:(?!(?:and|by|through|with|using|via|while|when|after|in|on|at)(?!\p{L}))[^\s,;.:]+(?:\s+|(?=[,;.:])|$))+/giu;
const claimed = (s: string) => tokens(s).filter((w) => !small(w));
function newResults(old: string, text: string): string[] {
  const was = (old.match(RESULT) ?? []).map(claimed);
  return (text.match(RESULT) ?? []).map((r) => r.trim()).filter((r) => {
    const now = claimed(r);
    return !was.some((w) => w.length === now.length && now.every((x) => w.some((y) => sameWord(x, y))));
  });
}

/** The words of an AI line that claim something the old words do not, each run of them as one phrase. `names`: other names the post has for
 * what was offered, asked as they stand; `granted` is said without a question. */
export function newClaims(old: string, text: string, granted: string[], names: string[]): string[] {
  const had = claimed(old);
  const fresh = (w: string) => !small(w) && /\p{L}/u.test(w) && !had.some((h) => sameWord(one(h), one(w)));
  const ask: string[] = [];
  const phrase = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${name.split(/[\s-]+/).map(escapeRegExp).join('[\\s-]+')}(?![\\p{L}\\p{N}])`, 'giu');
  let rest = text.normalize('NFC');
  const sure = new Set(granted.map(low));
  /** A name of several words the old words have, though not as one. */
  const apart = (n: string) => tokens(n).length > 1 && !together(old, n);
  // One thing written two ways, which word by word reads as a new word.
  for (const way of ['back[\\s-]*ends?', 'front[\\s-]*ends?', 'node(?:\\.?js)?']) {
    const written = new RegExp(`(?<![\\p{L}\\p{N}])${way}(?![\\p{L}\\p{N}])`, 'giu');
    if (old.match(written)) rest = rest.replace(written, ' | ');
  }
  // The longest first: "web application security" is not "application security".
  for (const n of [...new Set([...granted, ...names])].sort((a, b) => b.length - a.length)) {
    if (sure.has(low(n))) rest = rest.replace(phrase(n), ' | ');
    else if (tokens(n).some(fresh) || apart(n)) rest = rest.replace(phrase(n), (said) => (ask.push(said), ' | '));
  }
  let run: string[] = [];
  const end = () => {
    if (run.length) ask.push(run.join(' '));
    run = [];
  };
  for (const [w] of rest.replace(/['’]s(?!\p{L})/gu, '').matchAll(/[\p{L}\p{N}+#]+|[^\p{L}\p{N}+#\s]+/gu)) {
    if (/[\p{L}\p{N}]/u.test(w) && fresh(w.toLowerCase())) run.push(w);
    else if (w !== '-') end();
  }
  end();
  return ask;
}

/** Figures of `made` that stand in another order than in the facts, unless both kept their next word. */
function swapped(told: Figure[], made: Figure[]): string[] {
  const left = told.map((f, i) => ({ ...f, i }));
  const placed = made.flatMap((t) => {
    const same = left.filter((f) => key(f) === key(t));
    const hit = same.find((f) => f.after === t.after) ?? same[0];
    if (!hit) return [];
    left.splice(left.indexOf(hit), 1);
    return [{ token: t.token, i: hit.i, anchored: t.after !== '' && hit.after === t.after }];
  });
  return placed.flatMap((a, j) => placed.slice(j + 1).flatMap((b) => (a.i > b.i && !(a.anchored && b.anchored) ? [a.token, b.token] : [])));
}

/** A line the AI adds under `under`, a printed job or "summary", out of `facts`. */
export function checkAdded(ctx: CheckContext, { under, facts, text }: { under: string; facts: PrintedLine[]; text: string }): Result {
  const job = under === 'summary' ? null : under;
  if (job !== null && !ctx.jobLines.has(job)) return { drop: 'not a printed job' };
  if (!facts.length) return { drop: 'no fact' };
  if (job !== null && facts.some((f) => f.job !== job)) return { drop: 'a fact of another job' };
  const said = facts.map((f) => f.text);
  const told = said.flatMap(figuresOf);
  const figures = figuresOf(text);
  const is = (t: Figure) => (f: Figure) => key(f) === key(t) && f.part === t.part;
  if (figures.some((t) => !told.some((f) => key(f) === key(t)))) return { drop: 'a figure no fact has' };
  if (said.some((s) => shrunk(s, text))) return { drop: 'a limiting word gone' };
  const whole = normNfc(text);
  if (ctx.heads.some((h) => standsIn(whole, normNfc(h)) && !said.some((s) => standsIn(normNfc(s), normNfc(h))))) return { drop: 'adds a date, title or employer' };
  if ([...ctx.lines.values()].some((l) => normNfc(l.text) === whole)) return { drop: 'already a line' };
  return askOf([
    // Only part of a fact's figure, or said of another word.
    ...figures.filter((t) => !told.some(is(t)) || !holdsFigure(told, t)).map((t) => t.token),
    ...swapped(told, figures),
    ...newLimits(said.join(' | '), text),
    ...widened(said.join(' | '), text),
    // Names come from the facts and My skills alone. The bar keeps one from being read across two facts.
    ...newWords({ ...ctx, jobLines: new Map(), shared: [] }, { lineId: null, job, old: said.join(' | '), text, spellings: [] }),
    ...unheld(text, said),
  ]);
}

/** The number alone: "$45K+" and "45%" are both 45. */
const numberOf = (token: string) => (/\d/.test(token) ? token.replace(/[^\d.→]/g, '') : low(token));
const exact = (token: string) => low(token).replace(/,/g, '');
/** `text` with `next` in `old`'s place; a number word keeps the case of the one it replaces. A sign is not swapped: both stand free. */
function swap(text: string, old: Figure, next: Figure): string {
  const first = text[old.at] === text[old.at].toLowerCase() ? next.token[0].toLowerCase() : next.token[0].toUpperCase();
  return text.slice(0, old.at) + (/\d/.test(next.token) ? next.token : first + next.token.slice(1)) + text.slice(old.end);
}
/** `old` may be swapped for `next`: both stand free, both digits or both words, behind the same limiting word. */
const swappable = (old: Figure, next: Figure) =>
  old.plain && next.plain && /\d/.test(old.token) === /\d/.test(next.token) && old.limit === next.limit && old.unit === next.unit;

/** The word before a rate, and the first after it in its clause that says something: "$45K+/month in savings". */
function around(text: string, f: Figure): { lead: string; next: string } {
  const lead = low(/(\p{L}+)[^\p{L}\p{N}]*$/u.exec(text.slice(0, f.at))?.[1] ?? '');
  const next = tokens(text.slice(f.end).split(/[,;.]/)[0]).find((w) => /^\p{L}/u.test(w) && w !== f.unit && !small(w)) ?? '';
  return { lead: small(lead) ? '' : lead, next };
}

/** Typed words with a figure their facts lack: what a Yes would do to the record. */
export function figureQuestion(record: Career, c: WordingChange, typedText: string): FigureAsk | null {
  const lines = [...inLines(record).values()];
  const sources = [c.lineId, ...(c.facts ?? []).map((f) => f.id)].flatMap((id) => lines.find((l) => l.id === id) ?? []);
  // An added line has no line of its own: what it said before is what the person changed.
  const own = c.lineId === null ? undefined : lines.find((l) => l.id === c.lineId);
  const base = figuresOf(own?.text ?? c.ai);
  const was = unkept(base, typedText);
  // What another of the change's facts holds is not new.
  const told = sources.filter((l) => l !== own).flatMap((l) => figuresOf(l.text));
  const fresh = was.fresh.filter((t) => !told.some((f) => key(f) === key(t) && follows(typedText, t, f)));
  // A figure another of its facts holds was replaced too where a new one says the same thing: a note's own, or one a Yes added.
  const seen = new Set(base.map(key));
  const held = new Set(figuresOf(typedText).map(key));
  const lost = told.filter((f) => !held.has(key(f)) && !seen.has(key(f)) && fresh.some((t) => t.after === f.after) && !!seen.add(key(f)));
  const gone = [...was.gone, ...lost];
  const tokens = (list: Figure[]) => list.map(key);
  // A word changed or figures changed places: 247's "is it right here?" covers that.
  if (!minus(tokens(fresh), tokens(gone)).length) return null;
  const fact = sources.find((l) => figuresOf(l.text).some((f) => tokens(gone).includes(key(f))));
  if (!fact || !minus(tokens(gone), tokens(fresh)).length) return { added: true };

  const inFact = figuresOf(fact.text);
  const [old] = gone;
  const [next] = fresh;
  const at = inFact.filter((f) => key(f) === key(old));
  // A new word after the new figure ("85 minutes", "2 hours"; "to 85", "to 2 hours") would leave a false line behind a swap.
  const worded = follows(typedText, next, old) && !(old.after === '' && next.after !== '');
  const fits = (s: string) => (s.length > WORDING_MAX_TEXT ? null : s);
  const swapped = gone.length === 1 && fresh.length === 1 && at.length === 1 && swappable(at[0], next) && worded ? fits(swap(fact.text, at[0], next)) : null;
  const plain = swapped !== null;
  const also = lines.flatMap((l) => {
    const hits = l === fact ? [] : figuresOf(l.text).filter((f) => gone.some((g) => numberOf(g.token) === numberOf(f.token)));
    if (!hits.length) return [];
    const [hit] = hits;
    // A rate is the other line's own and stays ("240 invoices a day"). Its "+", currency or "over" make another claim: no box then.
    const now = plain && hits.length === 1 && exact(hit.token) === exact(old.token) && swappable(hit, { ...next, unit: hit.unit }) ? fits(swap(l.text, hit, next)) : null;
    // "$45K+/month" alone may be earned on one line and saved on the other.
    const [here, there] = [around(l.text, hit), around(fact.text, at[0])];
    const alike = hit.after || !hit.unit ? hit.after !== '' && hit.after === at[0].after
      : here.next || there.next ? here.next === there.next : here.lead !== '' && here.lead === there.lead;
    return [{ lineId: l.id, text: l.text, now, same: now !== null && alike && hit.unit === at[0].unit }];
  });
  return { fact: fact.text, now: swapped ?? fact.text, edit: !plain, also };
}

/** The questions about one line of a job's draft as a save leaves it. The AI's words keep those they were made with (a term code put
 * on them is in them). Typed words are never dropped: 247's asks against the old line and its facts, a new limiting word, and a
 * standing word neither holds. */
export function askEdit(ctx: CheckContext, c: WordingChange, spellings: string[]): string[] | null {
  const text = lineOf(c);
  if (text === c.old) return null;
  if (c.text === c.ai) return c.aiAsk?.length ? c.aiAsk : null;
  const facts = (c.facts ?? []).flatMap((f) => ctx.record.get(f.id) ?? []);
  // An added line has no old words: its facts are what it said.
  const old = c.old || facts.join(' | ');
  const out = checkChange(ctx, { lineId: c.lineId, job: c.job, old, text, spellings, typed: true, ai: c.ai, others: new Set(), facts });
  // What the AI's words were asked about is still asked where it stands: the whole phrase, or the words of it that are left.
  const spaced = (s: string) => s.replace(/['’]s(?!\p{L})/gu, '').replace(/-/g, ' ');
  const [now, before] = [spaced(text), spaced(old)];
  const stands = (w: string) => says(now, spaced(w)) && !says(before, spaced(w));
  const kept = (c.aiAsk ?? []).flatMap((w) => (stands(w) ? [w] : w.split(/\s+/).filter((part) => !small(part) && stands(part))));
  return askOf([...kept, ...('ask' in out ? out.ask ?? [] : []), ...newLimits(old, text), ...unheld(text, [old, ...facts])]).ask;
}

/** The question about a figure the person typed, while one is asked: what "Yes" would do. A number only in a term is not asked. */
export function openFigure(record: Career, c: WordingChange): FigureAsk | null {
  const asked = c.status === 'new' && c.text !== c.ai && c.ask?.words.some((w) => figuresOf(w).length);
  return asked ? figureQuestion(record, c, c.text) : null;
}

/** `s`, words of a change on a record line that went from `was` to `now`, with the figure the line lost swapped in them too. Null
 * where that is not plain. */
export function carried(s: string, was: string, now: string): string | null {
  if (s === was) return now;
  const { gone, fresh } = unkept(figuresOf(was), now);
  const hits = figuresOf(s).filter((f) => gone.some((g) => numberOf(g.token) === numberOf(f.token)));
  if (!hits.length) return s;
  const plain = gone.length === 1 && fresh.length === 1 && hits.length === 1 && exact(hits[0].token) === exact(gone[0].token) && swappable(hits[0], fresh[0]);
  const out = plain ? swap(s, hits[0], fresh[0]) : null;
  return out && out.length <= WORDING_MAX_TEXT ? out : null;
}

/** The figures of `s` that a record line lost when it went from `was` to `now`. */
export function lostFigures(s: string, was: string, now: string): string[] {
  const { gone } = unkept(figuresOf(was), now);
  return figuresOf(s).filter((f) => gone.some((g) => numberOf(g.token) === numberOf(f.token))).map((f) => f.token);
}
