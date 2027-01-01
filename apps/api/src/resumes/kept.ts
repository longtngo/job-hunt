import { ResumeDoc, WordingDraft } from '@jh/shared';
import { z } from 'zod';
import { storedObject } from '../stored-json';
import { render, type Contact, type Rendered } from './print';

/** What a copy of a job's resume keeps beside its words (backlog 248). */
export const Kept = z.object({
  draft: WordingDraft,
  ids: z.record(z.string(), z.string()),
  contact: z.object({ name: z.string(), city: z.string(), reach: z.string() }),
  gaps: z.array(z.object({ changeId: z.string(), section: z.number(), index: z.number() })),
});

/** The stored text of a resume, which every AI consumer reads: one printed line per line. `Rendered.text` is the check's. */
export const plain = (r: Rendered) => r.lines.map((l) => l.text).join('\n');

/** The header a general copy printed under, which its row has only in its text (`plain`): name, city, reach, above the first section. */
export const headerIn = (text: string | null, doc: ResumeDoc) => {
  const lines = text?.split('\n') ?? [];
  const end = lines.indexOf(doc.sections[0]?.title);
  if (end < 1) return undefined;
  const [name, ...rest] = lines.slice(0, end);
  return { name, city: rest.slice(0, -1).join(' • '), reach: rest.at(-1) ?? '' };
};

/** `render` puts "phone • email" together again the same, whichever of the two there is. */
const contactOf = ({ name, city, reach }: Rendered['contact']): Contact => {
  const at = reach.lastIndexOf(' • ');
  const [phone, email] = at < 0 ? (reach.includes('@') ? ['', reach] : [reach, '']) : [reach.slice(0, at), reach.slice(at + 3)];
  return { fullName: name, city, phone, email };
};

/** A kept copy printed again from its words alone (backlog 251); null when they do not give the text it was kept with.
 * `draftJson`: a job's own; a copy of the general resume has none. */
export function rebuilt(docJson: string | null, draftJson: string | null, text: string | null): { doc: ResumeDoc; rendered: Rendered } | null {
  const doc = ResumeDoc.safeParse(storedObject(docJson)).data;
  if (!doc) return null;
  const contact = Kept.safeParse(storedObject(draftJson)).data?.contact ?? headerIn(text, doc);
  if (!contact) return null;
  const rendered = render(doc, contactOf(contact));
  return plain(rendered) === text ? { doc, rendered } : null;
}
