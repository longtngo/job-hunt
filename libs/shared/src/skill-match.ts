import { z } from 'zod';
import { normText, round1 } from './learning';
import { BREAKDOWN_KEYS, type BreakdownKey, type ScoreOutput } from './schemas';
import type { YourScores } from './your-scores';

/** The skill match: the AI's replies are stored, and everything shown is worked out here when it is read. */

export const SkillKind = z.enum([
  'language',
  'framework',
  'database',
  'cloud',
  'tool',
  'practice',
]);
export type SkillKind = z.infer<typeof SkillKind>;
export const ListSkill = z.object({
  name: z.string(),
  kind: SkillKind,
  lastYear: z.int().nullable(),
  platform: z.string().nullable(),
  from: z.enum(['role', 'list']),
  evidence: z.string(),
});
export type ListSkill = z.infer<typeof ListSkill>;
export const SkillListCall = z.object({ skills: z.array(ListSkill) });
export type SkillListCall = z.infer<typeof SkillListCall>;

export const SkillOption = z.object({
  skill: z.string(),
  match: z.enum(['yes', 'close', 'no']),
  evidence: z.string(),
  listSkill: z.string().nullable(),
});
export type SkillOption = z.infer<typeof SkillOption>;
const gate = <O extends z.ZodType>(option: O) =>
  z.object({
    name: z.string(),
    options: z.array(option).min(1),
    similarOk: z.boolean(),
    quote: z.string(),
  });
const ITEM = {
  need: z.enum(['required', 'nice']),
  importance: z.enum(['core', 'normal', 'minor']),
};
export const SkillGate = gate(SkillOption);
export type SkillGate = z.infer<typeof SkillGate>;
export const SkillItem = SkillGate.extend(ITEM);
export type SkillItem = z.infer<typeof SkillItem>;
const matchOf = <O extends z.ZodType>(option: O) => {
  const g = gate(option);
  return z.object({
    items: z.array(g.extend(ITEM)),
    mainLanguage: g.nullable(),
    kindOfWork: g.extend({ product: z.string().nullable() }).nullable(),
  });
};
export const SkillMatchCall = matchOf(SkillOption);
export type SkillMatchCall = z.infer<typeof SkillMatchCall>;
/** `proven`: the option's evidence was found in the resume text when the reply arrived. */
export const StoredMatch = matchOf(SkillOption.extend({ proven: z.boolean() }));
export type StoredMatch = z.infer<typeof StoredMatch>;

const EDIT = {
  kind: SkillKind.optional(),
  lastYear: z.int().optional(),
  counts: z.enum(['always', 'never']).optional(),
};
const changesSomething = (e: {
  kind?: unknown;
  lastYear?: unknown;
  counts?: unknown;
}) => Object.keys(EDIT).some((k) => e[k as keyof typeof EDIT] !== undefined);
/** Keyed by skillKey(name). `listKind`: the list's kind when a listed skill was edited, so an edit with a year or counts stays
 * yours once a new list drops it. */
export const SkillEdits = z.record(
  z.string(),
  z
    .strictObject({ ...EDIT, name: z.string(), listKind: SkillKind.optional() })
    .refine(changesSomething),
);
export type SkillEdits = z.infer<typeof SkillEdits>;
type SkillEdit = SkillEdits[string];
export const SkillsMode = z.enum(['off', 'shadow']);
export type SkillsMode = z.infer<typeof SkillsMode>;

/** The API's replies and request. */
export type SkillsReason =
  | 'off'
  | 'no resume'
  | 'list pending'
  | 'list failed'
  | 'paused'
  | 'queued'
  | 'running'
  | 'failed'
  | 'not scored yet'
  | 'no skills listed'
  | 'not matched';

type MatchState = 'none' | 'queued' | 'running' | 'done' | 'failed';
export type SkillsData = {
  skills: EffectiveSkill[];
  settings: { window: number; share: number; mode: SkillsMode };
  /** `current`: the list was made from the resume as it is now. */
  list: {
    state: 'none' | 'running' | 'done' | 'failed';
    error: string | null;
    current: boolean;
  };
  matches: Record<MatchState, number>;
  /** The newest unresolved failure: the error of the newest queued job that still has one. */
  lastError: string | null;
  /** The pipeline's AI is paused, so no match starts. */
  paused: boolean;
};
export type JobSkills = {
  reason: SkillsReason | null;
  error: string | null;
  attempts: number;
  source: 'page' | 'summary' | null;
  matchedAt: string | null;
  /** The result belongs to an older read or resume. */
  stale: boolean;
  result: SkillResult | null;
  aiSkills: number | null;
  today: number | null;
  /** The overall with your own or the calculated skills number; null without one of them, or without a real score. */
  next: number | null;
};

const EditChange = z
  .strictObject({ ...EDIT, lastYear: z.int().min(1970).optional() })
  .refine(changesSomething, 'Give a kind, a lastYear or counts');
export const SkillsPatch = z.strictObject({
  window: z.int().min(1).max(30).optional(),
  share: z.int().min(0).max(100).optional(),
  mode: SkillsMode.optional(),
  /** By skill name. An edit replaces the earlier edit of that skill as a whole (null removes it); a skill you added keeps its
   * kind when the new edit has none. Read as pairs, because a record would silently drop a "__proto__" key. */
  edits: z
    .preprocess(
      (v) =>
        typeof v === 'object' && v !== null && !Array.isArray(v)
          ? Object.entries(v)
          : null,
      z
        .array(
          z.tuple([z.string().trim().min(1).max(80), EditChange.nullable()]),
        )
        .max(200),
    )
    .optional(),
});
export type SkillsPatch = z.infer<typeof SkillsPatch>;

/** The score a failed language, kind-of-work or product gate cannot exceed. */
export const SKILL_LIMIT = 4;

/** The one way two skill names are compared: "NodeJS" is "Node.js", "Golang" is "Go". */
export const skillKey = (name: string): string => {
  const key = normText(name)
    .replace(/(?<=.)\.?js$/, '')
    .trim();
  return key === 'golang' ? 'go' : key;
};

/** A reply's option keeps its yes or close, when no list skill is behind it, only if its evidence is in the resume. */
export function prove(reply: SkillMatchCall, resume: string): StoredMatch {
  const text = normText(resume);
  const checked = <G extends SkillGate>(g: G) => ({
    ...g,
    options: g.options.map((o) => {
      const evidence = normText(o.evidence);
      return { ...o, proven: evidence !== '' && text.includes(evidence) };
    }),
  });
  return {
    items: reply.items.map(checked),
    mainLanguage: reply.mainLanguage && checked(reply.mainLanguage),
    kindOfWork: reply.kindOfWork && checked(reply.kindOfWork),
  };
}

type State = 'now' | 'old' | 'no';
type Why =
  | 'recent'
  | 'platform'
  | 'undated'
  | 'old'
  | 'always'
  | 'never'
  | 'added';
/** `lastYear` and `kind` are yours where you edited them. `ownNow`: counts by itself, not through its platform. */
export type EffectiveSkill = ListSkill & {
  state: State;
  why: Why;
  ownNow: boolean;
  added: boolean;
  edit: SkillEdit | null;
};

export function effectiveSkills(
  list: ListSkill[],
  edits: SkillEdits,
  o: { window: number; year: number },
): EffectiveSkill[] {
  const byKey = new Map(Object.entries(edits)); // a Map: a skill named "constructor" has no edit
  const listed = list.map((s) => ({
    ...s,
    added: false,
    edit: byKey.get(skillKey(s.name)) ?? null,
  }));
  const keys = new Set(list.map((s) => skillKey(s.name)));
  const added = [...byKey].flatMap(([key, edit]) => {
    const kind = edit.kind ?? edit.listKind;
    // A kind kept from the list says nothing about having the skill: only your year or counts do.
    const claims = !edit.listKind || edit.counts !== undefined || edit.lastYear !== undefined;
    return !keys.has(key) && kind && claims
      ? [
          {
            name: edit.name,
            kind,
            lastYear: null,
            platform: null,
            from: 'list' as const,
            evidence: '',
            added: true,
            edit,
          },
        ]
      : [];
  });
  const all = [...listed, ...added].map((s) => ({
    ...s,
    kind: s.edit?.kind ?? s.kind,
    lastYear: s.edit?.lastYear ?? s.lastYear,
  }));
  type Row = (typeof all)[number];
  const inside = (year: number | null) =>
    year !== null && year >= o.year - o.window;
  const judge = (
    s: Row,
    platformState: (name: string) => State | null,
  ): [State, Why] => {
    if (s.edit?.counts === 'never') return ['no', 'never'];
    if (s.edit?.counts === 'always') return ['now', 'always'];
    if (s.added && s.lastYear === null) return ['now', 'added'];
    if (inside(s.lastYear)) return ['now', 'recent'];
    if (s.edit?.lastYear !== undefined) return ['old', 'old']; // your year beats the platform
    const platform = s.platform === null ? null : platformState(s.platform);
    if (platform === 'now') return ['now', 'platform'];
    if (platform === 'no') return ['no', 'never'];
    if (s.lastYear === null)
      return [s.kind === 'language' ? 'old' : 'now', 'undated'];
    return ['old', 'old'];
  };
  // ponytail: a platform's own platform is not followed (no cycles to guard); recurse with a seen set if lists ever nest them.
  const platformState = (name: string): State | null => {
    const states = all
      .filter((s) => skillKey(s.name) === skillKey(name))
      .map((s) => judge(s, () => null)[0]);
    return states.includes('now') ? 'now' : states.includes('no') ? 'no' : null;
  };
  return all.map((s) => {
    const [state, why] = judge(s, platformState);
    const ownNow =
      state === 'now' &&
      (s.added || s.edit?.counts === 'always' || inside(s.lastYear));
    return { ...s, state, why, ownNow };
  });
}

type Match = SkillOption['match'];
type Result = 'match' | 'close' | 'missing';
/** One option of a requirement as judged: `by` and `year` are the list skill it was met through. */
export type JudgedOption = {
  skill: string;
  match: Match;
  by: string | null;
  year: number | null;
  evidence: string;
};
export type SkillResult = {
  score: number | null;
  limit: {
    by: 'language' | 'kind' | 'product';
    /** The product's name for a product limit, else the gate's. */
    name: string;
    quote: string;
    options: JudgedOption[];
  } | null;
  required: { matched: number; total: number };
  items: (Omit<SkillItem, 'options'> & {
    result: Result;
    options: JudgedOption[];
  })[];
};

/** What the reply's match is worth through a list skill in each state. */
const THROUGH: Record<State, Record<Match, Match>> = {
  now: { yes: 'yes', close: 'close', no: 'no' },
  old: { yes: 'close', close: 'no', no: 'no' },
  no: { yes: 'no', close: 'no', no: 'no' },
};
const RANK: Record<Match, number> = { no: 0, close: 1, yes: 2 };
const WEIGHT: Record<SkillItem['importance'], number> = {
  core: 3,
  normal: 2,
  minor: 1,
};
type StoredGate = NonNullable<StoredMatch['mainLanguage']>;
type StoredOption = StoredGate['options'][number];
const resultOf = (g: StoredGate, match: Match): Result =>
  match === 'yes' || (match === 'close' && g.similarOk)
    ? 'match'
    : match === 'close'
      ? 'close'
      : 'missing';

export function skillScore(
  m: StoredMatch,
  skills: EffectiveSkill[],
): SkillResult {
  const named = (name: string) =>
    skills.filter((s) => skillKey(s.name) === skillKey(name));
  /** Every list skill that can stand behind an option, with what the option is worth through it. */
  const through = (
    o: StoredOption,
  ): { match: Match; skill: EffectiveSkill | null }[] => {
    const own = named(o.skill);
    const yours = own.filter((s) => s.added || s.edit?.counts);
    let behind = yours.length
      ? yours
      : o.listSkill === null
        ? []
        : named(o.listSkill);
    if (!behind.length) behind = own.filter((s) => s.edit);
    if (!behind.length)
      return [{ match: o.proven ? o.match : 'no', skill: null }];
    return behind.map((skill) => ({
      match: THROUGH[skill.state][yours.length ? 'yes' : o.match],
      skill,
    }));
  };
  const best = <T extends { match: Match }>(all: T[]) =>
    all.reduce((a, b) => (RANK[b.match] > RANK[a.match] ? b : a));
  const resultIn = (g: StoredGate) =>
    resultOf(g, best(g.options.map((o) => best(through(o)))).match);

  const judge = (o: StoredOption): JudgedOption => {
    const { match, skill } = best(through(o));
    return {
      skill: o.skill,
      match,
      by: skill?.name ?? null,
      year: skill?.lastYear ?? null,
      evidence: o.evidence,
    };
  };

  const judged = m.items.map((item) => {
    const options = item.options.map(judge);
    return { ...item, options, result: resultOf(item, best(options).match) };
  });

  const limited = (
    by: NonNullable<SkillResult['limit']>['by'],
    g: StoredGate,
    name = g.name,
  ) => ({ by, name, quote: g.quote, options: g.options.map(judge) });
  const language = m.mainLanguage;
  const kind = m.kindOfWork;
  let limit: SkillResult['limit'] = null;
  if (
    language &&
    !language.options.some((o) =>
      through(o).some(
        (t) => t.skill?.ownNow && resultOf(language, t.match) === 'match',
      ),
    )
  )
    limit = limited('language', language);
  else if (kind?.product)
    limit = resultIn(kind) === 'match' ? null : limited('product', kind, kind.product);
  else if (kind)
    limit = resultIn(kind) === 'missing' ? limited('kind', kind) : null;

  const share = (need: SkillItem['need']) => {
    const of = judged.filter((i) => i.need === need);
    if (!of.length) return null;
    const credit = (i: (typeof of)[number]) =>
      i.result === 'match'
        ? 1
        : i.result === 'close' && i.importance !== 'core'
          ? 0.5
          : 0;
    return (
      of.reduce((s, i) => s + WEIGHT[i.importance] * credit(i), 0) /
      of.reduce((s, i) => s + WEIGHT[i.importance], 0)
    );
  };
  const required = share('required');
  const nice = share('nice');
  const mixed =
    required === null
      ? nice
      : nice === null
        ? required
        : 0.8 * required + 0.2 * nice;
  const must = judged.filter((i) => i.need === 'required');
  return {
    score:
      mixed === null
        ? null
        : round1(limit ? Math.min(10 * mixed, SKILL_LIMIT) : 10 * mixed),
    limit,
    required: {
      matched: must.filter((i) => i.result === 'match').length,
      total: must.length,
    },
    items: judged,
  };
}

/** The overall a job would show with the calculated skills number. `share` is the skills part in percent. */
export function newOverall(
  ai: Pick<ScoreOutput, 'breakdown' | 'dealbreakersHit'>,
  mine: YourScores,
  weights: Record<BreakdownKey, number>,
  o: { skills: number | null; share: number; line: number; today: number },
): number {
  const value = (k: BreakdownKey) => mine[k] ?? ai.breakdown?.[k];
  const skills = mine.skills ?? o.skills ?? ai.breakdown?.skills;
  if (skills === undefined) return o.today;
  const others = BREAKDOWN_KEYS.flatMap((k) => {
    const v = value(k);
    return k !== 'skills' && typeof v === 'number'
      ? [{ v, weight: weights[k] }]
      : [];
  });
  const total = others.reduce((s, x) => s + x.weight, 0);
  const rest =
    total > 0 ? others.reduce((s, x) => s + x.v * x.weight, 0) / total : skills;
  const overall = round1((o.share * skills + (100 - o.share) * rest) / 100);
  // A low pay or location must not carry a job over the line that today's overall keeps it under.
  const low = (['pay', 'location'] as const).some((k) => {
    const v = value(k);
    return typeof v === 'number' && v < 4;
  });
  const held =
    low && o.today < o.line && overall >= o.line
      ? round1(o.line - 0.1)
      : overall;
  return ai.dealbreakersHit.length ? Math.min(held, 2) : held;
}
