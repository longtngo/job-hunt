// What of a form's outline may go to the reading AI (backlog 5, design §2), pure. The outline is the page's text, and a page prints back
// what the person typed or is known by: their name, email, phone, links, long saved answers and what this run wrote are taken out here.
import type { ApplyDetails } from '@jh/shared';

const GONE = '[removed]';
/** A text of the page is cut here, after the removal: a value cut in two would no longer be found. */
const MAX_TEXT = 400;
/** About 20,000 tokens: an outline is 2.5 characters a token or more (measured on the saved forms). Above it nothing is read. */
export const MAX_OUTLINE = 50_000;
/** What is searched for: a shorter answer is also a label or a choice ("Yes", a city). */
const LONG = 12;
/** A line of the page this long that is part of a value is a piece of it: a page prints an essay by paragraph. */
const PIECE = 25;

const plain = (s: string) => s.replace(/\s+/g, ' ').trim();
const pattern = (v: string) => plain(v).split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');

/** The name whole, either way round; a part of it where it stands alone, by a greeting, or as a page calls someone: "Long" is a word too. */
function nameIn(name: string): RegExp[] {
  const parts = plain(name).split(' ').filter((p) => p.length > 1).map(pattern);
  if (!parts.length) return [];
  const edge = (p: string) => `(?<![\\p{L}\\p{N}])(?:${p})(?![\\p{L}\\p{N}])`;
  const one = parts.join('|');
  const INITIAL = '(?:[\\s,.]+\\p{L}\\.?(?![\\p{L}\\p{N}]))?';
  const AND = `${INITIAL}[\\s,.]+`;
  return [
    ...(parts.length > 1 ? [new RegExp(edge(`${parts.join(AND)}|${parts.at(-1)}[\\s,.]+${parts.slice(0, -1).join(AND)}`), 'giu')] : []),
    new RegExp(`(?<=^\\s*)(?:${one})(?=\\s*$)`, 'gimu'),
    new RegExp(`(?<=\\b(?:hi|hello|hey|dear|welcome)[\\s,]+)(?:${one})(?![\\p{L}\\p{N}])`, 'giu'),
    // As the person writes it: "as long as" is no name.
    new RegExp(`(?<=\\b(?:back|as|in:|[Mm]orning|[Aa]fternoon|[Ee]vening|[Tt]hanks|[Tt]hank you)[\\s,:]+)(?:${one})${INITIAL}(?![\\p{L}\\p{N}])`, 'gu'),
    new RegExp(`(?<![\\p{L}\\p{N}])(?:${one})(?=['’]s (?:profile|account|application|r[ée]sum[ée]|cv|details|documents|dashboard)\\b|!)|(?<=\\b[Nn]ot )(?:${one})(?=\\?)|(?<=^\\s*)(?:${one})(?=,)`, 'gmu'),
  ];
}

function phoneIn(phone: string): RegExp[] {
  const d = phone.replace(/(?:ext(?:ension|\.)?|x|#)\s*\d+\s*$/i, '').replace(/\D/g, '');
  if (d.length < 7) return [];
  const SEP = '[\\s().+/-]*';
  // Its last eight: a page writes the country and the area in its own way.
  return [new RegExp(`(?<!\\d)\\+?(?:\\d${SEP}){0,7}${d.slice(-8).split('').join(SEP)}(?!\\d)`, 'g')];
}

const linkIn = (link: string) => {
  const bare = plain(link).replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
  // A page may show what follows the site alone ("in/ada-byron").
  const tail = bare.replace(/^[^/]*\/?/, '');
  return bare ? [new RegExp(`(?:https?://)?(?:www\\.)?${pattern(bare)}/?`, 'gi'), ...(tail.length > 4 && /[/\d-]/.test(tail) ? [new RegExp(`(?<![\\w-])${pattern(tail)}(?![\\w-])`, 'gi')] : [])] : [];
};

/**
 * The outline as the AI gets it; null when it is too long to be read whole. `wrote`: what this run put into text boxes.
 */
export function forAi(outline: string, o: { details: ApplyDetails; saved: string[]; wrote: string[] }): string | null {
  const { details: d } = o;
  const long = [...o.saved, ...o.wrote].map(plain).filter((v) => v.length >= LONG || (v.length >= 5 && /\d/.test(v) && o.wrote.some((w) => plain(w) === v)));
  // The longest first: a short one may be inside it.
  const values = [...new Set(long)].sort((a, b) => b.length - a.length);
  const out = [
    ...values.map((v) => new RegExp(pattern(v), 'giu')),
    ...(d.email ? [new RegExp(pattern(d.email), 'gi')] : []),
    ...[d.linkedin, d.website].flatMap((l) => (l ? linkIn(l) : [])),
    ...(d.phone ? phoneIn(d.phone) : []),
    ...(d.fullName ? nameIn(d.fullName) : []),
  ];
  const held = values.map((v) => v.toLowerCase());
  const text = out.reduce((t, re) => t.replace(re, GONE), outline)
    .split('\n')
    .map((line) => {
      const t = plain(line).toLowerCase();
      if (t.length >= PIECE && held.some((v) => v.includes(t))) return GONE;
      return line.length > MAX_TEXT && !line.includes('choices: ') ? `${line.slice(0, MAX_TEXT)}…` : line;
    })
    .join('\n');
  return text.length > MAX_OUTLINE ? null : text;
}
