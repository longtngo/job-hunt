import { normText, skillKey, type EffectiveSkill, type JudgedOption, type SkillResult, type SkillsPatch } from '@jh/shared';

/** By skill name, as PUT /skills takes them: an edit replaces the earlier one, null removes it. */
export type Edits = Record<string, NonNullable<SkillsPatch['edits']>[number][1]>;

/** Entries of one name carry one edit, so the first will do. */
const find = (skills: EffectiveSkill[], name: string) => skills.find((s) => skillKey(s.name) === skillKey(name));

/** The stored edit without name and listKind, or null. */
export function asEdit(s: EffectiveSkill | undefined): Edits[string] {
  if (!s?.edit) return null;
  const { name: _name, listKind: _listKind, ...edit } = s.edit;
  return edit;
}

/** Two stored edits say the same: a kind kept from the list and one of yours are both the skill's kind. */
const same = (a: EffectiveSkill['edit'] | undefined, b: EffectiveSkill['edit'] | undefined) =>
  (a?.kind ?? a?.listKind) === (b?.kind ?? b?.listKind) && a?.lastYear === b?.lastYear && a?.counts === b?.counts;

/** `back`, the Undo of a save, less the names whose stored edit is no longer the one that save left (another window changed it);
 * null: nothing is left to send. `saved`: the list that save answered with. */
export function stillOurs<B extends { edits?: Edits }>(back: B, saved: EffectiveSkill[], now: EffectiveSkill[]): B | null {
  if (!back.edits) return back;
  const left = Object.entries(back.edits).filter(([name]) => same(find(saved, name)?.edit, find(now, name)?.edit));
  return left.length ? { ...back, edits: Object.fromEntries(left) } : null;
}

/** `name` stands in `text` as whole words: "Ruby" in "Ruby on Rails", not in "Rubyist". */
const words = (text: string) => ` ${normText(text).replace(/[^a-z0-9+#.]+/g, ' ')} `;

/** "I have this": the skill asked for is added as one that counts in full, with its main language when the job is held for one it
 * is built on. A skill you turned off that would meet it in full is turned on again instead. */
export function haveIt(option: JudgedOption, skills: EffectiveSkill[], gate: SkillResult['limit'], techs: string[]): { names: string[]; edits: Edits; undo: Edits } {
  if (option.off !== undefined) {
    const s = find(skills, option.off);
    if (s?.edit?.counts !== 'never') return { names: [], edits: {}, undo: {} };
    const { counts: _counts, ...rest } = asEdit(s) ?? {};
    // A skill you added has nothing behind it but its edit, so it stays, counting in full.
    const edit = s?.added ? { ...rest, counts: 'always' as const } : Object.keys(rest).length ? rest : null;
    return { names: [option.off], edits: Object.fromEntries([[option.off, edit]]), undo: Object.fromEntries([[option.off, asEdit(s)]]) };
  }
  const done = (name: string) => find(skills, name)?.edit?.counts === 'always';
  const language = gate?.by === 'language' ? gate.options.map((o) => o.skill) : [];
  const isGate = language.some((s) => skillKey(s) === skillKey(option.skill));
  const also = isGate ? undefined : language.find((s) => words(option.skill).includes(words(s)));
  const adds: [string, 'language' | 'tool' | 'practice'][] = ([
    [option.skill, isGate ? 'language' : techs.some((t) => skillKey(t) === skillKey(option.skill)) ? 'tool' : 'practice'],
    ...(also === undefined ? [] : [[also, 'language'] as [string, 'language']]),
  ] as [string, 'language' | 'tool' | 'practice'][]).filter(([name]) => !done(name)); // one already added, by another of its buttons, is not said twice
  return {
    names: adds.map(([name]) => name),
    edits: Object.fromEntries(adds.map(([name, kind]) => {
      const s = find(skills, name);
      // A skill on your list keeps its own kind and year.
      return [name, { ...(s ? asEdit(s) : { kind }), counts: 'always' as const }];
    })),
    undo: Object.fromEntries(adds.map(([name]) => [name, asEdit(find(skills, name))])),
  };
}

/** The X: a skill you added is removed, any other is turned off for all jobs. `listed`: it was met through a skill on your list, so
 * with that one gone there is nothing to do. */
export function turnOff(by: string, skills: EffectiveSkill[], listed = false): { edits: Edits; undo: Edits } {
  const s = find(skills, by);
  if (!s && listed) return { edits: {}, undo: {} };
  if (s?.edit?.counts === 'never') return { edits: {}, undo: {} }; // two of a group's skills can have the same one of yours behind them
  const name = s?.name ?? by;
  if (s?.added) {
    // With its kind: once removed, the server takes it back only with one.
    const kind = s.edit?.kind ?? s.edit?.listKind;
    return { edits: Object.fromEntries([[name, null]]), undo: Object.fromEntries([[name, { ...asEdit(s), kind }]]) };
  }
  return {
    edits: Object.fromEntries([[name, { ...(s ? asEdit(s) : { kind: 'practice' as const }), counts: 'never' as const }]]),
    undo: Object.fromEntries([[name, asEdit(s)]]),
  };
}
