/// <reference lib="es2022.intl" />
import type { ClaudeCodeSettings } from 'ai-sdk-provider-claude-code';

// The side chat reads the resume and searches the web: a search must not carry the user's own text out.
// ponytail: catches copies (emails, phones, 8 words in a row), not paraphrases; fewer words in a row would block ordinary searches.

export type SearchGuardInput = { email?: string; phone?: string; texts: string[]; publicTexts: string[] };
type Matcher = NonNullable<NonNullable<ClaudeCodeSettings['hooks']>['PreToolUse']>[number];

const RUN = 8;
/** Japanese is written without spaces, so a run of it is cut into words. */
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u;
const segmenter = new Intl.Segmenter('ja', { granularity: 'word' });
const plain = (s: string) => s.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').toLowerCase();
const words = (s: string): string[] =>
  (plain(s).match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).flatMap((w) => (UNSPACED.test(w) ? Array.from(segmenter.segment(w), (x) => x.segment) : [w]));
const runs = (w: string[]) => w.slice(RUN - 1).map((_, i) => w.slice(i, i + RUN).join(' '));
const spaced = (s: string) => ` ${words(s).join(' ')} `;
// The look-behind starts a match only at the start of a run, or a long run of digits takes seconds.
const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
// A phone written inside your own text: "+" and 8 to 15 digits, a 3-3-4 number, or a leading 0 and 8 to 14 more digits. ponytail: a bare
// run of digits with no "+", leading 0 or grouping, and a 7-digit local number, are not taken: years, salaries, ids and versions look so.
// Any dash, and up to three separators (" - "). "0X/" is a month of a date ("03/2019"), never an area code.
// ponytail: the "+" and leading-0 forms stop before a group that reads as a year (19xx, 20xx), so zips and dates are no phones; a phone
// written with such a group is an accepted miss.
/** Not at a group of four digits that reads as a year. */
const NO_YEAR = String.raw`(?!(?<!\d)(?:19|20)\d\d(?!\d))`;
const MORE = String.raw`(?:[ .()/\p{Pd}]{0,3}${NO_YEAR}\d)`;
const WRITTEN_PHONE = new RegExp(
  String.raw`(?<![\p{N}.])(?:\+\d${MORE}{7,14}|\(?\d{3}\)?[ .\p{Pd}]{0,3}\d{3}[ .\p{Pd}]{1,3}\d{4}|(?!0\d ?\/)\(?0\)?${MORE}{8,14})(?!\d)`,
  'gu',
);

/** The digits of a phone a search must not hold, or '' for one too short to match without blocking ordinary numbers. */
function tailOf(phone: string): string {
  // The last eight digits survive a country code traded for a leading 0. An extension, after a digit, is not part of the number.
  const num = phone.normalize('NFKC').replace(/(?<=\d[^\p{L}\p{N}]*)(?:e?xt?|#|poste|durchwahl).*$/iu, '').trim();
  // Seven digits after a country code set apart ("+354 555 1234") are the whole national number.
  const local = num.replace(/^\+\d{1,3}(?=\D)/, '').replace(/\D/g, '');
  const tail = local.length === 7 ? local : num.replace(/\D/g, '').slice(-8);
  return tail.length >= 7 ? tail : '';
}
const digits = (s: string) => s.normalize('NFKC').replace(/\D/g, '');

/** `%40` and its like read back as UTF-8. Never throws: a broken byte reads as U+FFFD, a `%` that is no code stays as it is. */
const unescaped = (s: string) => s.replace(/(?:%[0-9a-f]{2})+/gi, (run) => Buffer.from(run.replace(/%/g, ''), 'hex').toString());

/** A test of one string of a search: does it hold private text? */
function holds({ email, phone, texts, publicTexts }: SearchGuardInput): (s: string) => boolean {
  const open = new Set(publicTexts.flatMap((t) => runs(words(t))));
  const secret = new Set(texts.flatMap((t) => runs(words(t))).filter((r) => !open.has(r)));
  // Contacts written in your own text are too short for a run of words. One the job's own words hold too is public.
  const openWords = publicTexts.map(spaced);
  const openDigits = publicTexts.map(digits);
  const written = (re: RegExp) => texts.flatMap((t) => t.normalize('NFKC').match(re) ?? []);
  const mails = [email ?? '', ...written(EMAIL).filter((m) => !openWords.some((o) => o.includes(spaced(m))))].map((m) => words(m).join(' ')).filter(Boolean);
  const tails = [tailOf(phone ?? ''), ...written(WRITTEN_PHONE).map(tailOf).filter((t) => !openDigits.some((o) => o.includes(t)))].filter(Boolean);
  const found = (s: string) =>
    mails.some((m) => spaced(s).includes(` ${m} `)) || tails.some((t) => digits(s).includes(t)) || runs(words(s)).some((r) => secret.has(r));
  return (s) => {
    const once = unescaped(s);
    return found(s) || found(once) || found(unescaped(once));
  };
}

const deny = {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse' as const,
    permissionDecision: 'deny' as const,
    permissionDecisionReason: "JH-PRIVATE: this search held the candidate's private text. Search public names only: the company, the role, the technology.",
  },
};

/** The PreToolUse hook that denies a web search carrying private text. Anything it cannot read or check is denied. */
export function searchGuard(p: SearchGuardInput): Matcher {
  let check: ((s: string) => boolean) | undefined;
  return {
    matcher: '^WebSearch$',
    hooks: [
      async (i) => {
        try {
          const input = (i as unknown as { tool_input: Record<string, unknown> }).tool_input;
          // The query, and any other value it sends (the domain lists, a count). Anything else in there throws below.
          const parts = Object.values(input).flat().map((v) => (typeof v === 'number' || typeof v === 'boolean' ? String(v) : v));
          if (typeof input['query'] !== 'string') return deny;
          check ??= holds(p);
          return (parts as string[]).some(check) ? deny : {};
        } catch {
          return deny;
        }
      },
    ],
  };
}
