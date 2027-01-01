import { describe, expect, it } from 'vitest';
import { job } from '../test/fixtures';
import { formatPlace, locate, parsePlace, replaces, type Place } from './place';

describe('place', () => {
  it.each(['', '?tab=board', '?tab=settings&section=profile', '?tab=settings&section=ai-tools&job=3', '?tab=settings&section=labs', '?tab=settings&section=skills', '?job=12', '?tab=applying&run=3', '?tab=board&job=7&chat=7', '?job=999999999999999'])('round-trips %j', (s) => {
    expect(formatPlace(parsePlace(s))).toBe(s);
  });

  it.each([
    ['?job=abc', ''], ['?job=0', ''], ['?job=-1', ''], ['?job=1e3', ''], ['?job=01', ''], ['?job=9999999999999999', ''],
    ['?tab=xyz', ''], ['?tab=inbox', ''], ['?tab=profile', ''], ['?section=apply', ''],
    ['?tab=board&section=apply', '?tab=board'],
    ['?tab=settings', '?tab=settings&section=profile'], ['?tab=settings&section=nope', '?tab=settings&section=profile'],
    // A run has its page, and the chat there is the run's; a chat alone opens its job.
    ['?chat=4&run=3', '?tab=applying&run=3&chat=4'], ['?run=3&job=2&tab=board', '?tab=applying&job=2&run=3'], ['?chat=4', '?job=4&chat=4'],
    ['tab=board', '?tab=board'], ['?tab=board&', '?tab=board'],
    // Names that are Object.prototype keys must not read as tabs.
    ['?tab=constructor', ''], ['?tab=__proto__', ''], ['?tab=toString', ''],
    // Hostile values: repeated keys take the first, encoded bytes and separators never become a place.
    ['?tab=board&tab=settings', '?tab=board'], ['?tab=%62oard', '?tab=board'], ['?job=1%0A', ''], ['?job=1 ', ''], ['?job=$1', ''], ['?job=1|2', ''], ['?job=[1]', ''], ['?job=*', ''], ['?job=-', ''], ['?tab=-board', ''], ['?tab=board%0Ajob=1', ''],
  ])('cleans %j to %j', (input, out) => {
    expect(formatPlace(parsePlace(input))).toBe(out);
  });

  it('parses ?tab=resumes and writes it back', () => {
    expect(parsePlace('?tab=resumes').tab).toBe('resumes');
    expect(formatPlace(parsePlace('?tab=resumes'))).toBe('?tab=resumes');
  });

  it('show=resume opens the job on its Resume tab, and is not written back', () => {
    expect(parsePlace('?job=7&show=resume')).toMatchObject({ job: 7, showResume: true });
    expect(formatPlace(parsePlace('?job=7&show=resume'))).toBe('?job=7');
    for (const q of ['?job=7', '?job=7&show=post', '?show=resume']) expect(parsePlace(q)).not.toHaveProperty('showResume');
  });

  it('keeps a section on the profile tab', () => {
    expect(parsePlace('?tab=settings&section=apply')).toEqual({ tab: 'profile', section: 'apply', job: null, chat: null, run: null });
  });

  it('parses to a place that already holds only what it can show', () => {
    expect(parsePlace('?tab=board&section=apply')).toEqual({ tab: 'board', section: null, job: null, chat: null, run: null });
    expect(parsePlace('?chat=4&run=3')).toEqual({ tab: 'applying', section: null, job: null, chat: 4, run: 3 });
    expect(parsePlace('?chat=4')).toEqual({ tab: 'inbox', section: null, job: 4, chat: 4, run: null });
  });

  it('formats only what a place can show', () => {
    const base: Place = { tab: 'board', section: 'apply', job: null, chat: 2, run: 3 };
    expect(formatPlace(base)).toBe('?tab=board&chat=2');
    expect(formatPlace({ ...base, tab: 'profile', section: null, chat: null })).toBe('?tab=settings&section=profile');
    expect(formatPlace({ ...base, tab: 'applying' })).toBe('?tab=applying&run=3&chat=2');
    expect(formatPlace({ tab: 'profile', section: null, job: null, chat: null, run: null })).toBe('?tab=settings&section=profile');
  });

  const P = (o: Partial<Place> = {}): Place => ({ tab: 'inbox', section: null, job: null, chat: null, run: null, ...o });
  const S = (section: Place['section'], o: Partial<Place> = {}) => P({ tab: 'profile', section, ...o });

  it.each<[string, Place]>([
    ['inbox', P()], ['board with job', P({ tab: 'board', job: 5 })], ['chat on its job', P({ job: 4, chat: 4 })], ['a run', P({ tab: 'applying', run: 3 })], ['a search and its run', P({ tab: 'searches', search: 2, srun: 7 })], ['tab, job and chat', P({ tab: 'board', job: 7, chat: 7 })],
    ...(['list', 'profile', 'scoring', 'learned', 'apply', 'integrations', 'ai-tools', 'app', 'extension', 'labs'] as const).map((x): [string, Place] => [`settings ${x}`, S(x)]),
    ['settings, section and job', S('ai-tools', { job: 3 })],
  ])('parse(format(p)) returns p: %s', (_n, p) => {
    expect(parsePlace(formatPlace(p))).toEqual(p);
  });

  it('the old Chat page is the App page', () => {
    expect(parsePlace('?tab=settings&section=chat')).toEqual(S('app'));
  });

  it('a settings place without a section comes back with the default section', () => {
    expect(parsePlace(formatPlace(S(null)))).toEqual(S('profile'));
  });

  it.each([
    ['section profile to apply', S('profile'), S('apply'), true],
    ['job 1 to 2', P({ job: 1 }), P({ job: 2 }), true],
    ['same place', P({ tab: 'board', job: 5 }), P({ tab: 'board', job: 5 }), true],
    ['job null to 1', P(), P({ job: 1 }), false],
    ['job 1 to null', P({ job: 1 }), P(), false],
    ['tab inbox to board', P(), P({ tab: 'board' }), false],
    ['tab inbox to board with job 1 to 2', P({ job: 1 }), P({ tab: 'board', job: 2 }), false],
    ['section change with job null to 1', S('profile'), S('apply', { job: 1 }), false],
    ['chat 1 to run 3', P({ chat: 1 }), P({ run: 3 }), false],
    ['chat null to 1', P(), P({ chat: 1 }), false],
    ['the chat following the job', P({ job: 1, chat: 1 }), P({ job: 2, chat: 2 }), true],
  ])('replaces: %s', (_n, a, b, want) => {
    expect(replaces(a, b)).toBe(want);
  });
});

describe('the Inbox list in the address', () => {
  it.each(['follow', 'snoozed', 'filtered', 'unread'] as const)('?list=%s round-trips', (list) => {
    const p = parsePlace(`?list=${list}`);
    expect(p.list).toBe(list);
    expect(formatPlace(p)).toBe(`?list=${list}`);
  });
  it('To decide is the default: nothing to write, and an unknown name reads as it', () => {
    expect(parsePlace('?list=decide').list).toBeUndefined();
    expect(parsePlace('?list=constructor').list).toBeUndefined();
    expect(formatPlace(parsePlace(''))).toBe('');
  });
  it('only the Inbox has a list', () => {
    expect(parsePlace('?tab=board&list=follow').list).toBeUndefined();
  });
  it.each([['#inbox-upnext', 'follow'], ['#inbox-snoozed', 'snoozed'], ['#inbox-attention', 'unread'], ['#inbox-rejected', 'filtered'], ['#inbox-rejected-dup', 'filtered'], ['#inbox-todecide', undefined], ['#x', undefined]])('the old section anchor %s lands on its list', (hash, list) => {
    expect(parsePlace('', hash).list).toBe(list);
  });
});

describe('where a followed link opens a job', () => {
  const jobs = [job(1, { followUpOn: '2000-01-01' }), job(2, { status: 'snoozed' }), job(3, { status: 'applied' }), job(4, { status: 'done' })];
  const ctx = { today: '2026-12-01', rejected: [] };
  it('the Inbox list it is in, staying in the one shown when it is there too', () => {
    expect(locate(jobs, 1, ctx, 'decide')).toEqual({ tab: 'inbox', list: 'decide' });
    expect(locate(jobs, 1, ctx, 'follow')).toEqual({ tab: 'inbox', list: 'follow' });
    expect(locate(jobs, 2, ctx, 'decide')).toEqual({ tab: 'inbox', list: 'snoozed' });
  });
  it('the Board for a job in no Inbox list, at its stage; nowhere for one that is in neither', () => {
    expect(locate(jobs, 3, ctx, 'decide')).toEqual({ tab: 'board', stage: 'applied' });
    expect(locate(jobs, 4, ctx, 'snoozed')).toEqual({ tab: 'board', stage: 'finished' });
    expect(locate([job(5, { archived: true, status: 'applied' })], 6, ctx, 'decide')).toBeNull();
    expect(locate([job(7, { applying: { runId: 1, state: 'queued' } })], 7, ctx, 'decide')).toBeNull();
  });
  it('the Board stage and Finished are in the address, only on the Board', () => {
    expect(parsePlace('?tab=board&stage=finished&job=4')).toMatchObject({ tab: 'board', stage: 'finished', job: 4 });
    expect(formatPlace(parsePlace('?tab=board&stage=offered'))).toBe('?tab=board&stage=offered');
    for (const q of ['?stage=finished', '?tab=board&stage=ingested', '?tab=board&stage=constructor', '?tab=board&stage=applied']) expect(parsePlace(q).stage).toBeUndefined();
  });
});

describe('a company in the address', () => {
  const P = (o: Partial<Place> = {}): Place => ({ tab: 'inbox', section: null, job: null, chat: null, run: null, ...o });
  it.each(['nvidia', 'société générale', '株式会社 日立製作所', 'büro 24', '100% & co = x?#', '+a+', '-dash $1|[x]*', 'two\nlines', 'x'.repeat(200)])('comes back as it was written: %s', (company) => {
    for (const p of [P({ company }), P({ company, about: true }), P({ company, job: 5 }), P({ company, job: 5, chat: 5 }), P({ company, tab: 'board', stage: 'finished', job: 5 }), P({ company, tab: 'searches', search: 2, srun: 3 }), P({ company, tab: 'activity' }), P({ company, list: 'follow' })]) {
      expect(parsePlace(formatPlace(p))).toEqual(p);
      expect(formatPlace(p)).not.toContain(' ');
    }
  });
  it.each([
    ['?company=', ''], ['?company=%20%20', ''], ['?company=%20acme%20', '?company=acme'], ['?tab=settings&section=profile&company=acme', '?tab=settings&section=profile'], ['?tab=applying&company=acme', '?tab=applying'], ['?run=3&company=acme', '?tab=applying&run=3'],
    ['?about=1', ''], ['?company=acme&about=1&job=4', '?company=acme&job=4'], ['?company=acme&about=2', '?company=acme'], ['?company=acme&chat=4', '?company=acme&job=4&chat=4'], ['?company=a&company=b', '?company=a'],
  ])('cleans %j to %j', (from, to) => expect(formatPlace(parsePlace(from))).toBe(to));
  it('neither half keeps what cannot show', () => {
    expect(formatPlace(P({ company: 'a', about: true, job: 4 }))).toBe('?company=a&job=4');
    expect(formatPlace(P({ tab: 'profile', section: 'app', company: 'a' }))).toBe('?tab=settings&section=app');
    expect(parsePlace('?company=a&about=1&job=4')).toEqual(P({ company: 'a', job: 4 }));
    expect(formatPlace(P({ about: true }))).toBe('');
    expect(parsePlace('?about=1')).toEqual(P());
    for (const q of ['?tab=settings&company=a', '?tab=applying&company=a', '?run=2&company=a', '?company=%20', '?about=1']) expect(parsePlace(q)).not.toHaveProperty('company');
  });
  it('a company coming, going or changing is a new place; another job of it is not', () => {
    const a = P({ company: 'a', job: 1 });
    expect([replaces(a, P({ company: 'a', job: 2 })), replaces(a, P({ company: 'b', job: 1 })), replaces(a, P({ job: 1 })), replaces(P({ company: 'a' }), P({ company: 'a', about: true })), replaces(a, P({ company: 'a', about: true }))]).toEqual([true, false, false, false, false]);
  });
});
