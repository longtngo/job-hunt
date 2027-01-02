import { z } from 'zod';
import { normNfc } from './learning';
import type { ResumeDoc } from './resumes';
import { SkillEdits, standsIn } from './skill-match';

/** The longest line or note a save takes, and the longest term: what would be over them is never made. */
export const WORDING_MAX_TEXT = 2000;
export const WORDING_MAX_TERM = 200;

/** Wording suggestions for the general resume (backlog 247): a draft of line rewrites the person reviews, and the pure helpers
 * that check and show them. */
export const WordingChange = z.object({
  id: z.string(),
  lineId: z.string().nullable(),
  /** Set only on a note change: the job the new line goes under. */
  job: z.string().nullable(),
  kind: z.enum(['reworded', 'added', 'moved', 'out']),
  terms: z.array(z.string()),
  plus: z.array(z.string()),
  old: z.string(),
  ai: z.string(),
  text: z.string(),
  reason: z.string(),
  checked: z.string().nullable(),
  status: z.enum(['new', 'old']),
  ask: z.object({ words: z.array(z.string()), ok: z.boolean() }).optional(),
  // Backlog 248, a job's draft. All optional: 247's stored drafts have none.
  /** A moved line, or a placed new one: the line it goes after; null is the front of its group. */
  after: z.string().nullable().optional(),
  /** An added line's record lines, with their words when it was made. */
  facts: z.array(z.object({ id: z.string(), text: z.string() })).optional(),
  /** What "Put the old line back" returns to, while a question is open. */
  before: z.object({ text: z.string(), status: z.enum(['new', 'old']) }).optional(),
  /** The questions its AI words were made with, kept while other words are typed over them. */
  aiAsk: z.array(z.string()).optional(),
  /** Its AI words are the person's, as a "Yes" brought them to what was typed, or the person left out what the AI had: no request changes
   * them (backlog 250). */
  yours: z.literal(true).optional(),
});
export type WordingChange = z.infer<typeof WordingChange>;

export const WordingTerm = z.object({
  term: z.string(),
  key: z.string(),
  spellings: z.array(z.string()),
  jobs: z.number(),
  group: z.enum(['worded', 'missing']),
});
export type WordingTerm = z.infer<typeof WordingTerm>;

/** What the person said about a term the resume lacks; null until they answer. */
export const Answer = z.union([
  z.null(),
  z.strictObject({ used: z.literal(false) }),
  z.strictObject({
    used: z.literal(true),
    job: z.string().max(40),
    note: z.string().trim().max(WORDING_MAX_TEXT),
  }),
]);
export type Answer = z.infer<typeof Answer>;

export const WordingMissing = z.object({
  term: z.string(),
  key: z.string(),
  /** The group's names: a take-back forgets whichever of them was kept off. */
  spellings: z.array(z.string()),
  jobs: z.number(),
  home: z.string().nullable(),
  answer: Answer,
  /** The options of an item with several: the + asks which. */
  choices: z.array(z.string()).optional(),
  /** What the + wrote outside the draft; set by the server only. */
  wrote: z.object({ fact: z.string().optional(), skill: z.object({ name: z.string(), was: SkillEdits.valueType.nullable(), now: SkillEdits.valueType.optional() }).optional() }).optional(),
});
export type WordingMissing = z.infer<typeof WordingMissing>;

/** What the context folders hold for a job's resume that the record does not (backlog 300). `fact` and `change`: the record line and the
 * change a yes made; set by the server only. */
export const FolderFact = z.object({
  id: z.string(),
  job: z.string(),
  text: z.string(),
  /** The word of the post it answers. */
  asks: z.string(),
  file: z.object({ title: z.string(), folder: z.string(), day: z.string().optional() }),
  answer: z.enum(['yes', 'no']).nullable(),
  fact: z.string().optional(),
  change: z.string().optional(),
});
export type FolderFact = z.infer<typeof FolderFact>;
/** `none`: nothing new was found. */
export const FolderFacts = z.object({ state: z.enum(['found', 'none', 'stopped', 'failed']), items: z.array(FolderFact) });
export type FolderFacts = z.infer<typeof FolderFacts>;

export const WordingDraft = z.object({
  terms: z.array(WordingTerm),
  changes: z.array(WordingChange),
  missing: z.array(WordingMissing),
  /** Distinct jobs behind all kept terms. */
  jobs: z.number(),
  /** Suggestions dropped since the Find, because their lines changed. */
  removed: z.number(),
  /** A job's draft: a + or a "Yes" wrote My skills or the record, which Keep does not take back. */
  wrote: z.literal(true).optional(),
  /** Something written that no Undo takes back: a "Yes", or what an Undo of + found changed and left. */
  stays: z.literal(true).optional(),
  /** A job's draft: what was found in the context folders. */
  folders: FolderFacts.optional(),
});
export type WordingDraft = z.infer<typeof WordingDraft>;

/** Where a left-out line stood: `index` blocks of `section` stand before it in the document that lacks it. */
export type Gap = { changeId: string; section: number; index: number };

export const WordingPut = z.strictObject({
  updatedAt: z.number(),
  changes: z
    .array(
      z.strictObject({
        id: z.string(),
        text: z.string().trim().max(WORDING_MAX_TEXT),
        checked: z.string().max(2200).nullable(),
        status: z.enum(['new', 'old']),
        ok: z.boolean(),
        /** `text` is what was typed in the line's editor, which shows the printed line. */
        typed: z.literal(true).optional(),
      }),
    )
    .max(200),
  missing: z
    .array(z.strictObject({ term: z.string().max(WORDING_MAX_TERM), answer: Answer }))
    .max(200),
});
export type WordingPut = z.infer<typeof WordingPut>;

/** A job's save (backlog 248): 247's changes, one of which may name a line with no change yet, and only the answer just pressed. */
export const JobResumePut = z.strictObject({
  updatedAt: z.number(),
  changes: z
    .array(WordingPut.shape.changes.element.extend({ id: z.string().optional(), lineId: z.string().optional() }).refine((c) => !c.id !== !c.lineId, 'Name a change or a line.'))
    .max(200),
  /** `was` is what the window showed. `now.skill`: which of the `choices`. */
  answer: z
    .strictObject({ term: z.string().max(WORDING_MAX_TERM), was: Answer, now: z.union([Answer.options[0], Answer.options[1], Answer.options[2].extend({ skill: z.string().max(WORDING_MAX_TERM).optional() })]) })
    .nullable(),
  /** "Yes, add it to my record" for change `id`. `record`: the person's corrected line; `also`: the other lines ticked. */
  yes: z.strictObject({ id: z.string(), record: z.string().trim().min(1).max(WORDING_MAX_TEXT).optional(), also: z.array(z.string()).max(200) }).nullable(),
});
export type JobResumePut = z.infer<typeof JobResumePut>;

/** What "Yes, add it to my record" will do: a new record line, or the fact's line rewritten, with the other lines that say the figure. */
export type FigureAsk =
  | { added: true }
  | { fact: string; now: string; edit: boolean; also: { lineId: string; text: string; now: string | null; same: boolean }[] };

/** The AI's reply: rewrites, and for a missing term the line it would go on. */
export const ResumeWordingCall = z.object({
  changes: z.array(
    z.object({
      lineId: z.string(),
      text: z.string(),
      terms: z.array(z.string()),
      reason: z.string(),
    }),
  ),
  homes: z.array(z.object({ term: z.string(), lineId: z.string() })),
});
export type ResumeWordingCall = z.infer<typeof ResumeWordingCall>;

/** The AI's reply for one job (backlog 248). `after`: a line of the same group, null is the front. `homes`: the skills list a term goes on. */
export const JobResumeCall = z.object({
  rewords: z.array(z.object({ lineId: z.string(), text: z.string(), terms: z.array(z.string()), reason: z.string() })),
  adds: z.array(z.object({ under: z.string(), after: z.string().nullable(), facts: z.array(z.string()), text: z.string(), reason: z.string() })),
  moves: z.array(z.object({ lineId: z.string(), after: z.string().nullable(), reason: z.string() })),
  outs: z.array(z.object({ lineId: z.string(), reason: z.string() })),
  homes: z.array(z.object({ term: z.string(), lineId: z.string() })),
});
export type JobResumeCall = z.infer<typeof JobResumeCall>;

/** The AI's reply on a job's post and the context folders (backlog 300). `quote`: the file's own words the fact rests on. */
export const ResumeFactsCall = z.object({
  facts: z.array(z.object({ job: z.string(), text: z.string(), asks: z.string(), path: z.string(), quote: z.string() })),
});
export type ResumeFactsCall = z.infer<typeof ResumeFactsCall>;
/** One press on a found fact; null takes the answer back. */
export const FolderFactAnswer = z.strictObject({ updatedAt: z.number(), answer: z.enum(['yes', 'no']).nullable() });
export type FolderFactAnswer = z.infer<typeof FolderFactAnswer>;

/** The longest "Ask for a change". */
export const ASK_MAX = 500;
/** The AI's reply to one (backlog 250). `lineId`: a line's id, or an added line's. `backs`: changes to take back. `no`: why it proposes nothing. */
export const ResumeAskCall = z.object({
  rewords: z.array(z.object({ lineId: z.string(), text: z.string() })),
  adds: z.array(z.object({ under: z.string(), after: z.string().nullable(), facts: z.array(z.string()), text: z.string() })),
  moves: z.array(z.object({ lineId: z.string(), after: z.string().nullable() })),
  outs: z.array(z.string()),
  backs: z.array(z.string()),
  no: z.enum(['none', 'already', 'unclear', 'claim', 'figure', 'head', 'list', 'place', 'other']),
});
export type ResumeAskCall = z.infer<typeof ResumeAskCall>;

export type WordingState =
  | 'none'
  | 'finding'
  | 'ready'
  | 'failed'
  | 'stopped'
  | 'approved';

export type WordingView = {
  state: WordingState;
  error: string | null;
  /** While finding: the state the kept draft was left in. Null otherwise. */
  under: WordingState | null;
  needsMatches: boolean;
  updatedAt: number | null;
  draft: WordingDraft | null;
  doc: ResumeDoc | null;
  /** The header `doc` prints under, as the print has it; `reach` is phone and email. */
  contact: { name: string; city: string; reach: string } | null;
  hash: string | null;
  /** Change id to printed line id, a note's new id included. */
  ids: Record<string, string>;
  jobs: { id: string; title: string; employer: string }[];
  /** The skills-list lines by label. */
  lists: { id: string; label: string }[];
};

/** The API's refusals the web knows by their words. */
export const WORDING_REFUSED = {
  finding: 'New suggestions are being found.',
  notFinding: 'Nothing is being found.',
  otherWindow: 'Changed in another window.',
  yourWords: 'That line has your words.',
};

/** The words the line prints. A + term does not follow the line's last mark. */
export const lineOf = (c: WordingChange): string => {
  if (c.status === 'old') return c.old;
  return c.plus.length ? [c.text.replace(/[\s.,;]+$/, ''), ...c.plus].join(', ') : c.text;
};

/** The draft leaves the line out: its new words print nothing. An added line taken out is at its old words, so it is not this. */
export const isOut = (c: WordingChange): boolean => c.status === 'new' && lineOf(c) === '';

const KINDS = { reworded: 'Reworded', added: 'Added', moved: 'Moved', out: 'Left out' } as const;
export const kindOf = (c: WordingChange) => (isOut(c) ? 'Left out' : c.text !== c.ai ? 'Your words' : KINDS[c.kind]);

/** The words still waiting for "It's right". */
export const openAsk = (c: WordingChange): string[] | null =>
  c.ask && !c.ask.ok ? c.ask.words : null;

/** The badge of a term you said you used: what the draft prints decides, so nothing stores it. */
export const usedBadge = ({ changes }: Pick<WordingDraft, 'changes'>, term: string): 'added' | 'taken out' => {
  return changes.some((c) => standsIn(normNfc(lineOf(c)), normNfc(term))) ? 'added' : 'taken out';
};

// Digits that do not go on from a letter or digit ("p99" is a name, not a figure), with their unit and "+".
const NUM = String.raw`(?<![\p{L}\p{N}])[$]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s?[KMB]\b|%|x\b)?\+?`;
// "from A to B" and "A → B" are one ordered token, so a swap is a different number. A may carry its unit word ("40 ms").
const FIRST = String.raw`${NUM}(?:\s?[\p{L}\p{M}]+)?`;
const NUMBERS = new RegExp(
  String.raw`(?<!\p{L})[Ff]rom\s+(${FIRST})\s+to\s+(${NUM})|(${FIRST})\s*(?:->|→)\s*(${NUM})|${NUM}`,
  'gu',
);

/** The word right after `end`, past spaces and ")"; "" when a sign comes first. */
export const wordAfter = (s: string, end: number): string => (/^[\s)]*([\p{L}\p{M}]+)/u.exec(s.slice(end))?.[1] ?? '').toLowerCase();

/** Each figure in order, with the word right after it and where it stands. */
export const numberTokens = (s: string): { token: string; after: string; at: number; end: number }[] =>
  Array.from(s.matchAll(NUMBERS), (m) => {
    const [all, from, to, left, right] = m;
    return {
      token: from ? `${from}→${to}` : left ? `${left}→${right}` : all,
      after: wordAfter(s, m.index + all.length),
      at: m.index,
      end: m.index + all.length,
    };
  });

/** Which words of each side are not in the other's longest common word sequence. Words are split at white space and compared
 * without the , . ; : at their end: a list's new comma changes no word. Every other sign counts, a bracket too. */
export function wordDiff(
  old: string,
  now: string,
): { removed: boolean[]; added: boolean[] } {
  const words = (s: string) => s.split(/\s+/).filter(Boolean).map((w) => w.replace(/(?<=[^,.;:])[,.;:]+$/, ''));
  const a = words(old);
  const b = words(now);
  // ponytail: a full n×m table; lines are capped at about 2,000 characters. Hirschberg if whole documents are ever compared.
  const len = Array.from({ length: a.length + 1 }, () =>
    Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      len[i][j] =
        a[i] === b[j]
          ? len[i + 1][j + 1] + 1
          : Math.max(len[i + 1][j], len[i][j + 1]);
  const removed = a.map(() => true);
  const added = b.map(() => true);
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      removed[i++] = false;
      added[j++] = false;
    } else if (len[i + 1][j] >= len[i][j + 1]) i++;
    else j++;
  }
  return { removed, added };
}

const COUNT =
  'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|' +
  '(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand|million|billion|dozen';

/** A number said in words, which number tokens do not see. No "g" flag: `test` must not keep a position. */
export const QUANTITY = new RegExp(
  String.raw`\b(?:(?:${COUNT})(?:-?fold)?|(?:hundred|thousand|million|dozen)s|several|tens|half|twice|thrice|doubled?|doubling|tripled?|quadrupled?|percent)\b|-fold\b`,
  'i',
);
