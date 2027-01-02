import type { Status } from '@jh/shared';

/** Where a chip stands behind More ideas: what the chat is asked to write, or to learn. In this order. */
export const HEADINGS = { draft: 'Draft an answer', learn: 'Learn about the job' } as const;
export type Group = keyof typeof HEADINGS;

type Chip = { group: Group; ask: (company: string | null) => string };

/**
 * Every chip by its short label: the whole question it sends when pressed, and the group it stands in.
 * `company` is the job's company, or null when it has none.
 */
export const CHIPS = {
  'Am I a good fit?': { group: 'learn', ask: () => 'Am I a good fit for this role, and what is missing?' },
  'Is the pay worth it?': { group: 'learn', ask: () => 'Is the pay worth it for this role?' },
  'What to check first': { group: 'learn', ask: () => 'What should I check about this job before I apply?' },
  'Research in 5 bullets': { group: 'learn', ask: () => 'Summarise the research in 5 bullets.' },
  'Interview prep': { group: 'learn', ask: () => 'What should I know before the interview?' },
  'My best examples': { group: 'learn', ask: () => 'Which of my past projects should I talk about for this role?' },
  'Questions to ask': { group: 'learn', ask: () => 'What should I ask them in the interview?' },
  'Recruiter call': { group: 'learn', ask: () => 'What will a recruiter ask me first, and what should I say?' },
  'Pay to ask for': { group: 'learn', ask: () => 'What pay should I ask for in this role, and why?' },
  'Is the offer good?': { group: 'learn', ask: () => 'Is this offer good for this role? Ask me for the numbers you need.' },
  'Negotiate': { group: 'learn', ask: () => 'How should I negotiate this offer?' },
  'Questions before I accept': { group: 'learn', ask: () => 'What should I ask before I accept this offer?' },
  'What can I learn?': { group: 'learn', ask: () => 'What can I learn from how this application ended?' },
  'Apply again later?': { group: 'learn', ask: () => 'Would it make sense to apply to this company again?' },
  'Why this company?': { group: 'draft', ask: (c) => `Why do you want to work at ${c || 'this company'}?` },
  'Why this role?': { group: 'draft', ask: () => 'Why are you interested in this role?' },
  'Cover letter': { group: 'draft', ask: () => 'Write a cover letter for me.' },
  'Follow-up message': { group: 'draft', ask: () => 'Write a short follow-up message about my application.' },
  'Thank-you note': { group: 'draft', ask: () => 'Write a short thank-you note for after the interview.' },
  'Write my answer': { group: 'draft', ask: () => 'Write my answer to this offer. Ask me first whether I accept.' },
  'Ask for feedback': { group: 'draft', ask: () => 'Write a short message that asks them for feedback.' },
} satisfies Record<string, Chip>;

export type ChipLabel = keyof typeof CHIPS;
/** One chip as drawn: its label, its group, and the question it sends. */
export type Starter = { label: ChipLabel } & Chip;

type Row = { first: readonly ChipLabel[]; more: readonly ChipLabel[] };

/** A job not applied to yet, one snoozed, and one the app filtered: nothing has happened, so what comes first is asking. */
const DECIDE: Row = { first: ['Am I a good fit?', 'Is the pay worth it?', 'Why this company?', 'Cover letter'], more: ['Why this role?', 'Research in 5 bullets', 'What to check first'] };
/** An offer stands and the pay is talked over: negotiation is the offer's own next step, so it stands here too. */
const OFFER: Row = { first: ['Is the offer good?', 'Negotiate', 'Questions before I accept', 'Write my answer'], more: ['Is the pay worth it?', 'Research in 5 bullets'] };

/**
 * The four in front and the rest behind More ideas, by where the job stands: what is going on now or comes next.
 * A `Record<Status, Row>`, so a status this build does not know fails to compile until it is given a row.
 */
const ROWS: Record<Status, Row> = {
  initialized: DECIDE, ingested: DECIDE, snoozed: DECIDE,
  applied: { first: ['Follow-up message', 'Recruiter call', 'Pay to ask for', 'Why this company?'], more: ['Why this role?', 'Research in 5 bullets', 'Is the pay worth it?'] },
  screening: { first: ['Interview prep', 'Why this company?', 'Pay to ask for', 'Questions to ask'], more: ['Why this role?', 'Research in 5 bullets', 'My best examples', 'Thank-you note'] },
  interviewing: { first: ['Interview prep', 'My best examples', 'Questions to ask', 'Thank-you note'], more: ['Why this company?', 'Why this role?', 'Pay to ask for', 'Research in 5 bullets'] },
  offered: OFFER, negotiation: OFFER,
  done: { first: ['What can I learn?', 'Ask for feedback', 'Apply again later?', 'Research in 5 bullets'], more: [] },
};

// A Map, not the record itself: a status spelled like an Object.prototype member must not find one.
const BY_STATUS = new Map<string, Row>(Object.entries(ROWS));

/** The chips of one job's status. A status this build does not know gets the To decide row. */
export function startersOf(status: string | null | undefined): { first: Starter[]; more: Starter[] } {
  const row = (status ? BY_STATUS.get(status) : undefined) ?? DECIDE;
  const of = (labels: readonly ChipLabel[]) => labels.map((label) => ({ label, ...CHIPS[label] }));
  return { first: of(row.first), more: of(row.more) };
}

/** The rest behind More ideas, under their headings in order. A heading with no chip is not drawn. */
export function groupsOf(more: readonly Starter[]) {
  return (Object.keys(HEADINGS) as Group[])
    .map((group) => ({ group, heading: HEADINGS[group], chips: more.filter((c) => c.group === group) }))
    .filter((g) => g.chips.length > 0);
}
