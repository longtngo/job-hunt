// decideOutcome rule by rule (design §4 step 7, I12) with the I12 negatives, decideHandBack's three arms, and
// awaitOutcome's loop on a stub page and gate.
import { setTimeout as sleep } from 'node:timers/promises';
import { rsHelper } from '@jh/shared';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { Field, PageRead } from '../fill/extract';
import type { Pass } from './gate';
import { awaitOutcome, type Before, confirmationOf, decideHandBack, decideOutcome, type Evidence, sentRecord } from './outcome';

const f = (id: string, stamped = true): Field => ({ id, kind: 'text', label: id, name: id, required: false, options: [], value: '', stamped, userValue: false, formValue: '', attrs: '', placeholder: null, section: '' });
const read = (o: Partial<PageRead> = {}): PageRead => ({
  url: 'http://127.0.0.1/p',
  doc: 'd1',
  formSeen: true,
  fields: [],
  forward: null,
  apply: [],
  wall: null,
  phrases: 0,
  stepOf: null,
  text: '',
  embedded: false,
  unread: [],
  chips: [],
  ...o,
});
const pass = (o: Partial<Pass> = {}): Pass => ({
  requestId: 'r1',
  method: 'POST',
  host: '127.0.0.1',
  path: '/done',
  resourceType: 'Document',
  topLevel: true,
  window: 'release',
  carries: true,
  status: 200,
  at: 1000,
  respondedAt: 1100,
  ...o,
});
const FORM = read({ fields: [f('1'), f('2')], forward: { id: '1', text: 'Submit', names: ['Submit'] } });
const THANKS = read({ doc: 'd2', phrases: 1, text: 'Acme\nThank you! Your application has been received.\nBack' });
const before = (r = FORM, formSeen = true): Before => ({ read: r, formSeen, at: 1000 });
const ev = (o: Partial<Evidence> = {}): Evidence => ({
  windowPasses: [pass()],
  runCarrying: true,
  before: before(),
  read: THANKS,
  elapsedMs: 500,
  quietMs: 0,
  inFlight: 0,
  ...o,
});

describe('confirmationOf (A9)', () => {
  it('is capped at 500 chars', () => {
    const line = `Thank you for applying. ${'x'.repeat(900)}`;
    expect(confirmationOf(read({ text: `Hi\n${line}\nBye` }))).toHaveLength(500);
    expect(confirmationOf(read({ text: 'Thank you for applying.' }))).toBe('Thank you for applying.');
  });
});

describe('decideOutcome', () => {
  it('rule 1: submitted, with the first confirmation line', () => {
    expect(decideOutcome(ev(), false)).toEqual({ kind: 'submitted', confirmation: 'Thank you! Your application has been received.' });
  });

  it('rule 1: a 3xx counts as 2xx/3xx (399 in, 400 out)', () => {
    expect(decideOutcome(ev({ windowPasses: [pass({ status: 399 })] }), false)?.kind).toBe('submitted');
    expect(decideOutcome(ev({ windowPasses: [pass({ status: 400 })] }), true)?.kind).toBe('confirm');
    expect(decideOutcome(ev({ windowPasses: [pass({ status: 199 })] }), true)?.kind).toBe('confirm');
  });

  it('rule 1: a pass with no response yet is not a 2xx', () => {
    expect(decideOutcome(ev({ windowPasses: [pass({ status: null, respondedAt: null })] }), true)?.kind).toBe('confirm');
  });

  it('I12: phrase count equal to before (not grown) is not submitted', () => {
    expect(decideOutcome(ev({ before: before(read({ ...FORM, phrases: 1 })) }), true)?.kind).toBe('confirm');
  });

  it('I12: 500 + phrase is confirm', () => {
    expect(decideOutcome(ev({ windowPasses: [pass({ status: 500 })] }), true)).toEqual({ kind: 'confirm' });
  });

  it('I12: no carrying send in the run + 200 + phrase is confirm', () => {
    expect(decideOutcome(ev({ runCarrying: false }), true)).toEqual({ kind: 'confirm' });
  });

  it('I12: the form still present + phrase is not submitted', () => {
    const r = read({ ...THANKS, fields: [f('1'), f('2')] });
    expect(decideOutcome(ev({ read: r }), false)).toBeNull();
    expect(decideOutcome(ev({ read: r }), true)?.kind).not.toBe('submitted');
  });

  it('I12: the form not seen before the release is not submitted', () => {
    expect(decideOutcome(ev({ before: before(FORM, false) }), true)).toEqual({ kind: 'confirm' });
  });

  it('rule 2: review step on a new document with a forward control and no fields', () => {
    const r = read({ doc: 'd2', forward: { id: '3', text: 'Submit application', names: ['Submit application'] } });
    expect(decideOutcome(ev({ read: r, windowPasses: [] }), false)).toEqual({ kind: 'review-step', read: r });
  });

  it('rule 2: same document counts as new when the form had fields; not when it had none', () => {
    const r = read({ forward: { id: '3', text: 'Submit application', names: ['Submit application'] } });
    expect(decideOutcome(ev({ read: r, windowPasses: [] }), false)?.kind).toBe('review-step');
    expect(decideOutcome(ev({ read: r, windowPasses: [], before: before(read({ forward: r.forward })) }), false)).toBeNull();
  });

  it('rule 3: fieldless after a pass settles at 5 s quiet with nothing in flight, or at the final read', () => {
    const r = read({ doc: 'd2', text: 'Done.' });
    expect(decideOutcome(ev({ read: r, quietMs: 4999 }), false)).toBeNull();
    expect(decideOutcome(ev({ read: r, quietMs: 5000, inFlight: 1 }), false)).toBeNull();
    expect(decideOutcome(ev({ read: r, quietMs: 5000 }), false)).toEqual({ kind: 'confirm' });
    expect(decideOutcome(ev({ read: r, quietMs: 0, inFlight: 1 }), true)).toEqual({ kind: 'confirm' });
    expect(decideOutcome(ev({ read: r, quietMs: 50 }), false, 50)).toEqual({ kind: 'confirm' });
  });

  it('rule 3 settles a final read before rule 5 (a fieldless page before and after, a 500 pass: confirm, not no-move)', () => {
    const r = read({ doc: 'd2', text: 'Done.' });
    expect(decideOutcome(ev({ read: r, before: before(read()), windowPasses: [pass({ status: 500 })], inFlight: 1 }), true)).toEqual({ kind: 'confirm' });
  });

  it('rule 3: fieldless with no pass is not confirm before the end', () => {
    expect(decideOutcome(ev({ read: read({ doc: 'd2' }), windowPasses: [], quietMs: 9000 }), false)).toBeNull();
  });

  it('rule 4: moved on when a field is unstamped', () => {
    const r = read({ doc: 'd2', fields: [f('1'), f('9', false)] });
    expect(decideOutcome(ev({ read: r }), false)).toEqual({ kind: 'moved-on', read: r });
  });

  it('rule 5: only at the final read', () => {
    expect(decideOutcome(ev({ read: FORM, windowPasses: [] }), false)).toBeNull();
  });

  it('rule 5: same stamped ids and no 2xx/3xx is no-move', () => {
    expect(decideOutcome(ev({ read: FORM, windowPasses: [] }), true)).toEqual({ kind: 'no-move' });
    expect(decideOutcome(ev({ read: read({ fields: [f('2'), f('1')] }), windowPasses: [pass({ status: 422 })] }), true)).toEqual({ kind: 'no-move' });
  });

  it('rule 5: same ids with a 2xx pass is confirm; other ids with a pass is confirm', () => {
    expect(decideOutcome(ev({ read: FORM }), true)).toEqual({ kind: 'confirm' });
    expect(decideOutcome(ev({ read: read({ fields: [f('1')] }), windowPasses: [pass({ status: 500 })] }), true)).toEqual({ kind: 'confirm' });
  });

  it('rule 5: other ids with nothing passed is stuck', () => {
    expect(decideOutcome(ev({ read: read({ fields: [f('1')] }), windowPasses: [] }), true)).toEqual({ kind: 'stuck' });
    expect(decideOutcome(ev({ read: THANKS, windowPasses: [] }), true)).toEqual({ kind: 'stuck' });
  });
});

describe('decideHandBack', () => {
  const hb = (userPasses: Pass[], formSeenBefore = true, r = THANKS, runCarrying = false) => decideHandBack({ userPasses, runCarrying, formSeenBefore, before: FORM, read: r });
  const GET_200 = pass({ requestId: 'css', method: 'GET', path: '/app.css', resourceType: 'Stylesheet', carries: false, status: 200 });

  it('submitted per rule 1 on the user passes', () => {
    expect(hb([pass({ window: 'user' })])).toBe('submitted');
  });

  it('confirm when the form was seen and a user pass carries (500, or the form still there)', () => {
    expect(hb([pass({ status: 500 })])).toBe('confirm');
    expect(hb([pass()], true, FORM)).toBe('confirm');
    expect(hb([pass()], true, read({ doc: 'd2', text: 'Done.' }))).toBe('confirm');
  });

  it('a GET 200 (a stylesheet) is not the 2xx: GET 200 + carrying POST 500 is confirm; carrying POST 200 is submitted', () => {
    expect(hb([GET_200, pass({ requestId: 'r2', status: 500 })])).toBe('confirm');
    expect(hb([GET_200, pass({ requestId: 'r2', status: 200 })])).toBe('submitted');
  });

  it('runCarrying: a token-only user submit after an earlier carrying send is submitted; without it, continue', () => {
    const token = pass({ carries: false, status: 200 });
    expect(hb([token], true, THANKS, true)).toBe('submitted');
    expect(hb([token], true, THANKS, false)).toBe('continue');
  });

  it('runCarrying alone never makes confirm: the confirm arm needs a carrying send during the control', () => {
    expect(hb([pass({ carries: false, status: 500 })], true, THANKS, true)).toBe('continue');
    expect(hb([], true, THANKS, true)).toBe('continue');
  });

  it('continue with no carrying pass, or when the form was not seen (a sign-in)', () => {
    expect(hb([pass({ carries: false })])).toBe('continue');
    expect(hb([])).toBe('continue');
    expect(hb([pass()], false)).toBe('continue');
  });
});

describe('awaitOutcome (stub page)', () => {
  /** A page's evaluate: readPage's react-select helper install is no read; `scan` answers every other call. */
  const answering = (scan: (arg: { nextId: number }) => unknown) =>
    ({ url: () => 'http://127.0.0.1/p', evaluate: async (fn: unknown, arg: { nextId: number }) => (fn === rsHelper ? undefined : scan(arg)) }) as unknown as Page;
  /** A page whose evaluate returns (or throws) the next scripted read; url() is fixed. */
  const stub = (reads: (Omit<PageRead, 'url'> | Error)[]) => {
    let i = 0;
    const calls: number[] = [];
    const page = answering((arg) => {
      calls.push(arg.nextId);
      const r = reads[Math.min(i++, reads.length - 1)];
      if (r instanceof Error) throw r;
      return { ...r, nextId: arg.nextId + 1 };
    });
    return { page, calls };
  };
  const gate = (passes: Pass[]) => ({ passes: () => passes, inFlight: () => 0, hasCarryingPass: () => passes.some((p) => p.carries) });
  const opts = (o: { now?: () => number } = {}) => ({ signal: new AbortController().signal, formKnown: true as const, written: {}, nextId: 5, pollMs: 200, tickMs: 10, ...o });
  const noUrl = (r: PageRead): Omit<PageRead, 'url'> => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'url')) as Omit<PageRead, 'url'>;
  const [FORM_R, THANKS_R] = [noUrl(FORM), noUrl(THANKS)];
  const at = Date.now();

  it('a throwing read is not settled; the next read settles; nextId advances only on reads that answer', async () => {
    const { page, calls } = stub([new Error('Execution context was destroyed'), THANKS_R]);
    const out = await awaitOutcome(page, gate([pass({ at })]), { read: FORM, formSeen: true, at }, opts());
    expect(out).toMatchObject({ kind: 'submitted', nextId: 6 });
    expect(calls).toEqual([5, 5]);
  });

  it('passes before the click and GETs are not window passes', async () => {
    const { page } = stub([THANKS_R]);
    const out = await awaitOutcome(page, gate([pass({ at: at - 1 }), pass({ requestId: 'g', method: 'GET', at })]), { read: FORM, formSeen: true, at }, opts());
    expect(out.kind).toBe('stuck');
  });

  it('a draft in the window is not a send: THANKS with only a carrying draft is stuck, not submitted', async () => {
    const out = await awaitOutcome(stub([THANKS_R]).page, gate([pass({ at, draft: true, status: null, respondedAt: null })]), { read: FORM, formSeen: true, at }, opts());
    expect(out.kind).toBe('stuck');
  });

  it('keeps reading until pollMs, then the final read decides (no-move)', async () => {
    let t = at;
    const { page, calls } = stub([FORM_R]);
    const out = await awaitOutcome(page, gate([]), { read: FORM, formSeen: true, at }, opts({ now: () => (t += 50) }));
    expect(out.kind).toBe('no-move');
    expect(calls.length).toBeGreaterThan(1);
  });

  it('a final read that throws settles on the safe side: confirm after a pass, stuck with none', async () => {
    const boom = new Error('Target page, context or browser has been closed');
    const late = () => at + 10_000;
    expect((await awaitOutcome(stub([boom]).page, gate([pass({ at })]), { read: FORM, formSeen: true, at }, opts({ now: late }))).kind).toBe('confirm');
    expect((await awaitOutcome(stub([boom]).page, gate([]), { read: FORM, formSeen: true, at }, opts({ now: late }))).kind).toBe('stuck');
  });

  it('quiet counts from the last request activity (a fresh response holds the fieldless settle)', async () => {
    const r = { ...THANKS_R, phrases: 0 };
    const t = () => at + 100;
    const o = { ...opts({ now: t }), quietSettleMs: 60, pollMs: 10_000 };
    const ac = new AbortController();
    const held = awaitOutcome(stub([r]).page, gate([pass({ at, respondedAt: at + 50 })]), { read: FORM, formSeen: true, at }, { ...o, signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    await expect(held).rejects.toThrow();
    const settled = await awaitOutcome(stub([r]).page, gate([pass({ at, respondedAt: at + 10 })]), { read: FORM, formSeen: true, at }, o);
    expect(settled.kind).toBe('confirm');
  });

  it('an autosave or lookup 200 ms after the click does not extend quiet time', async () => {
    // The clock moves 50 ms per read: quiet from the send's answer (at+10) reaches 150 ms on read 4; from the draft's (at+250), on read 8.
    const run = async (extra: Pass[]) => {
      let t = at;
      const r = { ...THANKS_R, phrases: 0 };
      const page = answering((arg) => ((t += 50), { ...r, nextId: arg.nextId + 1 }));
      const out = await awaitOutcome(page, gate([pass({ at, respondedAt: at + 10 }), ...extra]), { read: FORM, formSeen: true, at }, { ...opts({ now: () => t }), quietSettleMs: 150, pollMs: 10_000 });
      return { kind: out.kind, reads: (t - at) / 50 };
    };
    const draft = { requestId: 'd1', host: 'jobs.ashbyhq.com', resourceType: 'XHR', topLevel: false, draft: true as const, at: at + 200, respondedAt: at + 250 };
    expect(await run([])).toEqual({ kind: 'confirm', reads: 4 });
    expect(await run([pass(draft)])).toEqual({ kind: 'confirm', reads: 4 });
    expect(await run([pass({ ...draft, lookup: true })])).toEqual({ kind: 'confirm', reads: 4 });
    // Control: a send at the same time does extend it.
    expect(await run([pass({ ...draft, draft: undefined })])).toEqual({ kind: 'confirm', reads: 8 });
  });

  /** A page whose main thread never answers: evaluate never settles. */
  const hung = { url: () => 'http://127.0.0.1/p', evaluate: () => new Promise(() => undefined) } as unknown as Page;

  it('a read that never answers: awaitOutcome still returns by pollMs + the final read bound (stuck / confirm)', async () => {
    const t0 = Date.now();
    const b = { read: FORM, formSeen: true, at: t0 };
    expect((await awaitOutcome(hung, gate([]), b, { ...opts(), pollMs: 300 })).kind).toBe('stuck');
    expect(Date.now() - t0).toBeLessThan(300 + 2000 + 500);
    expect((await awaitOutcome(hung, gate([pass({ at: t0 })]), b, { ...opts(), pollMs: 0 })).kind).toBe('confirm');
  }, 10_000);

  it('a slow final read (50 ms) still decides: no-move, not the failed-read fallback (stuck)', async () => {
    const { page: fast } = stub([FORM_R]);
    const slow = { url: () => 'http://127.0.0.1/p', evaluate: (fn: unknown, arg: unknown) => sleep(50).then(() => fast.evaluate(fn as () => unknown, arg)) } as unknown as Page;
    expect((await awaitOutcome(slow, gate([]), { read: FORM, formSeen: true, at: Date.now() }, { ...opts(), pollMs: 0 })).kind).toBe('no-move');
  });

  it('Stop during a read that never answers returns promptly', async () => {
    const ac = new AbortController();
    const t0 = Date.now();
    setTimeout(() => ac.abort(new Error('stopped')), 100);
    await expect(awaitOutcome(hung, gate([]), { read: FORM, formSeen: true, at: t0 }, { ...opts(), pollMs: 60_000, signal: ac.signal })).rejects.toThrow('stopped');
    expect(Date.now() - t0).toBeLessThan(600);
  });

  it('an aborted signal stops the loop before a read that would settle', async () => {
    const ac = new AbortController();
    ac.abort();
    const { page, calls } = stub([THANKS_R]);
    await expect(awaitOutcome(page, gate([pass({ at })]), { read: FORM, formSeen: true, at }, { ...opts(), signal: ac.signal })).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe('drafts are not sends (I2, I5)', () => {
  const draft = pass({ requestId: 'd1', window: 'user', draft: true, carries: true, status: null, respondedAt: null });
  const real = pass({ requestId: 'r2', window: 'user', carries: false, status: 200 });
  const hb = (passes: Pass[], runCarrying: boolean) => decideHandBack({ userPasses: passes, runCarrying, formSeenBefore: true, before: FORM, read: THANKS });

  it('a draft that carried the value plus a token-only real submit is submitted (runCarrying counts the draft)', () => {
    expect(hb([draft, real], true)).toBe('submitted');
  });

  it('with only the draft pass nothing was sent: continue', () => {
    expect(hb([draft], true)).toBe('continue');
  });

  it('sentRecord leaves a location lookup out, in any window', () => {
    const lookup = pass({ requestId: 'l', window: 'user', draft: true, lookup: true, status: null, path: '/lookup' });
    expect(sentRecord([lookup, draft])).toEqual([{ method: 'POST', path: '127.0.0.1/done', status: null, draft: true }]);
  });

  it('sentRecord with a lookup and an autosave records the autosave only', () => {
    const lookup = pass({ requestId: 'l', window: 'none', draft: true, lookup: true, status: null, path: '/lookup' });
    const save = pass({ requestId: 's', window: 'none', draft: true, status: 200, path: '/save' });
    expect(sentRecord([lookup, save])).toEqual([{ method: 'POST', path: '127.0.0.1/save', status: 200, draft: true }]);
  });

  it('sentRecord lists every draft with draft: true (any window) and every release/user pass without it, not nav-window non-drafts', () => {
    const agentDraft = pass({ requestId: 'd2', window: 'nav', draft: true, status: null, path: '/auto' });
    const agentPost = pass({ requestId: 'a', window: 'nav', path: '/x' });
    const get = pass({ requestId: 'g', method: 'GET', window: 'release', path: '/c' });
    expect(sentRecord([agentDraft, agentPost, draft, real, get])).toEqual([
      { method: 'POST', path: '127.0.0.1/auto', status: null, draft: true },
      { method: 'POST', path: '127.0.0.1/done', status: null, draft: true },
      { method: 'POST', path: '127.0.0.1/done', status: 200 },
      { method: 'GET', path: '127.0.0.1/c', status: 200 },
    ]);
  });
});
