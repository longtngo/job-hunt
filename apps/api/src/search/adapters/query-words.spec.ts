import { describe, expect, it } from 'vitest';
import { titleMatcher } from './query-words';

const own = (queries: string[]) => titleMatcher({ queries, ownQuery: 'x', titles: '' });

describe('titleMatcher', () => {
  it('keeps titles sharing a whole word with the queries', () => {
    const m = own(['Staff Software Engineer TypeScript remote US']);
    expect(m('Staff Backend Engineer')).toBe(true);
    expect(m('Accountant')).toBe(false);
  });

  it('matches across a hyphen', () => {
    expect(own(['frontend'])('Front-end Developer')).toBe(true);
  });

  it('keeps non-ASCII words whole', () => {
    const dev = own(['Développeur logiciel']);
    expect(dev('Développeur Backend')).toBe(true);
    expect(dev('Responsable R&D')).toBe(false);
    const ing = own(['Ingénieur']);
    expect(ing('Ingénieur DevOps')).toBe(true);
    expect(ing('Ingenieur DevOps')).toBe(false);
    expect(ing('ING Analyst')).toBe(false);
  });

  it('no usable query word matches every title', () => {
    expect(own(['remote us'])('Anything')).toBe(true);
  });

  it('drops STOP parts before joining a hyphenated word', () => {
    expect(own(['remote-us'])('Anything')).toBe(true);
    const m = own(['remote-us engineer']);
    expect(m('Remoteus Analyst')).toBe(false);
    expect(m('Engineer')).toBe(true);
  });

  it('without an own query only the titles are role words', () => {
    const m = titleMatcher({ queries: ['Designer'], titles: 'Engineer' });
    expect(m('Engineer II')).toBe(true);
    expect(m('Designer')).toBe(false);
  });
});
