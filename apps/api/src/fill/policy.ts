// What the AI may answer and be told (design §3 policy, I5, I18), pure. The page is hostile: every text here is its own.
// Runs before any AI input is built, on the page's fields and on each saved question before it may be sent. The words that
// hold a question for both fillers are in apply/held.ts.
import type { ApplyDetails, FillField, LeftWhy, SavedAnswer } from '@jh/shared';
import { clean, gate, isCut, isPay, readAll, words } from '../apply/held';
import { aimOf, classOf, isVoluntary, selfIdTopic } from '../apply/resolve';
export { clean };

/** A section that is a self-identification block, whatever its questions are called. */
const VOLUNTARY_SECTION = words(String.raw`\bself[- ]identification\b|\bdemographics?\b|\bdiversity\b|\bequal (?:employment )?opportunit(?:y|ies)\b|\beeoc?\b`);
/** Why this question is never sent to the AI and is left for the user; null: it may go on to the rules and the AI.
 * `on` (the fill switch): a voluntary question with one self-identification topic goes on too. */
export function leftWhy(f: FillField, on = false): LeftWhy | null {
  if (isCut(f)) return 'cut';
  const aim = aimOf(f);
  if (aim) return aim;
  const g = gate(f, false);
  if (g) return g;
  const c = { ...f, name: f.name && clean(f.name), label: clean(f.label), section: clean(f.section), attrs: clean(f.attrs), options: f.options.map(clean) };
  if (isVoluntary(readAll(f)) || VOLUNTARY_SECTION.test(c.section)) return on && selfIdTopic(c) ? null : 'voluntary';
  if (isPay(f)) return 'pay';
  if (classOf(c) === 'section-other') return 'other-person';
  return gate(f, true);
}

/** A saved question as a field with nothing but its words. */
const asField = (label: string, answer?: string): FillField => ({ id: '', kind: 'text', label, name: null, required: false, options: answer === undefined ? [] : [answer], value: '', stamped: false, userValue: false, formValue: '', attrs: '', placeholder: null, section: '' });

/** Whether the AI may be given this saved answer: only a question that is the user's own, plain one. */
export const mayTell = (s: SavedAnswer): boolean => !s.secret && leftWhy(asField(s.question, s.answer)) === null && classOf(asField(clean(s.question))) === 'plain';

const lower = (s: string) => clean(s).toLowerCase();
/** A link as it may be written back: no scheme, "www." or trailing slash. */
const bare = (link: string) => lower(link).replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');

/**
 * Whether what the AI wrote for a free-text field holds details it was not asked for (design §3 "Output check"); it is then
 * left. `named` is the id of the saved answer the value was taken from, which never counts. A short value: over 300
 * characters, an unnamed saved answer of 12+, or two of email, phone, link, unnamed saved answer of 8+. An essay: phone,
 * email or an unnamed saved answer of 12+.
 * This limits, it does not prove: a detail reworded or split passes.
 */
export function leaks(value: string, o: { essay: boolean; saved: SavedAnswer[]; named?: number; details: ApplyDetails }): boolean {
  const v = lower(value);
  const named = o.saved.find((s) => s.id === o.named);
  // The answer used by its name, word for word, is what was asked for, whatever else it holds.
  if (named && lower(named.answer) === v) return false;
  const told = new Set(o.saved.map((s) => lower(s.answer)));
  if (named) told.delete(lower(named.answer));
  // The last eight digits, so a country code, a trunk "0" or any separator does not matter; under seven is no phone number.
  const phone = (o.details.phone ?? '').replace(/(?:ext(?:ension|\.)?|x|#)\s*\d+\s*$/i, '').replace(/\D/g, '').slice(-8);
  const hasPhone = phone.length >= 7 && clean(value).replace(/\D/g, '').includes(phone);
  const email = lower(o.details.email ?? '');
  const hasEmail = !!email && v.includes(email);
  const links = [o.details.linkedin, o.details.website].map((l) => bare(l ?? '')).filter(Boolean);
  // A saved answer that is one of the details, or a piece of one ("LinkedIn" of the profile link), is not a second thing.
  const isDetail = (a: string) => [email, ...links].some((d) => d.includes(bare(a))) || (phone.length >= 7 && /^[+\d\s().-]+$/.test(a) && a.replace(/\D/g, '').endsWith(phone));
  const held = [...told].filter((a) => a.length >= 8 && !isDetail(a) && v.includes(a));
  const long = held.some((a) => a.length >= 12);
  if (o.essay) return hasPhone || hasEmail || long;
  // A link that is only the email's domain is the email.
  const rest = email ? v.split(email).join(' ') : v;
  return value.length > 300 || long || +hasPhone + +hasEmail + links.filter((l) => rest.includes(l)).length + held.length >= 2;
}
