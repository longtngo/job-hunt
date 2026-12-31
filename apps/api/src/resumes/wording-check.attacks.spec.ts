import { describe, expect, it } from 'vitest';
import { emptyCareer, type Career, type Job, type Line, type ResumeDoc } from '@jh/shared';
import { buildContext, checkChange } from './wording-check';

// Only the attacks wording-check.spec.ts does not already pin.
const mins = 'Cut deploys from 40 to 12 minutes';
const line: Line = { id: 'mins', source: 'resume', status: 'in', src: mins, text: mins };
const job = (id: string, title: string, employer: string, dates: string, lines: Line[]): Job => ({
  id, source: 'resume', status: 'in', onResume: 'yes', picks: {}, skills: [], lines,
  heads: { resume: { title, employer, place: 'Testville', dates } },
});
const career: Career = {
  ...emptyCareer(),
  jobs: [
    job('j1', 'Senior Engineer', 'Northwind Labs', 'Jan 2020 - Present', [line]),
    job('j2', 'Staff Engineer', 'Contoso', 'Mar 2016 - Dec 2019', []),
  ],
};
const doc: ResumeDoc = { v: 1, sections: [{ title: 'ALL', blocks: [{ kind: 'bullet', text: mins, runs: [], ids: ['mins'] }] }] };
const ctx = buildContext(doc, career, [], []);

const check = (text: string, typed: boolean, old = mins) =>
  checkChange(ctx, { lineId: 'mins', job: null, old, text, spellings: ['automated testing'], typed, others: new Set() });
const ask = (...words: string[]) => ({ ask: words.length ? words : null });

describe('Check attack battery', () => {
  it("another job's employer, in lower case, is a head", () => {
    const text = `${mins} with automated testing at contoso`;
    expect(check(text, false)).toEqual({ drop: 'adds a date, title or employer' });
  });
  it('an added figure is dropped, with the old ones kept', () =>
    expect(check(`${mins} with automated testing, leading 5 engineers`, false)).toEqual({ drop: 'numbers changed' }));
  it('every new quantity word is asked, not only the first', () =>
    expect(check(`${mins} with automated testing, shipping twice as fast for twelve teams`, false)).toEqual(ask('twice', 'twelve')));
  it('a capital opening a second sentence is asked', () =>
    expect(check(`${mins}. Nomad clusters with automated testing`, false)).toEqual(ask('Nomad')));
  // Not a "40 to 12" pair, which reads as one figure: the same two figures, each now on the other's word.
  it('typed figures that trade places are asked', () =>
    expect(check('Ran 12 services and 40 queues', true, 'Ran 40 services and 12 queues')).toEqual(ask('12', '40')));
  // Known limit: Check reads names, figures and heads, not what a verb claims.
  it('known limit: a flipped verb passes', () => {
    const text = 'Raised deploys from 40 to 12 minutes with automated testing';
    expect(check(text, false)).toEqual(ask());
    expect(check(text, true)).toEqual(ask());
  });
});
