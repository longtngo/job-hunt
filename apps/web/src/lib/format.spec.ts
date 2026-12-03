import { companyLabel, count, dateTime, formatMessageTime, jobInSentence, linkLabel, plural, shortDate } from './format';

describe('format', () => {
  it('count groups thousands, so every file count reads alike', () => {
    expect(count(41938)).toBe((41938).toLocaleString());
    expect(count(41938)).toMatch(/^41\D938$/);
    expect(count(7)).toBe('7');
  });

  it('plural counts with the word', () => {
    expect(plural(0, 'job')).toBe('0 jobs');
    expect(plural(1, 'job')).toBe('1 job');
    expect(plural(2, 'job')).toBe('2 jobs');
  });

  it('shortDate is month and day; dateTime adds the time', () => {
    const iso = '2026-11-24T13:05:00.000Z';
    expect(shortDate(iso)).toBe(new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
    expect(dateTime(iso)).toBe(new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
    expect(dateTime(iso)).not.toBe(shortDate(iso));
  });

  it.each([
    ['https://www.acme.example/jobs/42/?ref=x#top', 'acme.example/jobs/42'],
    ['https://acme.example/', 'acme.example'],
    ['https://acme.example', 'acme.example'],
    ['http://jobs.acme.example:8080/a/b', 'jobs.acme.example:8080/a/b'],
    ['not a url', 'not a url'],
  ])('linkLabel %s', (url, want) => {
    expect(linkLabel(url)).toBe(want);
  });

  it('jobInSentence: a direct post with no posters whose search found no client keeps its label, never "the  post"', () => {
    const j = { company: 'Client not named', companySource: 'notNamed' as const, via: [], url: 'https://acme.com/j/1' };
    expect(jobInSentence(j)).toBe(companyLabel(j));
    expect(jobInSentence(j)).toBe('Client not named');
    expect(jobInSentence(j, true)).toBe('Client not named');
  });
});

describe('formatMessageTime', () => {
  const now = new Date(2026, 11, 2, 9, 50).getTime();
  const at = (...a: [number, number, number, number, number, number?]) => new Date(...a).toISOString();
  it('is the time today, yesterday at the time, then a short date', () => {
    expect(formatMessageTime(at(2026, 11, 2, 9, 41), now)).toBe('9:41 AM');
    expect(formatMessageTime(at(2026, 11, 1, 16, 12), now)).toBe('yesterday at 4:12 PM');
    expect(formatMessageTime(at(2026, 11, 1, 23, 59, 59), now)).toBe('yesterday at 11:59 PM');
    expect(formatMessageTime(at(2026, 10, 30, 16, 12), now)).toBe('11/30 4:12 PM');
    expect(formatMessageTime(at(2025, 10, 30, 16, 12), now)).toBe('11/30/2025 4:12 PM');
  });
});
