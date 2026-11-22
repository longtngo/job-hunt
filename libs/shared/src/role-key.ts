const norm = (s: string | null | undefined): string => (s ?? '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

/** One role posted on two sites shares this key: company and title each lowercased, every run of other characters (accents and other
 * letters are kept) made one space, and trimmed. Null when either is empty, so a blank never matches. */
export function roleKey(company: string | null | undefined, title: string | null | undefined): string | null {
  const c = norm(company);
  const t = norm(title);
  return c && t ? `${c}\n${t}` : null;
}
