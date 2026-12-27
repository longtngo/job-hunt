import { job } from '../test/fixtures';
import { matches } from './match';
import { companyHits, companyPage, standing } from './company-page';

const ctx = { today: '2026-12-26', rejected: [], duplicates: [] };
const at = (id: number, o: Parameters<typeof job>[1] = {}) => job(id, { company: 'Acme', companyKey: 'acme', statusChangedAt: '2026-12-01T12:00:00', ...o });

const mixed = [
  at(1, { score: 5 }), at(2, { score: 9, status: 'applied' }), at(3, { status: 'applied', score: 2, followUpOn: '2026-12-20' }), at(4, { status: 'applied', score: 1, followUpOn: '2026-12-10' }),
  at(5, { status: 'snoozed', score: 5 }), at(6, { status: 'done', ended: 'rejected', statusChangedAt: '2026-12-02T12:00:00' }), at(7, { status: 'done', ended: 'passed', statusChangedAt: '2026-12-09T12:00:00', company: 'Acme Corp' }),
  at(8, { status: 'done', appMoved: true }), at(9, { status: 'initialized', score: null, applying: { runId: 1, state: 'running' } }), at(10, { status: 'done', appMoved: true }),
  job(11, { company: 'Acme', companyKey: 'acme two' }), job(12),
];

it('I1: every job once, in its section and order', () => {
  const p = companyPage(mixed, 'acme', ctx)!;
  expect(p.ids).toEqual([4, 3, 2, 5, 1, 9, 7, 6, 10, 8]);
  expect([p.open.length, p.finished.length, p.filtered.length]).toEqual([6, 2, 2]);
  expect(new Set(p.ids).size).toBe(p.ids.length);
  expect(p.name).toBe('Acme'); // job 10's, not Acme Corp of 7
  expect(companyPage(mixed, 'nobody', ctx)).toBeNull();
});

it('what a research run waits for: none while one is running, and no other kind of run', () => {
  const run = (id: number, waiting?: string, phase: { phase?: 'researching' } = { phase: 'researching' }) => at(id, { progress: { step: 3, label: 'x', ...phase, ...(waiting && { waiting }) } });
  const waits = (...jobs: ReturnType<typeof at>[]) => companyPage(jobs, 'acme', ctx)!.waiting;
  expect(waits(at(1))).toBeUndefined();
  expect(waits(run(1, 'LinkedIn', {}), run(2, 'paused'))).toBe('paused');
  expect(waits(run(1, 'paused'), run(2))).toBeUndefined();
});

it('a row says where the job stands', () => {
  const s = (o: Parameters<typeof job>[1]) => { const x = standing(at(1, o), ctx); return `${x.due ? 'Follow-up due' : ''}${x.text}`; };
  const on = '2026-11-20T12:00:00';
  expect(s({ status: 'applied', followUpOn: '2026-12-20', appliedOn: on })).toBe('Follow-up due, applied Nov 20');
  expect(s({ status: 'applied', appliedOn: on, followUpOn: '2026-12-28' })).toBe('Applied Nov 20, follow up Dec 28');
  expect(s({ status: 'screening', appliedOn: on })).toBe('Screening Dec 1, applied Nov 20');
  expect(s({})).toBe('To decide, added Dec 1');
  expect(s({ status: 'snoozed' })).toBe('Snoozed, no wake date');
  expect(s({ status: 'ingested', applying: { runId: 1, state: 'running' } })).toBe('Applying');
  expect(s({ status: 'done', ended: 'rejected', appliedOn: on })).toBe('Rejected Dec 1, applied Nov 20');
  expect(s({ status: 'done', ended: 'rejected' })).toBe('Rejected Dec 1');
  expect(s({ status: 'done', ended: 'passed', sameCopy: true })).toBe('Same job as another Dec 1');
  expect(s({ status: 'done', appMoved: true })).toBe('Filtered Dec 1');
  // A follow-up still to come ends every open row; one whose day has come is not announced on a row that is not due.
  expect(s({ followUpOn: '2026-12-28' })).toBe('To decide, added Dec 1, follow up Dec 28');
  expect(s({ status: 'snoozed', followUpOn: '2026-12-28' })).toBe('Snoozed, no wake date, follow up Dec 28');
  expect(s({ status: 'snoozed', followUpOn: '2026-12-20' })).toBe('Snoozed, no wake date');
  expect(s({ status: 'snoozed', followUpOn: '2026-12-26' })).toBe('Snoozed, no wake date');
  expect(s({ status: 'ingested', applying: { runId: 1, state: 'running' }, followUpOn: '2026-12-28', appliedOn: on })).toBe('Applying, applied Nov 20, follow up Dec 28');
  expect(s({ status: 'applied', followUpOn: '2026-12-26' })).toBe('Follow-up due, applied');
  expect(s({ status: 'screening', followUpOn: '2026-12-20', appliedOn: on })).toBe('Follow-up due, applied Nov 20');
  expect(s({ followUpOn: '2026-12-20' })).toBe('Follow-up due, to decide');
  expect(s({ status: 'initialized', followUpOn: '2026-12-20' })).toBe('Follow-up due, to decide');
  expect(s({ status: 'screening', followUpOn: '2026-12-20' })).toBe('Follow-up due, screening');
  expect(s({ status: 'snoozed', snoozeUntil: '2027-01-05T12:00:00' })).toMatch(/^Snoozed until Tue, Jan 5, /);
  expect(s({ status: 'initialized' })).toBe('To decide, added Dec 1');
});

describe('companyHits', () => {
  const two = (key: string, company: string, n = 2) => Array.from({ length: n }, (_, i) => job(i + key.charCodeAt(0) * 100, { company, companyKey: key }));
  const live = [...mixed, ...two('b', 'Bank of Acme', 3), ...two('c', 'Pacme'), ...two('d', 'J.P. Acmegan')];
  it('a word of the name starts with the text; most jobs first; one job is none', () => {
    expect(companyHits(live, 'acme', ctx).map((c) => [c.name, c.n])).toEqual([['Acme', 10], ['Bank of Acme', 3], ['J.P. Acmegan', 2]]);
    expect(companyHits(live, 'bank of', ctx).map((c) => c.name)).toEqual(['Bank of Acme']);
    expect(companyHits(live, 'co12', ctx)).toEqual([]);
    expect(companyHits(mixed, 'acme', ctx)[0].counts).toBe('10 jobs: 2 follow-up due, 1 applied, 1 snoozed, 2 in your Inbox, 1 passed, 1 rejected, 2 filtered');
  });
  it('a company named always has a job among the matches', () => {
    for (const q of ['acme', 'bank', 'j.p', 'p. a']) for (const c of companyHits(live, q, ctx)) expect(live.some((j) => j.companyKey === c.key && matches(j, q))).toBe(true);
  });
});

it('open jobs: due by date first, then best score, then the newest; closed ones newest first, then the newest job', () => {
  const p = companyPage([
    at(1), at(2, { score: 0 }), at(3, { score: 7 }), at(4, { score: 7 }), at(5, { status: 'applied', followUpOn: '2026-12-10', score: 1 }), at(6, { status: 'applied', followUpOn: '2026-12-10', score: 2 }),
    at(7, { status: 'done', ended: 'passed' }), at(8, { status: 'done', ended: 'passed' }),
  ].map((j) => (j.id === 1 ? { ...j, score: null } : j)), 'acme', ctx)!;
  expect(p.ids).toEqual([6, 5, 4, 3, 2, 1, 8, 7]);
});

it('a word starts only after something that is no part of a word, whatever the name holds', () => {
  const pair = (key: string, company: string) => [1, 2].map((i) => job(i + key.charCodeAt(0) * 100, { company, companyKey: key }));
  const hit = (company: string, q: string) => companyHits(pair('k', company), q, ctx).length === 1;
  expect([hit('cafe\u0301acme', 'acme'), hit('\u{20BB7}acme', 'acme'), hit('3acme', 'acme'), hit('pacme acme', 'acme')]).toEqual([false, false, false, true]);
  // An emoji's variation selector is a mark, and the emoji no letter.
  expect([hit('\u26a1\ufe0facme', 'acme'), hit('a\ufe0facme', 'acme')]).toEqual([true, false]);
  for (const name of ['-dash $1|[x]*', 'two\nlines', '.*', '(a']) expect([hit(name, name), hit('plain name', name)]).toEqual([true, false]);
  expect(companyHits([...pair('b', 'Acme B'), ...pair('a', 'Acme A')], 'acme', ctx).map((c) => c.name)).toEqual(['Acme A', 'Acme B']);
});

it('the newest job names the company, only a follow-up that is due goes first, and the latest end is the first closed', () => {
  const p = companyPage([at(2, { company: 'Mid', score: 5 }), at(3, { company: 'New', score: 1, followUpOn: '2026-12-28' }), at(1, { company: 'Old', status: 'done', ended: 'passed' }), at(0, { status: 'done', sameCopy: true, statusChangedAt: '2026-12-09T12:00:00' })], 'acme', ctx)!;
  expect([p.name, p.ids]).toEqual(['New', [2, 3, 0, 1]]);
});

it('counts a copy as the same job, names the biggest company first, and no company for jobs without a key', () => {
  const three = [1, 2, 3].map((i) => job(i + 900, { company: 'Acme Z', companyKey: 'z', status: 'done', ...(i === 1 ? { sameCopy: true } : { ended: 'passed' }) }));
  const keyless = [1, 2].map((i) => job(i + 800, { company: 'Acme Keyless' }));
  const hits = companyHits([job(1, { company: 'Acme A', companyKey: 'a' }), job(2, { company: 'Acme A', companyKey: 'a' }), ...three, ...keyless], 'acme', ctx);
  expect(hits.map((c) => [c.name, c.n])).toEqual([['Acme Z', 3], ['Acme A', 2]]);
  expect(hits[0].counts).toBe('3 jobs: 2 passed, 1 same job');
});
