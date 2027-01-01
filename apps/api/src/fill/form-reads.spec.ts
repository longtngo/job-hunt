import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FormReads, type ReadBody } from './form-reads';
import { DESCRIPTION, RESUME, setup, type Setup } from './test-fill';

const PAGE = 'https://jobs.acme.test/apply/7';
const OUT = { questions: [{ label: 'State', kind: 'list' as const, required: true, refs: [3], choices: [] }], aimedAtAi: [] };
let s: Setup;
let reads: FormReads;
beforeEach(async () => {
  s = await setup();
  s.onRead = () => OUT;
  reads = new FormReads(s.h, s.models, s.now, s.answers);
});
afterEach(() => {
  reads.onModuleDestroy();
  s.close();
  vi.useRealTimers();
});
const body = (o: Partial<ReadBody> = {}): ReadBody => ({ pageUrl: PAGE, tab: 't1', page: 'p1', outline: '<#3 button aria-haspopup="listbox">\n State *', wrote: [], ...o });
const idOf = (r: ReturnType<FormReads['start']>) => ('id' in r ? r.id : expect.fail(JSON.stringify(r)));
const done = (id: string) => vi.waitFor(() => { const r = reads.get(id); if ('state' in r && r.state === 'reading') throw new Error('reading'); return r; });

describe('FormReads', () => {
  it('reads the outline alone: no job, resume, profile or site is in the prompt', async () => {
    s.job(PAGE);
    const id = idOf(reads.start(body({ outline: '<#3 button>\n Hello Ada Byron, ada@byron.test\n State *' })));
    expect(await done(id)).toEqual({ id, state: 'done', ...OUT });
    const [{ prompt }] = s.read;
    expect(prompt).toContain('State *');
    for (const no of ['Ada', 'byron.test', RESUME, DESCRIPTION, 'acme', 'Acme', 'Engineer']) expect(prompt).not.toContain(no);
  });

  it('refuses the third reading of a page and the seventh of an application; a pointed one counts for the application alone', () => {
    const at = (page: string, one?: true) => { const r = reads.start(body({ page, one })); if ('id' in r) reads.stop(r.id); return 'refused' in r ? r.refused : 'read'; };
    expect([at('a'), at('a'), at('a')]).toEqual(['read', 'read', 'page']);
    expect([at('a', true), at('b'), at('b'), at('c'), at('c'), at('a', true)]).toEqual(['read', 'read', 'read', 'read', 'form', 'form']);
    // Another tab, and another site in this one.
    expect('id' in reads.start(body({ tab: 't2' }))).toBe(true);
    expect('id' in reads.start(body({ pageUrl: 'https://other.test/apply' }))).toBe(true);
  });

  it('counts the steps of one job together, and another job of the site on its own', () => {
    s.job('https://jobs.acme.test/apply/7');
    s.job('https://jobs.acme.test/apply/8');
    const n = (url: string, pages: string[]) => pages.map((page) => 'id' in reads.start(body({ pageUrl: url, page, one: true }))).filter(Boolean).length;
    expect(n('https://jobs.acme.test/apply/7', ['1', '2', '3', '4', '5'])).toBe(5);
    expect(n('https://jobs.acme.test/apply/8', ['1'])).toBe(0); // five are still at work
  });

  it.each([[{ pageUrl: 'https://www.linkedin.com/jobs/view/1' }], [{ frameUrl: 'https://www.linkedin.com/x' }]])('never on LinkedIn: %j', (o) => {
    expect(reads.start(body(o))).toEqual({ refused: 'site' });
    expect(s.read).toEqual([]);
  });

  it('a form too long is not sent and not counted', () => {
    const long = body({ outline: 'a line of the page\n'.repeat(4000) });
    for (let i = 0; i < 3; i++) expect(reads.start(long)).toEqual({ refused: 'long' });
    expect(s.read).toEqual([]);
    expect(reads.start(body())).toMatchObject({ state: 'reading' });
  });

  it('30 s with no answer is a failure', async () => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => (expect(ms).toBe(30_000), real(20)));
    s.onRead = ({ signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason as Error)));
    const id = idOf(reads.start(body()));
    expect(reads.get(id)).toEqual({ id, state: 'reading' });
    expect(await done(id)).toEqual({ id, state: 'failed' });
    spy.mockRestore();
  });

  it('a stop ends the call, and the reading is gone', async () => {
    let signal: AbortSignal | undefined;
    s.onRead = (c) => new Promise(() => (signal = c.signal));
    const id = idOf(reads.start(body()));
    await vi.waitFor(() => expect(signal).toBeDefined());
    reads.stop(id);
    expect(signal!.aborted).toBe(true);
    expect(() => reads.get(id)).toThrow('no longer being read');
  });

  it('goes on with its count when the page gets its job midway', () => {
    const at = (page: string) => { const r = reads.start(body({ page, one: true })); if ('id' in r) reads.stop(r.id); return 'refused' in r ? r.refused : 'read'; };
    const before = ['1', '2', '3', '4', '5', '6'].map(at);
    s.job(PAGE);
    expect([before.every((x) => x === 'read'), at('7')]).toEqual([true, 'form']);
  });
});
