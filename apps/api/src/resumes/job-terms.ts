import { indexSkills, normNfc, skillKey, skillScore, standsIn, WORDING_MAX_TERM, type EffectiveSkill, type StoredMatch } from '@jh/shared';
import { tokens } from '../career/text';
import { keyOf, sameName, says } from './wording-find';

/** Backlog 248, Terms (design 4.2): what the post asks that the resume does not say, one per item. */
export type JobTerm = {
  /** What may be printed: an option's skill. An item name with `choices` is only the label of a question. */
  term: string;
  key: string;
  /** What the checks allow in a line: options judged yes, and no other. */
  spellings: string[];
  choices?: string[];
  /** Other names the AI may say it by: the other yes options, and the item's name when no option of it is a no or close. Code prints none of them. */
  or: string[];
  need: 'required' | 'nice';
  /** The resume's words for it. */
  hints: string[];
};
const TOP = { worded: 15, missing: 8 };

/** A name or a text from the post or the AI, on one line, with nothing in it that nobody sees. */
export const oneLine = (s: string) => s.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '').replace(/ +/g, ' ').trim();

/** Words that claim nothing by themselves. */
const SMALL = new Set(('a an and any are as at be been being both but by for from had has have in including into is it its more multiple of on or other our over per same so such than that the their them then these they '
  + 'this those through to too under up use used uses using via was well were when where which while who whose with within across all also each every provide provides provided providing spanning').split(' '));
export const small = (word: string) => SMALL.has(word.toLowerCase());
/** Two names of one thing that share no spelling rule. */
const ALIASES = new Map([['postgres', 'postgresql'], ['k8s', 'kubernetes']]);
export const one = (key: string) => ALIASES.get(key) ?? key;
const ENDING = /^(?:|e|s|es|d|ed|ing|ings|er|ers|or|ors|y|ies|ied|ity|ion|ions|tion|ation|ations|ive|ative|al|ic|ly|able|ment|ments|ship|ance|ence)$/;
/** Two words an ending list would join, each pair in sort order. */
const APART = new Set(['general generative', 'executed executive', 'intern internal', 'react reacted', 'universal university', 'express expressed', 'generated generative', 'internal interns']);
/** Forms an ending list does not join, or joins to another word ("built" and "builder"). */
const FAMILIES = [/^buil(?:t|ds?|ding)$/, /^(?:writ(?:es?|ing|ten|ers?)|wrote)$/, /^debug(?:s|ged|ging|gers?)?$/, /^reduc(?:e[sd]?|ing|tions?)$/, /^analy(?:[sz](?:e[sd]?|ing|ers?)|sis|ses)$/];
/** Two forms of one word: "mentoring" and "mentorship", "secure" and "security". */
export function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const family = FAMILIES.find((f) => f.test(a) || f.test(b));
  if (family) return family.test(a) && family.test(b);
  if (APART.has([a, b].sort().join(' '))) return false;
  let n = 0;
  while (n < a.length && a[n] === b[n]) n++;
  for (; n >= 3; n--) if (ENDING.test(a.slice(n)) && ENDING.test(b.slice(n))) return true;
  return false;
}

/** `line` says `name`; a name of several words only with them side by side in one part of it, in any form, a hyphen read as a space. */
export function together(line: string, name: string): boolean {
  const words = tokens(name);
  if (words.length < 2) return says(line.replace(/-/g, ' '), name);
  // A dot inside a word ("Node.js") ends no part.
  return line.split(/[,;()|\n]|[.:](?=\s|$)/).map(tokens).some((had) => had.some((_, i) => words.every((w, j) => i + j < had.length && sameWord(had[i + j], w))));
}

/** `line` (as `normNfc` gives it) says `hint`, or nearly all the words of a quote: a quote is as the resume stood when it was judged, and a
 * line corrected since still says it, unless a word it lost is one of the term's (`names`). */
export const echoes = (line: string, hint: string, names: string[]) => {
  if (hint === '') return false;
  if (standsIn(line, hint)) return true;
  const [said, words] = [new Set(tokens(line)), [...new Set(tokens(hint))]];
  const lost = words.filter((w) => !said.has(w));
  const own = names.flatMap(tokens).filter((w) => !small(w));
  return words.length >= 6 && lost.length <= words.length * 0.2 && !lost.some((w) => own.some((o) => sameWord(o, w)));
};

export function jobTerms({ text, match, technologies, skills, dismissed }: {
  /** The general resume's words. */
  text: string;
  match: StoredMatch | null;
  /** The post's. */
  technologies: string[];
  /** My skills as they count now. */
  skills: EffectiveSkill[];
  dismissed: string[];
}): { worded: JobTerm[]; held: JobTerm[]; missing: JobTerm[] } {
  const worded: JobTerm[] = [];
  const held: JobTerm[] = [];
  const missing: JobTerm[] = [];
  if (!match) return { worded, held, missing };
  const index = indexSkills(skills);
  // Judged today: My skills may have changed since the stored match.
  const judged = skillScore(match, index).items;
  const resume = normNfc(text);
  const lines = text.split('\n').map(normNfc);
  const echoed = (part: string, names: string[]) => lines.some((l) => echoes(l, normNfc(part), names));
  const stands = (part: string) => part !== '' && standsIn(resume, normNfc(part));
  const counted = (name: string) => !!index.get(skillKey(name))?.some((s) => s.state !== 'no');
  const off = new Set(dismissed.map(keyOf));
  const post = new Set(technologies.map(keyOf));
  // What a longer name may hide: "Kubernetes administration", "Git/GitFlow".
  const strange = technologies.map(oneLine).filter((t) => keyOf(t) && !counted(t) && !stands(t) && !stands(keyOf(t)));
  /** "AWS Lambda" is two entries of My skills. */
  const mineAll = (name: string) => counted(name) || name.split(/\s+/).every(counted);
  const seen = new Set<string>();
  // The sort is stable: required first, then the post's order.
  const rows = match.items.map((item, i) => ({ item, results: judged[i].options })).sort((a, b) => Number(a.item.need === 'nice') - Number(b.item.need === 'nice'));
  for (const { item, results } of rows) {
    const name = oneLine(item.name);
    const options = item.options
      .map((o, n) => ({ skill: oneLine(o.skill), listSkill: oneLine(o.listSkill ?? ''), evidence: o.evidence, yes: results[n].match === 'yes', by: results[n].by }))
      .filter((o) => keyOf(o.skill) && o.skill.length <= WORDING_MAX_TERM);
    const kept = options.filter((o) => !off.has(keyOf(o.skill)));
    if (!kept.length || off.has(keyOf(name))) continue;
    if (stands(name) || stands(keyOf(name)) || options.some((o) => o.yes && (stands(o.skill) || stands(keyOf(o.skill))))) continue;
    const yes = kept.filter((o) => o.yes);
    const said = yes.find((o) => stands(o.evidence) || stands(o.listSkill) || echoed(o.evidence, [o.skill, name]));
    const mine = said ? undefined : yes.find((o) => counted(o.skill));
    const pick = said ?? mine;
    const choices = !pick && kept.length > 1 ? kept.map((o) => o.skill) : undefined;
    const term = pick?.skill ?? (choices ? name : kept[0].skill);
    const key = keyOf(term);
    if (!key || term.length > WORDING_MAX_TERM || seen.has(key)) continue;
    seen.add(key);
    // A name that is, or holds, a technology of the post that is not yours, nor your entry under another spelling, is asked about.
    const spellings = yes
      .filter(({ skill, by }) => mineAll(skill) || (by !== null && sameName(one(keyOf(skill)), one(keyOf(by)))) || (!post.has(keyOf(skill)) && !strange.some((t) => says(skill, t))))
      .map((o) => o.skill);
    const or = [...new Set([...yes.map((o) => o.skill), ...(yes.length === item.options.length ? [name] : [])])].filter((n) => keyOf(n) !== key && n.length <= WORDING_MAX_TERM);
    const hints = [...new Set(yes.flatMap((o) => [normNfc(o.evidence), normNfc(o.listSkill)]).filter(Boolean))];
    (said ? worded : mine ? held : missing).push({ term, key, spellings, ...(choices && { choices }), or, need: item.need, hints });
  }
  return { worded: worded.slice(0, TOP.worded), held, missing: missing.slice(0, TOP.missing) };
}
