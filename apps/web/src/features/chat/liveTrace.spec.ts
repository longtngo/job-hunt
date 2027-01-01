import type { ReasonCode, ToolCall } from '@jh/shared';
import { applyEvent, detailOf, noteOf, reasonOf, summaryOf, verbOf, type LiveTrace } from './liveTrace';

const NAMES: Record<string, string> = { reports: 'Reports', web: 'Web search', s3: 'GitHub' };
const call = (source: string, tool: string, status: ToolCall['status'], code?: string, o: Partial<ToolCall> = {}): ToolCall => ({
  id: Math.random().toString(36), source, sourceName: NAMES[source] ?? source, tool, arg: 'x', status, ms: 400,
  ...(code ? { reason: { code: code as ReasonCode } } : {}), ...o,
});
const fail = (source: string, code: string, tool = source === 'web' ? 'search' : 'read') => call(source, tool, 'failed', code);
const deny = (source: string, code: string) => call(source, 'read', 'denied', code);
const stop = (source: string) => call(source, 'read', 'failed', 'stopped');

describe('verbOf', () => {
  it('reads each tool by status, and an unknown tool by its source name', () => {
    expect(verbOf(call('reports', 'search', 'running'))).toBe('Searching your context folders for');
    expect(verbOf(call('reports', 'read', 'done'))).toBe('Read');
    expect(verbOf(call('web', 'search', 'failed'))).toBe('Failed to search the web for');
    expect(verbOf(call('reports', 'read', 'denied'))).toBe("Didn't read");
    expect(verbOf(call('s3', 'list_issues', 'done'))).toBe('GitHub · list_issues');
    expect(verbOf(call('s3', 'list_issues', 'failed'))).toBe('GitHub · list_issues failed');
    expect(verbOf(call('s3', 'list_issues', 'denied'))).toBe('GitHub · list_issues not allowed');
  });
});

describe('a stopped call', () => {
  it('keeps its running verb', () => {
    const c = call('reports', 'read', 'failed', 'stopped', { arg: 'runbooks/x.md' });
    expect(verbOf(c)).toBe('Reading');
    expect(summaryOf([c, call('reports', 'read', 'failed', 'stopped', { arg: 'runbooks/y.md' })])).toMatchObject({ label: 'Reading runbooks/x.md', trailing: 'Stopped.', failed: false });
  });
});

describe('reasonOf', () => {
  const r = (code: string, extra: object = {}) => reasonOf(call('reports', 'read', 'failed', undefined, { reason: { code: code as ReasonCode, ...extra } }));
  it('words every code', () => {
    expect(r('timeout', { n: 30 })).toBe('Your context folders gave no answer in 30 s.');
    expect(r('closed')).toBe('Your context folders stopped.');
    expect(r('error')).toBe('Your context folders returned an error.');
    expect(r('timeout')).toBe('Your context folders gave no answer.');
    expect(r('budget')).toBe('Your context folders returned an error.');
    expect(r('zzz')).toBe('Your context folders returned an error.');
    expect(r('breaker', { trip: { code: 'timeout', n: 30 } })).toBe('Your context folders gave no answer in 30 s.');
    expect(r('breaker', { trip: { code: 'closed' } })).toBe('Your context folders stopped.');
    expect(r('breaker')).toBe('Your context folders returned an error.');
    expect(r('not-found')).toBe('Not in your context folders.');
    expect(r('bad-range')).toBe('That part of the file does not exist.');
    expect(r('refused')).toBeNull();
    expect(r('web-error')).toBe('The web search returned an error.');
    expect(reasonOf(fail('web', 'error'))).toBe('The web search returned an error.');
    expect(r('budget', { n: 8 })).toBe('8 lookups is the most for one answer. Ask a narrower question to look further.');
    expect(r('permission')).toBeNull();
    expect(r('stopped')).toBe('Stopped.');
    expect(r('answer-timeout')).toBe('The answer ran out of time.');
    expect(r('stream-error')).toBe("Couldn't get an answer.");
  });
  it('words a web call that timed out, closed or ran out of budget as the web search error', () => {
    const web = 'The web search returned an error.';
    expect(reasonOf(call('web', 'search', 'failed', undefined, { reason: { code: 'timeout', n: 30 } }))).toBe(web);
    expect(reasonOf(fail('web', 'closed'))).toBe(web);
    expect(reasonOf(fail('web', 'budget'))).toBe(web);
  });
  it('is null for a call without a reason', () => expect(reasonOf(call('reports', 'read', 'done'))).toBeNull());
});

describe('noteOf', () => {
  const none: { key: string; name: string }[] = [];
  const read = (code: string, n?: number) => call('reports', 'read', 'failed', undefined, { arg: 'reports/runbooks/long-running-processes.md', reason: { code: code as ReasonCode, n } });
  it('names a server that did not start', () => {
    expect(noteOf({ calls: [], down: [{ key: 'reports', name: 'Reports' }] })).toBe('Your context folders were not available, so this answer uses the job post, the research and your resume.');
    expect(noteOf({ calls: [], down: [{ key: 's3', name: 'GitHub' }] })).toBe('GitHub was not available (the server did not start), so this answer uses the rest.');
  });
  it('names one unreadable file, and does not count breaker reads', () => {
    const one = 'One file in reports/runbooks could not be read (it gave no answer in 30 s), so this answer may miss what it says.';
    expect(noteOf({ calls: [read('timeout', 30)], down: none })).toBe(one);
    expect(noteOf({ calls: [read('timeout', 30), read('breaker'), read('breaker')], down: none })).toBe(one);
    expect(noteOf({ calls: [read('closed')], down: none })).toContain('(it stopped)');
    expect(noteOf({ calls: [read('error')], down: none })).toContain('(it returned an error)');
  });
  it('counts lookups', () => {
    expect(noteOf({ calls: [fail('web', 'web-error')], down: none })).toBe('1 lookup failed, so this answer may miss what it found.');
    expect(noteOf({ calls: [fail('reports', 'timeout'), fail('web', 'closed')], down: none })).toBe('2 lookups failed, so this answer may miss what they found.');
  });
  it.each([deny('reports', 'permission'), deny('reports', 'budget'), fail('reports', 'not-found'), fail('reports', 'bad-range'), fail('reports', 'refused'), fail('reports', 'stopped'), fail('reports', 'answer-timeout'), fail('reports', 'stream-error')])(
    'is null for $reason.code alone',
    (c) => expect(noteOf({ calls: [c], down: none })).toBeNull(),
  );
});

describe('summaryOf with no call done', () => {
  const arms: [string, ToolCall[], string][] = [
    ['reports not-found x2', [fail('reports', 'not-found'), fail('reports', 'not-found')], 'Tried your context folders · 2 failed ✕'],
    ['reports timeout + permission', [fail('reports', 'timeout'), deny('reports', 'permission')], "Couldn't reach your context folders · 1 failed ✕"],
    ['reports answer-timeout x2', [fail('reports', 'answer-timeout'), fail('reports', 'answer-timeout')], 'Tried your context folders · 2 failed ✕'],
    ['reports refused x2', [fail('reports', 'refused'), fail('reports', 'refused')], 'Tried your context folders · 2 failed ✕'],
    ['reports breaker + permission', [fail('reports', 'breaker'), deny('reports', 'permission')], "Couldn't reach your context folders · 1 failed ✕"],
    ['web timeout + error', [fail('web', 'timeout'), fail('web', 'error')], "Couldn't search the web · 2 failed ✕"],
    ['GitHub closed x2', [fail('s3', 'closed'), fail('s3', 'closed')], "Couldn't reach GitHub · 2 failed ✕"],
    ['reports timeout + web not-found', [fail('reports', 'timeout'), fail('web', 'not-found')], "Couldn't reach your context folders · 1 failed ✕"],
    ['reports timeout + web web-error', [fail('reports', 'timeout'), fail('web', 'web-error')], "Couldn't reach your context folders or the web · 2 failed ✕"],
    ['reports not-found + web refused', [fail('reports', 'not-found'), fail('web', 'refused')], 'Tried your context folders and a web search · 2 failed ✕'],
    ['three sources', [fail('reports', 'timeout'), fail('s3', 'closed'), fail('web', 'web-error')], "Couldn't reach your context folders, GitHub or the web · 3 failed ✕"],
    ['web alone, no server failure', [fail('web', 'refused')], 'Tried a web search · 1 failed ✕'],
    ['stopped never counts', [fail('reports', 'timeout'), stop('reports')], "Couldn't reach your context folders · 1 failed ✕"],
    ['two unknown tools both denied', [call('other', 'alpha', 'denied', 'permission', { sourceName: 'alpha' }), call('other', 'beta', 'denied', 'permission', { sourceName: 'beta' })], 'Tried alpha and beta · 2 failed ✕'],
    ['two unknown tools both errored', [call('other', 'alpha', 'failed', 'timeout', { sourceName: 'alpha' }), call('other', 'beta', 'failed', 'timeout', { sourceName: 'beta' })], "Couldn't reach alpha or beta · 2 failed ✕"],
  ];
  it.each(arms)('%s', (_n, calls, label) => {
    const s = summaryOf(calls);
    expect(s.label).toBe(label);
    expect(s.failed).toBe(true);
    expect(s.trailing).toBe('');
  });
  it('a running call is never failed or tried', () => {
    const two = summaryOf([call('reports', 'read', 'running'), call('web', 'search', 'running')]);
    expect(two.label).not.toMatch(/failed|Tried|Couldn't/);
    expect(two).toMatchObject({ failed: false });
    expect(summaryOf([call('reports', 'read', 'running'), fail('web', 'timeout')])).toMatchObject({ label: "Couldn't search the web · 1 failed ✕", failed: true });
  });
  it('all stopped: the stopped row, no count', () => {
    const s = summaryOf([stop('reports'), stop('reports')]);
    expect(s).toMatchObject({ trailing: 'Stopped.', failed: false });
    expect(s.label).not.toMatch(/failed/);
  });
});

describe('summaryOf with a done call', () => {
  const done = (tool: string, ms: number, source = 'reports', folders?: string[]) => call(source, tool, 'done', undefined, { ms, result: { text: 't', folders } });
  const BOTH = [done('search', 340, 'reports', ['atlas']), done('search', 300, 'reports', ['atlas', 'runbooks']), done('read', 120), done('read', 110), done('search', 1900, 'web')];
  it('counts the done calls and sums the time', () => {
    expect(summaryOf(BOTH)).toEqual({ label: 'Searched your context folders twice, read 2 files, and searched the web once', folders: ['atlas', 'runbooks'], trailing: '2.8 s', failed: false });
  });
  it('an unknown tool is counted once per server, whatever its tool names', () => {
    const g = (tool: string) => done(tool, 100, 's3');
    expect(summaryOf([g('list_issues'), g('get_issue'), g('get_issue')]).label).toBe('Used GitHub 3 times');
  });
  it('calls from a tool the server did not list are counted per tool, never merged', () => {
    const o = (tool: string) => call('other', tool, 'done', undefined, { ms: 100, sourceName: tool, result: { text: 't' } });
    expect(summaryOf([o('alpha'), o('beta'), o('beta')]).label).toBe('Used alpha once and used beta twice');
  });
  it('joins two clauses with and', () => expect(summaryOf([done('search', 100), done('read', 100)]).label).toBe('Searched your context folders once and read 1 file'));
  it('counts failed calls but not stopped ones', () => {
    expect(summaryOf([...BOTH, fail('reports', 'timeout'), stop('reports')])).toMatchObject({ trailing: '1 failed ✕', failed: true });
  });
  it('shows the time when only a stopped call failed', () => {
    expect(summaryOf([...BOTH, stop('reports')])).toMatchObject({ trailing: '3.2 s', failed: false });
  });
  it('says stopped at the budget', () => {
    expect(summaryOf([...BOTH, deny('reports', 'budget')]).trailing).toBe('stopped at 8');
  });
  it('uses the source name for an unknown tool', () => {
    expect(summaryOf([call('s3', 'list_issues', 'done')]).label).toBe('Used GitHub once');
  });
});

describe('detailOf', () => {
  it('lists source, kind, tool, time, then the result', () => {
    expect(detailOf(call('reports', 'search', 'done', undefined, { ms: 340, result: { text: '5 matches', folders: ['atlas', 'runbooks'] } }))).toEqual(['Context folders · Read-only · tool search · 0.3 s', '5 matches in atlas, runbooks']);
    expect(detailOf(call('web', 'search', 'done', undefined, { ms: 1900, result: { text: '6 results' } }))).toEqual(['Web search · Built in · tool search · 1.9 s', '6 results']);
  });
  it('omits the time of a denied call and adds a failure reason', () => {
    expect(detailOf(call('reports', 'read', 'denied', 'permission'))).toEqual(['Context folders · Read-only · tool read']);
    expect(detailOf(call('reports', 'read', 'denied', undefined, { reason: { code: 'budget', n: 8 } }))).toEqual(['Context folders · Read-only · tool read', '8 lookups is the most for one answer. Ask a narrower question to look further.']);
    expect(detailOf(call('reports', 'read', 'failed', 'closed'))).toEqual(['Context folders · Read-only · tool read · 0.4 s', 'Your context folders stopped.']);
  });
});

describe('applyEvent', () => {
  it('upserts a call by id in first-seen order, appends text and down', () => {
    const a = call('reports', 'read', 'running', undefined, { id: 'a' });
    const b = call('web', 'search', 'running', undefined, { id: 'b' });
    let l = applyEvent<LiveTrace>({ text: '', calls: [], down: [] }, { type: 'call', call: a });
    l = applyEvent(l, { type: 'call', call: b });
    l = applyEvent(l, { type: 'call', call: { ...a, status: 'done' } });
    l = applyEvent(l, { type: 'text', text: 'Hi' });
    l = applyEvent(l, { type: 'text', text: ' there' });
    l = applyEvent(l, { type: 'down', down: { key: 's3', name: 'GitHub' } });
    expect(l.calls.map((c) => [c.id, c.status])).toEqual([['a', 'done'], ['b', 'running']]);
    expect(l.text).toBe('Hi there');
    expect(l.down).toEqual([{ key: 's3', name: 'GitHub' }]);
  });
});

it('a blocked search needs no reason line: its argument says why', () => {
  const c = { id: 'w', source: 'web', sourceName: 'Web search', tool: 'search', arg: '(blocked: private text)', status: 'denied' as const, ms: 1, reason: { code: 'private' as const } };
  expect(reasonOf(c)).toBeNull();
  expect(`${verbOf(c)} ${c.arg}`).toBe("Didn't search the web for (blocked: private text)");
});
