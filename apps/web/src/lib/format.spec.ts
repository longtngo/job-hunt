import { dateTime, linkLabel, plural, shortDate } from './format';

describe('format', () => {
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
});
