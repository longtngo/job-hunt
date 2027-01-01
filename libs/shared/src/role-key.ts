// NFKC: full-width and other compatibility forms ("ＩＮＣ") read as their plain letters; a composed and a decomposed accent are one.
/** Lower-case words with one space between. */
export const plainWords = (s: string | null | undefined): string => (s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

/** One role posted on two sites shares this key: company and title each lowercased, every run of other characters (accents and other
 * letters are kept) made one space, and trimmed. Null when either is empty, so a blank never matches. */
export function roleKey(company: string | null | undefined, title: string | null | undefined): string | null {
  const c = plainWords(company);
  const t = plainWords(title);
  return c && t ? `${c}\n${t}` : null;
}

const SUFFIX = / (inc|incorporated|llc|llp|ltd|limited|corp|corporation|co|company|gmbh|kg|plc|sa|spa|ag|bv|nv|pty|oy|ab)$/;
/** One key per company: "Datadog" and "Datadog, Inc." share it. Single letters are joined ("S.A." is "sa") and legal suffixes dropped
 * while more than one token remains. Empty for a blank name. */
export function companyKey(name: string): string {
  let k = plainWords(name);
  // Unicode lookarounds, not \b: \b treats an accented letter as a word edge. The lookahead consumes nothing, so one pass joins "u s a".
  k = k.replace(/(?<![\p{L}\p{N}])(\p{L}) (?=\p{L}(?![\p{L}\p{N}]))/gu, '$1');
  while (SUFFIX.test(k)) k = k.replace(SUFFIX, '');
  return k;
}

const GENERIC = new Set(['a', 'an', 'the', 'our', 'my', 'your', 'confidential', 'undisclosed', 'stealth', 'anonymous', 'unnamed', 'unknown', 'hiring', 'client', 'company', 'employer', 'startup']);
/** True when `name` cannot be the employer: its key is empty or all placeholder words, or (unless the user typed it) it is a poster or
 * contains a poster's key as whole tokens ("Dice" does not reject "Dicerna"). `posters` are names or keys: each is cut to its bare name
 * and keyed here, as the employer is ("Ladders (theladders.com)" is the poster Ladders). A typed name skips the poster check: an agency
 * can hire for itself. */
export function rejectName(name: string, posters: string[], typed: boolean): boolean {
  const k = companyKey(name);
  if (k.split(' ').every((t) => GENERIC.has(t) || t === '')) return true;
  return !typed && posters.map((p) => companyKey(bareName(p))).some((p) => ` ${k} `.includes(` ${p} `));
}

/** A descriptive tail a search answer adds after the name: a parenthetical or bracketed tail, or lowercase prose after " — ", " – ",
 * " - ", ", a " or ", an ". "Acme - Europe" and "Coca-Cola" keep theirs. No leading \s*: tried at every start of a long run of spaces it
 * took seconds on 100,000 of them, and bareName's trim drops the space before the tail. */
const TAIL = /[([][^]*$|(?:\s[—–-]\s(?=\p{Ll})|,\s(?=an?\s))[^]*$/u; // [^]: any character, a newline too
/** The bare company name in an AI answer ("Trase Systems (an incubated portfolio company of Red Cell Partners)" is "Trase Systems"), trimmed.
 * A name that would strip to nothing ("(Stealth)") is kept whole, so a name is never empty. */
export function bareName(raw: string): string {
  return raw.replace(TAIL, '').trim() || raw;
}
