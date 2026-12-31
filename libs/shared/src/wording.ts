import { z } from 'zod';
import { normNfc } from './learning';
import type { ResumeDoc } from './resumes';
import { standsIn } from './skill-match';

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
  kind: z.enum(['reworded', 'added']),
  terms: z.array(z.string()),
  plus: z.array(z.string()),
  old: z.string(),
  ai: z.string(),
  text: z.string(),
  reason: z.string(),
  checked: z.string().nullable(),
  status: z.enum(['new', 'old']),
  ask: z.object({ words: z.array(z.string()), ok: z.boolean() }).optional(),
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
});
export type WordingMissing = z.infer<typeof WordingMissing>;

export const WordingDraft = z.object({
  terms: z.array(WordingTerm),
  changes: z.array(WordingChange),
  missing: z.array(WordingMissing),
  /** Distinct jobs behind all kept terms. */
  jobs: z.number(),
  /** Suggestions dropped since the Find, because their lines changed. */
  removed: z.number(),
});
export type WordingDraft = z.infer<typeof WordingDraft>;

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

export const kindOf = (
  c: WordingChange,
): 'Reworded' | 'Added' | 'Your words' =>
  c.text !== c.ai ? 'Your words' : c.kind === 'added' ? 'Added' : 'Reworded';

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

/** Each figure in order, with the word right after it. */
export const numberTokens = (s: string): { token: string; after: string }[] =>
  Array.from(s.matchAll(NUMBERS), (m) => {
    const [all, from, to, left, right] = m;
    const rest = s.slice(m.index + all.length);
    return {
      token: from ? `${from}→${to}` : left ? `${left}→${right}` : all,
      after: (/^[\s)]*([\p{L}\p{M}]+)/u.exec(rest)?.[1] ?? '').toLowerCase(),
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
