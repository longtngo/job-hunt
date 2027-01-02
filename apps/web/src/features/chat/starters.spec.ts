import { STATUSES } from '@jh/shared';
import { CHIPS, groupsOf, startersOf, type ChipLabel } from './starters';

/** The four in front and the rest, by the job's status, in the order they are drawn. */
const DECIDE = { first: ['Am I a good fit?', 'Is the pay worth it?', 'Why this company?', 'Cover letter'], more: ['Why this role?', 'Research in 5 bullets', 'What to check first'] };
const OFFER = { first: ['Is the offer good?', 'Negotiate', 'Questions before I accept', 'Write my answer'], more: ['Is the pay worth it?', 'Research in 5 bullets'] };
const TABLE: [string | null | undefined, string[], string[]][] = [
  ['initialized', DECIDE.first, DECIDE.more],
  ['ingested', DECIDE.first, DECIDE.more],
  ['snoozed', DECIDE.first, DECIDE.more],
  ['applied', ['Follow-up message', 'Recruiter call', 'Pay to ask for', 'Why this company?'], ['Why this role?', 'Research in 5 bullets', 'Is the pay worth it?']],
  ['screening', ['Interview prep', 'Why this company?', 'Pay to ask for', 'Questions to ask'], ['Why this role?', 'Research in 5 bullets', 'My best examples', 'Thank-you note']],
  ['interviewing', ['Interview prep', 'My best examples', 'Questions to ask', 'Thank-you note'], ['Why this company?', 'Why this role?', 'Pay to ask for', 'Research in 5 bullets']],
  ['offered', OFFER.first, OFFER.more],
  // Negotiation is the offer's own next step, so it stands with Offered.
  ['negotiation', OFFER.first, OFFER.more],
  ['done', ['What can I learn?', 'Ask for feedback', 'Apply again later?', 'Research in 5 bullets'], []],
  // A status this build does not know gets the To decide row.
  ['a status from a newer API', DECIDE.first, DECIDE.more],
  ['constructor', DECIDE.first, DECIDE.more],
  [null, DECIDE.first, DECIDE.more],
  [undefined, DECIDE.first, DECIDE.more],
];

it.each(TABLE)('the starters for %s, in order', (status, first, more) => {
  const s = startersOf(status);
  expect(s.first.map((c) => c.label)).toEqual(first);
  expect(s.more.map((c) => c.label)).toEqual(more);
});

it('the table names every status the build knows, and four chips stand in front of each', () => {
  const named = TABLE.map((r) => r[0]).filter((s): s is string => typeof s === 'string' && (STATUSES as readonly string[]).includes(s));
  expect(named.sort()).toEqual([...STATUSES].sort());
  for (const [status] of TABLE) expect(startersOf(status).first).toHaveLength(4);
});

/** Every chip's question, word for word, as the brief lists them. */
const QUESTIONS: [ChipLabel, string][] = [
  ['Am I a good fit?', 'Am I a good fit for this role, and what is missing?'],
  ['Is the pay worth it?', 'Is the pay worth it for this role?'],
  ['What to check first', 'What should I check about this job before I apply?'],
  ['Research in 5 bullets', 'Summarise the research in 5 bullets.'],
  ['Interview prep', 'What should I know before the interview?'],
  ['My best examples', 'Which of my past projects should I talk about for this role?'],
  ['Questions to ask', 'What should I ask them in the interview?'],
  ['Recruiter call', 'What will a recruiter ask me first, and what should I say?'],
  ['Pay to ask for', 'What pay should I ask for in this role, and why?'],
  ['Is the offer good?', 'Is this offer good for this role? Ask me for the numbers you need.'],
  ['Negotiate', 'How should I negotiate this offer?'],
  ['Questions before I accept', 'What should I ask before I accept this offer?'],
  ['What can I learn?', 'What can I learn from how this application ended?'],
  ['Apply again later?', 'Would it make sense to apply to this company again?'],
  ['Why this company?', 'Why do you want to work at Acme Co?'],
  ['Why this role?', 'Why are you interested in this role?'],
  ['Cover letter', 'Write a cover letter for me.'],
  ['Follow-up message', 'Write a short follow-up message about my application.'],
  ['Thank-you note', 'Write a short thank-you note for after the interview.'],
  ['Write my answer', 'Write my answer to this offer. Ask me first whether I accept.'],
  ['Ask for feedback', 'Write a short message that asks them for feedback.'],
];

it.each(QUESTIONS)('"%s" sends its question word for word', (label, question) => {
  expect(CHIPS[label].ask('Acme Co')).toBe(question);
});

it('every chip has its question in the table, and every group is a heading', () => {
  expect(Object.keys(CHIPS).sort()).toEqual(QUESTIONS.map((q) => q[0]).sort());
  for (const c of Object.values(CHIPS)) expect(['draft', 'learn']).toContain(c.group);
});

it('a job with no company: the question says "this company"', () => {
  expect(CHIPS['Why this company?'].ask(null)).toBe('Why do you want to work at this company?');
  expect(CHIPS['Why this company?'].ask('')).toBe('Why do you want to work at this company?');
});

/** Where a chip stands, over every status the build knows. */
const where = (label: ChipLabel) => STATUSES.filter((s) => startersOf(s).first.concat(startersOf(s).more).some((c) => c.label === label));

it('Cover letter stands in no status but To decide', () => {
  expect(where('Cover letter')).toEqual(['initialized', 'ingested', 'snoozed']);
});

it('Interview prep stands in none but Screening and Interviewing', () => {
  expect(where('Interview prep')).toEqual(['screening', 'interviewing']);
});

it('the rest stand under their headings, Draft first; a heading with no chip is not drawn', () => {
  const g = groupsOf(startersOf('screening').more);
  expect(g.map((x) => x.heading)).toEqual(['Draft an answer', 'Learn about the job']);
  expect(g.map((x) => x.chips.map((c) => c.label))).toEqual([['Why this role?', 'Thank-you note'], ['Research in 5 bullets', 'My best examples']]);
});

it('a job that is finished has nothing behind More ideas, so no heading is drawn', () => {
  expect(startersOf('done').more).toEqual([]);
  expect(groupsOf(startersOf('done').more)).toEqual([]);
});

it('every chip the table knows is drawn by some status, and nothing else is drawn', () => {
  const drawn = [...STATUSES, 'not a status', null].flatMap((s) => startersOf(s).first.concat(startersOf(s).more).map((c) => c.label));
  expect([...new Set(drawn)].sort()).toEqual(Object.keys(CHIPS).sort());
});