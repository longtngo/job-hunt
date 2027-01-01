import { describe, expect, it } from 'vitest';
import { companyKey, type HistoryItem, type JobRef } from '@jh/shared';
import { beforeYouFill, likelyOf, picksOf, standingWord } from './picks';

let n = 100;
const ref = (title: string, company: string | null, o: Partial<JobRef> = {}) => {
  const r = { id: n--, title, company, companySource: 'post', via: [], url: 'https://www.linkedin.com/jobs/view/1', status: 'ingested', archived: false, history: [], ...o } as JobRef;
  return { ref: r, key: company ? companyKey(company) : null };
};
const dsp = ref('Staff Software Engineer, DSP - Full Stack (R1234)', 'Harbor AI');
const gov = ref('Staff Engineer, AI Policy & Tools', 'Harbor AI');
const arch = ref('Senior Staff Engineer, System Architect - DSP & Fleet Management', 'Harbor');
const home = ref('AI Platform Engineer', 'AHS American Home Harbor Corp');
const other = ref('Staff Software Engineer, DSP - Full Stack (R1234)', 'Toast');
const all = [home, other, gov, arch, dsp];
const PAGE = { title: 'Staff Software Engineer, DSP - Full Stack (R1234) @ Harbor AI', board: 'harbor' };
const ids = (p: { id: number }[]) => p.map((x) => x.id);

describe('the jobs to pick from', () => {
  it('the page\'s company first, by its board or its name, closest title first; then the rest as they came', () => {
    const p = picksOf(all, PAGE);
    expect([ids(p.near), ids(p.rest), p.company]).toEqual([ids([dsp.ref, arch.ref, gov.ref]), ids([home.ref, other.ref]), 'Harbor AI']);
    expect(ids(picksOf(all, { ...PAGE, board: null }).near)).toEqual(ids([dsp.ref, arch.ref, gov.ref]));
    expect(ids(picksOf(all, { title: null, board: 'harbor' }).near)).toHaveLength(3);
  });

  it('a company with none of your jobs is named from the page\'s title, where the site writes it', () => {
    const named = (title: string | null) => { const p = picksOf(all, { title, board: 'nobody' }); return [p.company, p.near.length, p.rest.length]; };
    expect(named('Engineer @ Acme Corp')).toEqual(['Acme Corp', 0, 5]);
    expect(named('Job Application for Engineer at Acme Corp')).toEqual(['Acme Corp', 0, 5]);
    expect(named('Careers')).toEqual([null, 0, 5]);
    expect(named(null)).toEqual([null, 0, 5]);
  });

  it('for a job of yours: its own company by its key', () => {
    expect(ids(picksOf(all.filter((x) => x !== dsp), { title: dsp.ref.title, key: dsp.key }).near)).toEqual([gov.ref.id]);
    expect(picksOf(all, { title: 'x', key: null }).near).toEqual([]);
  });
});

describe('the one job the page may be', () => {
  it.each([
    ['its title and company', all, PAGE, dsp],
    ['a shorter title of the same company is not it', [ref('Software Engineer', 'Harbor AI')], PAGE, null],
    ['the same title at another company is not it', [other], PAGE, null],
    ['two are a question for the list', [dsp, ref('Staff Software Engineer, DSP - Full Stack (R1234)', 'Harbor AI')], PAGE, null],
    ['no title', all, { title: null, board: 'harbor' }, null],
  ])('%s', (_l, jobs, about, want) => expect(likelyOf(jobs, about)).toBe(want?.ref ?? null));
});

describe('where a job stands', () => {
  const at = '2026-12-16T12:00:00Z';
  const h = (o: Partial<HistoryItem>) => [{ kind: 'done', at, ...o } as HistoryItem];
  it.each<[string, Partial<JobRef>, string | undefined]>([
    ['To decide', {}, undefined],
    ['Applied Dec 16', { status: 'applied', history: h({ kind: 'applied' }) }, 'You applied to this job Dec 16.'],
    ['Screening', { status: 'screening', history: h({ kind: 'applied' }) }, 'You applied to this job Dec 16.'],
    ['Passed Dec 16', { status: 'done', history: h({ ended: 'passed' }) }, undefined],
    ['Filtered Dec 16', { status: 'done', history: h({}) }, undefined],
    ['Rejected Dec 16', { status: 'done', history: [...h({ kind: 'applied' }), ...h({ ended: 'rejected' })] }, 'You applied to this job Dec 16.'],
    ['Post closed Dec 16', { status: 'done', history: h({ closed: true }) }, 'Its first post closed Dec 16.'],
    ['Archived Dec 16', { archived: true, history: h({ kind: 'archived' }) }, undefined],
  ])('%s', (word, o, line) => {
    const { ref: r } = ref('T', 'C', o);
    expect([standingWord(r), beforeYouFill(r)]).toEqual([word, line]);
  });
});
