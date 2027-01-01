import { normNfc, skillKey, standsIn, WORDING_MAX_TERM, type StoredMatch, type WordingTerm } from '@jh/shared';

/** Backlog 247, Find (design 2.1): the words many jobs require that the resume does not have, counted in code. */
export type FoundTerm = WordingTerm & { jobIds: number[]; hints: string[] };

const MIN_JOBS = 3;
const TOP = { worded: 15, missing: 8 };
const VERSION = /\s*v?\d+(\.\d+)*$/;

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** A name that is all version ("v8") stays: an empty word would stand in everything. */
const unversioned = (key: string) => key.replace(VERSION, '') || key;
const versionOf = (key: string) => VERSION.exec(key)?.[0].replace(/^\s*v?/, '');
/** Whether the text says the term. */
export const says = (text: string, term: string) => standsIn(normNfc(text), normNfc(term));
/** One name, though one of them may say a version; two versions of it are two things ("ES5", "ES2020"). */
export const sameName = (a: string, b: string) => unversioned(a) === unversioned(b) && (!versionOf(a) || !versionOf(b) || versionOf(a) === versionOf(b));
/** `skillKey` of the NFC form: an accented name typed two ways is one name. */
export const keyOf = (name: string) => skillKey(name.normalize('NFC'));
const spellingOf = (a: string, b: string) => standsIn(a, b) || standsIn(b, a);

/** One name as jobs ask for it, by `skillKey`. */
type Name = {
  key: string;
  spellings: Map<string, Set<number>>;
  listKeys: Set<string>;
  /** Job id to whether the resume shows the skill in other words. */
  jobs: Map<number, boolean>;
  hints: Set<string>;
};

function missedNames(text: string, matches: { jobId: number; match: StoredMatch }[]): Name[] {
  const memo = new Map<string, boolean>();
  const stands = (part: string) => {
    let found = memo.get(part);
    if (found === undefined) memo.set(part, (found = part !== '' && standsIn(text, part)));
    return found;
  };
  const names = new Map<string, Name>();
  for (const { jobId, match } of matches)
    for (const item of match.items) {
      const yes = item.options.filter((o) => o.match === 'yes');
      const spelling = item.name.normalize('NFC').trim();
      const key = keyOf(spelling);
      // A longer name could not be sent back with its answer.
      if (item.need !== 'required' || !yes.length || !key || spelling.length > WORDING_MAX_TERM) continue;
      // The proposed term is the item's own name: a name the resume prints is no miss.
      if (stands(normNfc(spelling)) || stands(key)) continue;
      if (yes.some((o) => stands(normNfc(o.skill)) || stands(skillKey(normNfc(o.skill))))) continue;
      let name = names.get(key);
      if (!name) names.set(key, (name = { key, spellings: new Map(), listKeys: new Set(), jobs: new Map(), hints: new Set() }));
      name.spellings.set(spelling, (name.spellings.get(spelling) ?? new Set()).add(jobId));
      let shown = false;
      for (const o of yes) {
        if (o.listSkill !== null) name.listKeys.add(keyOf(o.listSkill));
        for (const hint of [normNfc(o.evidence), normNfc(o.listSkill ?? '')]) {
          if (hint) name.hints.add(hint);
          shown ||= stands(hint);
        }
      }
      name.jobs.set(jobId, shown || name.jobs.get(jobId) === true);
    }
  return [...names.values()];
}

/** Most asked first. A name joins the first earlier root it is a spelling of; only roots are looked at, so nothing chains. */
function merge(names: Name[]): Name[][] {
  const groups: Name[][] = [];
  for (const name of names.sort((a, b) => b.jobs.size - a.jobs.size || compare(a.key, b.key))) {
    const group = groups.find(
      ([root]) =>
        [...name.listKeys].some((k) => root.listKeys.has(k)) && spellingOf(unversioned(root.key), unversioned(name.key)),
    );
    if (group) group.push(name);
    else groups.push([name]);
  }
  return groups;
}

function term(group: Name[]): FoundTerm {
  const spellings = group.flatMap((n) =>
    [...n.spellings].sort(([a, x], [b, y]) => y.size - x.size || compare(a, b)).map(([s]) => s),
  );
  const jobs = new Map<number, boolean>();
  for (const n of group) for (const [id, shown] of n.jobs) jobs.set(id, shown || jobs.get(id) === true);
  return {
    term: spellings[0],
    key: group[0].key,
    spellings,
    jobs: jobs.size,
    group: [...jobs.values()].filter(Boolean).length * 2 > jobs.size ? 'worded' : 'missing',
    jobIds: [...jobs.keys()].sort((a, b) => a - b),
    hints: [...new Set(group.flatMap((n) => [...n.hints]))].sort(),
  };
}

/** `kept`: the terms you keep off. They are not counted and get no changes, but still go to Propose for a home line. */
export function findTerms(input: {
  text: string;
  matches: { jobId: number; match: StoredMatch }[];
  dismissed: string[];
}): { worded: FoundTerm[]; missing: FoundTerm[]; kept: FoundTerm[] } {
  const off = new Set(input.dismissed.map(keyOf));
  const isOff = (t: FoundTerm) => t.spellings.some((s) => off.has(skillKey(s)));
  const found = merge(missedNames(normNfc(input.text), input.matches))
    .map(term)
    .filter((t) => t.jobs >= MIN_JOBS)
    .sort((a, b) => b.jobs - a.jobs || compare(a.key, b.key));
  const top = (group: keyof typeof TOP) => found.filter((t) => t.group === group && !isOff(t)).slice(0, TOP[group]);
  return { worded: top('worded'), missing: top('missing'), kept: found.filter(isOff) };
}
