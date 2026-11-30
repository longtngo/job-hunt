import type { BrowserContext } from 'playwright';
import { describe, expect, it } from 'vitest';
import { carries, decide, Gate, type GateEvent, type GateWindow, isGraphqlQuery } from './gate';

describe('decide', () => {
  const row = (method: string, resourceType: string, topLevel: boolean, window: GateWindow, firstFill: boolean) =>
    decide({ method, resourceType, topLevel }, { window, firstFill });
  it.each([
    ['POST Document top-level, none', 'POST', 'Document', true, 'none', false, '204'],
    ['POST XHR, none', 'POST', 'XHR', false, 'none', false, 'fail'],
    ['POST Ping', 'POST', 'Ping', false, 'none', true, 'fail'],
    ['POST Document subframe', 'POST', 'Document', false, 'none', true, 'fail'],
    ['POST Document top-level in nav', 'POST', 'Document', true, 'nav', false, '204'],
    ['GET Document top-level after first fill', 'GET', 'Document', true, 'none', true, '204'],
    ['GET Document top-level before first fill', 'GET', 'Document', true, 'none', false, 'pass'],
    ['GET Document subframe after first fill', 'GET', 'Document', false, 'none', true, 'pass'],
    ['GET Image after first fill', 'GET', 'Image', true, 'none', true, 'pass'],
    ['POST in release', 'POST', 'XHR', false, 'release', true, 'pass'],
    ['POST Document top-level in user', 'POST', 'Document', true, 'user', true, 'pass'],
    ['GET Document top-level in nav after first fill', 'GET', 'Document', true, 'nav', true, 'pass'],
    ['method PROPFIND', 'PROPFIND', 'Other', false, 'none', false, 'fail'],
    ['method get (not GET)', 'get', 'Image', false, 'none', false, 'fail'],
  ] as const)('%s', (_n, method, type, top, window, ff, want) => expect(row(method, type, top, window, ff)).toBe(want));

  // Untouched (no fill, no filled value, no send window yet): a GraphQL query POST passes, as Ashby's form load needs.
  it.each([
    ['GraphQL query XHR untouched, none', 'POST', 'XHR', false, true, 'none', false, true, 'pass'],
    ['GraphQL query Fetch untouched, nav', 'POST', 'Fetch', false, true, 'nav', false, true, 'pass'],
    ['other POST untouched, nav (one-click apply)', 'POST', 'Fetch', false, false, 'nav', false, true, 'fail'],
    ['GraphQL query not untouched', 'POST', 'XHR', false, true, 'none', false, false, 'fail'],
    ['GraphQL query untouched but first fill', 'POST', 'XHR', false, true, 'none', true, true, 'fail'],
    ['GraphQL query as PUT', 'PUT', 'XHR', false, true, 'none', false, true, 'fail'],
    ['GraphQL query as top-level Document', 'POST', 'Document', true, true, 'none', false, true, '204'],
  ] as const)('%s', (_n, method, resourceType, topLevel, graphqlQuery, window, firstFill, untouched, want) =>
    expect(decide({ method, resourceType, topLevel, graphqlQuery }, { window, firstFill, untouched })).toBe(want));
});

describe('isGraphqlQuery', () => {
  const j = (o: unknown) => JSON.stringify(o);
  it.each([
    ['Ashby query', j({ operationName: 'ApiJobPosting', variables: { a: 1 }, query: 'query ApiJobPosting($a: String!) { x }' }), 'application/json', true],
    ['shorthand query', j({ query: '  { x }' }), 'application/json; charset=utf-8', true],
    ['comment first', j({ query: '# hi\nquery Q { x }' }), 'application/json', true],
    ['mutation', j({ query: 'mutation Submit { x }' }), 'application/json', false],
    ['query then mutation in one document', j({ operationName: 'S', query: 'query Q { x } mutation S { y }' }), 'application/json', false],
    ['subscription', j({ query: 'subscription S { x }' }), 'application/json', false],
    ['mutation after a # in a string', j({ query: 'query Q { a(s: "#") } mutation M { x }' }), 'application/json', false],
    ['mutation inside a comment (safe side)', j({ query: '# mutation\nquery Q { x }' }), 'application/json', false],
    ['field named mutation (safe side)', j({ query: 'query Q { mutation }' }), 'application/json', false],
    ['batch array', j([{ query: 'query Q { x }' }]), 'application/json', false],
    ['no query field', j({ operationName: 'Q', extensions: { persistedQuery: {} } }), 'application/json', false],
    ['not JSON content type', j({ query: 'query Q { x }' }), 'text/plain', false],
    ['urlencoded', 'query=query+Q+%7B+x+%7D', 'application/x-www-form-urlencoded', false],
    ['bad JSON', '{query', 'application/json', false],
    ['duplicate query key hiding a mutation', '{"query":"mutation M{x}","query":"query Q{x}"}', 'application/json', false],
    ['escaped mutation in a duplicate key', '{"query":"\\u006dutation M{x}","query":"query Q{x}"}', 'application/json', false],
    ['application/jsonx', j({ query: 'query Q { x }' }), 'application/jsonx', false],
    ['application/json-patch+json', j({ query: 'query Q { x }' }), 'application/json-patch+json', false],
    ['no body', undefined, 'application/json', false],
  ] as const)('%s', (_n, body, ct, want) => expect(isGraphqlQuery(body, ct)).toBe(want));
});

describe('carries', () => {
  it.each([
    ['urlencoded', 'fn=Ada+Lovelace&em=ada%40x.io', 'application/x-www-form-urlencoded', ['Ada Lovelace'], true],
    ['JSON string', '{"n":"Zoë"}', 'application/json', ['Zoë'], true],
    ['JSON escape', '{"n":"Zo\\u00eb"}', 'text/plain', ['Zoë'], true],
    ['JSON deep', '{"a":[{"b":"x ada@x.io y"}]}', 'text/plain', ['ada@x.io'], true],
    ['percent-encoded UTF-8', 'n=Zo%C3%AB', undefined, ['Zoë'], true],
    ['multipart raw', '--b\r\nContent-Disposition: form-data; name="em"\r\n\r\nada@x.io\r\n--b--', 'multipart/form-data; boundary=b', ['ada@x.io'], true],
    ['multipart + is literal', '--b\r\n\r\nAda+Lovelace\r\n--b--', 'multipart/form-data; boundary=b', ['Ada Lovelace'], false],
    ['no value', 'draft1', 'text/plain', ['ada@x.io'], false],
    ['value under 2 chars', 'a=Y', 'application/x-www-form-urlencoded', ['Y'], false],
    ['bad percent', 'n=100%&m=ada%40x.io', 'application/x-www-form-urlencoded', ['ada@x.io'], true],
  ] as const)('%s', (_n, body, ct, values, want) => expect(carries(body, ct, [...values])).toBe(want));
});

/** A fake browser-level CDP session: records sends, lets the test emit Fetch/Target events. */
function fakeCtx(o: { targets?: { targetId: string; type: string }[]; childFrames?: string[]; treeHangs?: boolean; getTargetsThrows?: boolean; attachFailsOnce?: boolean } = {}) {
  const handlers = new Map<string, (e: unknown) => void>();
  const sent: { method: string; params?: Record<string, unknown> }[] = [];
  const bc = {
    on: (ev: string, fn: (e: unknown) => void) => void handlers.set(ev, fn),
    send: async (method: string, params?: Record<string, unknown>) => {
      sent.push({ method, params });
      if (method === 'Target.getTargets') {
        if (o.getTargetsThrows) throw new Error('target closed');
        return { targetInfos: o.targets ?? [] };
      }
      return {};
    },
  };
  const page = {};
  const tree = { frameTree: { frame: { id: 'P1' }, childFrames: (o.childFrames ?? []).map((id) => ({ frame: { id } })) } };
  const ps = { send: () => (o.treeHangs ? new Promise(() => undefined) : Promise.resolve(tree)) };
  let attachFails = o.attachFailsOnce ?? false;
  const newCDPSession = async () => {
    if (attachFails) throw ((attachFails = false), new Error('Target closed'));
    return ps;
  };
  const ctx = { browser: () => ({ newBrowserCDPSession: async () => bc }), pages: () => [page], newCDPSession } as unknown as BrowserContext;
  const emit = (ev: string, e: unknown) => handlers.get(ev)!(e);
  const paused = (requestId: string, frameId: string, method = 'GET', resourceType = 'Document', extra: Record<string, unknown> = {}) =>
    emit('Fetch.requestPaused', { requestId, frameId, resourceType, request: { url: 'http://127.0.0.1:9/p?q=1', method, headers: {}, ...extra } });
  /** The Fetch command that answered `requestId`, once it has. */
  const answer = async (requestId: string) => {
    for (let i = 0; i < 300; i++) {
      const s = sent.find((x) => x.method.startsWith('Fetch.') && x.method !== 'Fetch.enable' && x.params?.['requestId'] === requestId);
      if (s) return s.method === 'Fetch.fulfillRequest' ? `204:${String(s.params?.['responseCode'])}` : s.method;
      await new Promise((r) => setTimeout(r, 10));
    }
    return 'none';
  };
  /** The response stage of `requestId`. */
  const respond = (requestId: string, status = 200, responseHeaders: { name: string; value: string }[] = []) =>
    emit('Fetch.requestPaused', { requestId, frameId: 'P1', resourceType: 'XHR', responseStatusCode: status, responseHeaders, request: { url: 'http://127.0.0.1:9/p', method: 'POST', headers: {} } });
  return { ctx, sent, emit, paused, answer, respond };
}

describe('Gate.install (fake CDP)', () => {
  it('enables discovery, auto-attach and Fetch at both stages on the browser session', async () => {
    const f = fakeCtx();
    await new Gate().install(f.ctx);
    expect(f.sent.map((s) => s.method)).toEqual(['Target.setDiscoverTargets', 'Target.setAutoAttach', 'Fetch.enable']);
    expect(f.sent[2]!.params).toEqual({ patterns: [{ urlPattern: '*', requestStage: 'Request' }, { urlPattern: '*', requestStage: 'Response' }] });
  });

  it('throws without a browser-level session', async () => {
    await expect(new Gate().install({ browser: () => null } as unknown as BrowserContext)).rejects.toThrow('browser-level');
  });

  it('a document of a discovered page is top-level: 204 after first fill', async () => {
    const f = fakeCtx();
    const g = new Gate();
    await g.install(f.ctx);
    f.emit('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page' } });
    g.markFirstFill();
    f.paused('r1', 'P1');
    expect(await f.answer('r1')).toBe('204:204');
    expect(f.sent.some((s) => s.method === 'Target.getTargets')).toBe(false);
  });

  it('an unknown frame found by Target.getTargets as a page is top-level', async () => {
    const f = fakeCtx({ targets: [{ targetId: 'POP', type: 'page' }], childFrames: ['POP'] });
    const g = new Gate();
    await g.install(f.ctx);
    g.markFirstFill();
    f.paused('r1', 'POP');
    expect(await f.answer('r1')).toBe('204:204');
  });

  it('a child frame in a page frame tree is a subframe: its GET document passes after first fill', async () => {
    const f = fakeCtx({ childFrames: ['SUB'] });
    const g = new Gate();
    await g.install(f.ctx);
    g.markFirstFill();
    f.paused('r1', 'SUB');
    expect(await f.answer('r1')).toBe('Fetch.continueRequest');
    expect(g.passes()[0]).toMatchObject({ topLevel: false, path: '/p', host: '127.0.0.1:9' });
  });

  it('an out-of-process iframe target is a subframe', async () => {
    const f = fakeCtx();
    const g = new Gate();
    await g.install(f.ctx);
    f.emit('Target.targetCreated', { targetInfo: { targetId: 'OOPIF', type: 'iframe' } });
    g.markFirstFill();
    f.paused('r1', 'OOPIF');
    expect(await f.answer('r1')).toBe('Fetch.continueRequest');
  });

  it('a page root frame is not taken for a subframe, and a frame still unknown is top-level (fail closed)', async () => {
    const f = fakeCtx({ childFrames: [] });
    const g = new Gate();
    await g.install(f.ctx);
    g.markFirstFill();
    f.paused('r1', 'P1');
    f.paused('r2', 'NOWHERE');
    expect(await f.answer('r1')).toBe('204:204');
    expect(await f.answer('r2')).toBe('204:204');
  });

  it('a frame tree that never answers is bounded, then fails closed', async () => {
    const f = fakeCtx({ treeHangs: true });
    const g = new Gate();
    await g.install(f.ctx);
    g.markFirstFill();
    const t0 = Date.now();
    f.paused('r1', 'SUB');
    expect(await f.answer('r1')).toBe('204:204');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1900);
  }, 10_000);

  it('a destroyed page target is forgotten', async () => {
    const f = fakeCtx();
    const g = new Gate();
    await g.install(f.ctx);
    f.emit('Target.targetCreated', { targetInfo: { targetId: 'P9', type: 'page' } });
    f.emit('Target.targetDestroyed', { targetId: 'P9' });
    g.markFirstFill();
    f.paused('r1', 'P9', 'GET', 'Image');
    expect(await f.answer('r1')).toBe('Fetch.continueRequest');
    expect(g.passes()[0]!.topLevel).toBe(false);
  });

  it('a page whose CDP attach failed is attached again on the next unknown frame', async () => {
    const f = fakeCtx({ attachFailsOnce: true, childFrames: ['SUB'] });
    const g = new Gate();
    await g.install(f.ctx);
    g.markFirstFill();
    f.paused('r1', 'SUB');
    expect(await f.answer('r1')).toBe('204:204'); // attach failed: fail closed
    f.paused('r2', 'SUB');
    expect(await f.answer('r2')).toBe('Fetch.continueRequest');
  });

  it('a handler error fails the request instead of leaving it paused', async () => {
    const f = fakeCtx({ getTargetsThrows: true });
    const g = new Gate();
    await g.install(f.ctx);
    f.paused('r1', 'UNKNOWN');
    expect(await f.answer('r1')).toBe('Fetch.failRequest');
    expect(g.passes()).toEqual([]);
  });

  it('onEvent reports every decision, in or out of a window; the gate keeps no list of them (B6)', async () => {
    const seen: GateEvent[] = [];
    const f = fakeCtx();
    const g = new Gate({ now: () => 42 });
    g.onEvent = (e) => seen.push(e);
    await g.install(f.ctx);
    g.markFirstFill(); // an untouched run would pass the POST
    f.paused('r1', 'P1', 'POST', 'XHR');
    expect(await f.answer('r1')).toBe('Fetch.failRequest');
    expect(f.sent.find((s) => s.method === 'Fetch.failRequest')!.params).toEqual({ requestId: 'r1', errorReason: 'BlockedByClient' });
    expect(seen).toEqual([{ verdict: 'fail', method: 'POST', host: '127.0.0.1:9', path: '/p', resourceType: 'XHR', window: 'none', at: 42 }]);
    f.paused('r2', 'P1', 'GET', 'Image');
    expect(await f.answer('r2')).toBe('Fetch.continueRequest');
    expect(seen.map((e) => [e.verdict, e.method, e.window])).toEqual([['fail', 'POST', 'none'], ['pass', 'GET', 'none']]);
    expect('events' in g).toBe(false);
  });

  it('a pass in a release window records the body check, then its status at the response stage, and is reported', async () => {
    const seen: GateEvent[] = [];
    let t = 1;
    const f = fakeCtx();
    const g = new Gate({ now: () => t++ });
    g.onEvent = (e) => seen.push(e);
    await g.install(f.ctx);
    g.addFilled('ada@x.io');
    (g as unknown as { win: GateWindow }).win = 'release'; // the window methods arrive in Task 9
    f.paused('r1', 'P1', 'POST', 'XHR', { postData: 'em=ada%40x.io', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    expect(await f.answer('r1')).toBe('Fetch.continueRequest');
    expect(g.passes()[0]).toMatchObject({ requestId: 'r1', method: 'POST', window: 'release', carries: true, status: null, at: 1, respondedAt: null });
    expect(g.hasCarryingPass()).toBe(true);
    expect(seen.map((e) => e.verdict)).toEqual(['pass']);
    f.emit('Fetch.requestPaused', { requestId: 'r1', frameId: 'P1', resourceType: 'XHR', responseStatusCode: 201, request: { url: 'http://127.0.0.1:9/p', method: 'POST', headers: {} } });
    await new Promise((r) => setTimeout(r, 20));
    expect(g.passes()[0]).toMatchObject({ status: 201, respondedAt: 2 });
    expect(f.sent.filter((s) => s.method === 'Fetch.continueRequest')).toHaveLength(2);
  });

  it('a passed document records its origin once; a GET subresource none', async () => {
    const f = fakeCtx();
    const g = new Gate();
    await g.install(f.ctx);
    f.emit('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page' } });
    f.paused('r1', 'P1');
    f.paused('r2', 'P1');
    f.paused('r3', 'P1', 'GET', 'Image', { url: 'http://127.0.0.2:7/i.png' });
    for (const r of ['r1', 'r2', 'r3']) await f.answer(r);
    expect(g.origins()).toEqual(['http://127.0.0.1:9']);
    expect(g.hasCarryingPass()).toBe(false);
  });

  it('reset starts a new run', async () => {
    const f = fakeCtx();
    const g = new Gate();
    await g.install(f.ctx);
    g.markFirstFill();
    g.addFilled('ada@x.io');
    f.paused('r1', 'P1', 'GET', 'Image');
    await f.answer('r1');
    g.reset();
    expect([g.firstFill, g.window, g.passes(), g.origins()]).toEqual([false, 'none', [], []]);
    (g as unknown as { win: GateWindow }).win = 'release';
    f.paused('r2', 'P1', 'POST', 'XHR', { postData: 'em=ada%40x.io' });
    await f.answer('r2');
    expect(g.passes()[0]!.carries).toBe(false); // the filled values went with the old run
  });
});

describe('Gate windows (fake CDP)', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** A gate with a 200 ms minimum and a 600 ms cap, a filled value, and whether its release `closed` has resolved. */
  const setup = async () => {
    const f = fakeCtx();
    const g = new Gate({ windowMinMs: 200, windowCapMs: 600 });
    await g.install(f.ctx);
    g.addFilled('ada@x.io');
    const open = () => {
      const t0 = Date.now();
      const rel = g.openRelease();
      const out = { rel, closedAfter: -1 };
      void rel.closed.then(() => (out.closedAfter = Date.now() - t0));
      return out;
    };
    const carrying = (id: string) => f.paused(id, 'P1', 'POST', 'XHR', { postData: 'em=ada%40x.io' });
    return { f, g, open, carrying };
  };

  it('a carrying response before the minimum closes the window at the minimum', async () => {
    const { f, g, open, carrying } = await setup();
    const w = open();
    carrying('r1');
    await f.answer('r1');
    f.respond('r1');
    await sleep(100);
    expect([g.window, w.closedAfter]).toEqual(['release', -1]);
    await w.rel.closed;
    expect(w.closedAfter).toBeGreaterThanOrEqual(190);
    expect(w.closedAfter).toBeLessThan(350);
    expect(g.window).toBe('none');
  });

  it('a carrying response after the minimum closes the window at that response', async () => {
    const { f, g, open, carrying } = await setup();
    const w = open();
    carrying('r1');
    await f.answer('r1');
    await sleep(350);
    expect(g.window).toBe('release');
    f.respond('r1');
    await w.rel.closed;
    expect(w.closedAfter).toBeGreaterThanOrEqual(340);
    expect(w.closedAfter).toBeLessThan(550);
  });

  it.each([
    ['a non-carrying POST', { postData: 'draft1' }, 'POST', 200],
    ['a carrying upload whose postData is missing', { headers: { 'Content-Type': 'multipart/form-data; boundary=b' } }, 'POST', 200],
    ['a carrying GET', { url: 'http://127.0.0.1:9/p?em=ada%40x.io', postData: 'em=ada%40x.io' }, 'GET', 200],
    ['a carrying POST that failed (no status)', { postData: 'em=ada%40x.io' }, 'POST', undefined],
  ] as const)('%s responding keeps the window open to the cap', async (_n, extra, method, status) => {
    const { f, g, open } = await setup();
    const w = open();
    f.paused('r1', 'P1', method, 'XHR', extra);
    await f.answer('r1');
    if (status === undefined) f.emit('Fetch.requestPaused', { requestId: 'r1', frameId: 'P1', resourceType: 'XHR', responseErrorReason: 'Failed', request: { url: 'http://127.0.0.1:9/p', method, headers: {} } });
    else f.respond('r1', status);
    await sleep(400);
    expect(g.window).toBe('release');
    await w.rel.closed;
    expect(w.closedAfter).toBeGreaterThanOrEqual(590);
    expect(g.window).toBe('none');
  });

  it('a late response of an earlier window pass does not close a new release', async () => {
    const { f, g, open, carrying } = await setup();
    const w1 = open();
    carrying('old');
    await f.answer('old');
    w1.rel.close();
    const w2 = open();
    await sleep(250);
    f.respond('old');
    await sleep(100);
    expect([g.window, w2.closedAfter]).toEqual(['release', -1]);
    w2.rel.close();
  });

  it('close() is at once; a stale close() leaves a later window alone; opening nav ends a release', async () => {
    const { g, open } = await setup();
    const w1 = open();
    w1.rel.close();
    await w1.rel.closed;
    expect(g.window).toBe('none');
    const closeNav = g.openNav();
    expect(g.window).toBe('nav');
    const w2 = open(); // opening a window closes nav
    expect(g.window).toBe('release');
    closeNav();
    w1.rel.close();
    expect(g.window).toBe('release');
    g.openNav();
    await sleep(20);
    expect(w2.closedAfter).toBeGreaterThanOrEqual(0); // ended by the nav, well before its 600 ms cap
    expect(w2.closedAfter).toBeLessThan(200);
    expect(g.window).toBe('nav');
  });

  it.each([
    ['click', 'user'],
    ['key', 'user'],
    ['text', 'user'],
    ['wheel', 'none'],
    ['back', 'none'],
    ['reload', 'none'],
  ] as const)('armed, %s opens window %s', async (kind, want) => {
    const { g } = await setup();
    g.armUser();
    expect(g.window).toBe('none');
    g.noteUserAction(kind);
    expect(g.window).toBe(want);
  });

  it('user actions before armUser and after closeUser open nothing; armUser ends a release', async () => {
    const { g, open } = await setup();
    g.noteUserAction('click');
    expect(g.window).toBe('none');
    const w = open();
    g.armUser();
    expect(g.window).toBe('none');
    await w.rel.closed;
    g.noteUserAction('key');
    expect(g.window).toBe('user');
    g.closeUser();
    expect(g.window).toBe('none');
    g.noteUserAction('key');
    expect(g.window).toBe('none');
  });

  it('inFlight counts non-GET passes without a response; waitPending stops at the cap', async () => {
    const { f, g, carrying } = await setup();
    g.armUser();
    g.noteUserAction('click');
    carrying('r1');
    carrying('r2');
    f.paused('r3', 'P1', 'GET', 'XHR');
    for (const r of ['r1', 'r2', 'r3']) await f.answer(r);
    expect(g.inFlight()).toBe(2);
    f.respond('r1');
    await sleep(20);
    expect(g.inFlight()).toBe(1);
    const t0 = Date.now();
    await g.waitPending(300);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(290);
    expect(g.inFlight()).toBe(1);
    setTimeout(() => f.respond('r2'), 100);
    const t1 = Date.now();
    await g.waitPending(5000);
    expect(Date.now() - t1).toBeLessThan(300);
    expect(g.inFlight()).toBe(0);
  });

  it('reset ends a release and disarms', async () => {
    const { g, open } = await setup();
    g.armUser();
    const w = open();
    g.reset();
    expect(g.window).toBe('none');
    await w.rel.closed;
    g.noteUserAction('key');
    expect(g.window).toBe('none');
  });

  it('a 303 hop is not the answer: the window closes on the redirected request, and a 3xx without location is final', async () => {
    const { f, g, open, carrying } = await setup();
    const w = open();
    carrying('r1');
    await f.answer('r1');
    await sleep(250); // past the minimum
    f.respond('r1', 303, [{ name: 'Location', value: '/thanks' }]);
    await sleep(50);
    expect([g.window, w.closedAfter]).toEqual(['release', -1]);
    f.paused('r2', 'P1', 'GET', 'XHR', { url: 'http://127.0.0.1:9/thanks' });
    f.emit('Fetch.requestPaused', { requestId: 'r2b', redirectedRequestId: 'nope', frameId: 'P1', resourceType: 'XHR', request: { url: 'http://127.0.0.1:9/x', method: 'GET', headers: {} } });
    await f.answer('r2');
    await f.answer('r2b');
    f.respond('r2b'); // a GET that is not a hop of a tracked request
    await sleep(50);
    expect(g.window).toBe('release');
    f.emit('Fetch.requestPaused', { requestId: 'r3', redirectedRequestId: 'r1', frameId: 'P1', resourceType: 'XHR', request: { url: 'http://127.0.0.1:9/thanks', method: 'GET', headers: {} } });
    await f.answer('r3');
    f.respond('r3', 200);
    await w.rel.closed;
    expect(w.closedAfter).toBeLessThan(450);

    const w2 = open();
    carrying('r4');
    await f.answer('r4');
    f.respond('r4', 302); // no location: Chrome does not follow it, so it is the answer
    await w2.rel.closed;
    expect(w2.closedAfter).toBeLessThan(400);
  });

  it('inFlight is scoped to the latest send window, and kept across the keys of one control period', async () => {
    const { f, g, carrying } = await setup();
    g.armUser();
    g.noteUserAction('key');
    carrying('r1'); // never answered (cancelled by a navigation)
    await f.answer('r1');
    g.noteUserAction('key');
    g.noteUserAction('click');
    g.closeUser();
    expect(g.inFlight()).toBe(1);
    const w = g.openRelease();
    expect(g.inFlight()).toBe(0);
    const t0 = Date.now();
    await g.waitPending(5000);
    expect(Date.now() - t0).toBeLessThan(100);
    w.close();
  });
});

describe('Gate: a slow frame lookup does not change which window decides (fake CDP)', () => {
  /** An unknown frame's document: its lookup hangs to the 2 s bound. */
  const slow = async (o: { windowMinMs?: number; windowCapMs?: number } = {}) => {
    const f = fakeCtx({ treeHangs: true });
    const events: GateEvent[] = [];
    const g = new Gate(o);
    g.onEvent = (e) => events.push(e);
    await g.install(f.ctx);
    g.markFirstFill();
    g.addFilled('ada@x.io');
    const doc = (id: string) => f.paused(id, 'NEW', 'POST', 'Document', { postData: 'em=ada%40x.io' });
    return { f, g, doc, events };
  };

  it('paused in a release that closes during the lookup: passes in release', async () => {
    const { f, g, doc, events } = await slow();
    const w = g.openRelease();
    doc('r1');
    w.close();
    expect(await f.answer('r1')).toBe('Fetch.continueRequest');
    expect(events[0]).toMatchObject({ verdict: 'pass', window: 'release' });
  }, 10_000);

  it('paused with no window, a release opening during the lookup: 204', async () => {
    const { f, g, doc } = await slow();
    doc('r1');
    const w = g.openRelease();
    expect(await f.answer('r1')).toBe('204:204');
    w.close();
  }, 10_000);

  it('paused in the user window, a release opening during the lookup: counted for the user window, not the release', async () => {
    const { f, g, doc } = await slow({ windowMinMs: 50, windowCapMs: 10_000 });
    g.armUser();
    g.noteUserAction('click');
    doc('r1');
    g.closeUser();
    const w = g.openRelease();
    expect(await f.answer('r1')).toBe('Fetch.continueRequest');
    expect(g.inFlight()).toBe(0);
    w.close();
  }, 10_000);

  it('paused in an earlier release: its response does not close the next one', async () => {
    const { f, g, doc } = await slow({ windowMinMs: 50, windowCapMs: 10_000 });
    const w1 = g.openRelease();
    doc('r1');
    w1.close();
    let closed = false;
    const w2 = g.openRelease();
    void w2.closed.then(() => (closed = true));
    await f.answer('r1');
    f.respond('r1');
    await new Promise((r) => setTimeout(r, 150));
    expect([g.window, closed]).toEqual(['release', false]);
    w2.close();
  }, 10_000);
});

describe('blocks: the app itself (API or web) on loopback', () => {
  const g = new Gate({ appPorts: [3430, 4200] });
  it.each([
    ['http://127.0.0.1:3430/api/apply/basics', true],
    ['http://localhost:3430/', true],
    ['http://LOCALHOST.:3430/x', true],
    ['http://app.localhost:4200/', true],
    ['http://127.9.8.7:4200/', true],
    ['http://2130706433:3430/', true],
    ['http://0x7f.1:3430/', true],
    ['http://0.0.0.0:3430/', true],
    ['http://[::1]:3430/', true],
    ['http://[::]:4200/', true],
    ['http://[::ffff:127.0.0.1]:3430/', true],
    ['https://127.0.0.1:4200/', true],
    // another loopback port: only its /api/ (a web dev server's proxy on a port not in the list)
    ['http://127.0.0.1:4290/api/apply/answers', true],
    // Vite proxies by plain '/api' prefix: every spelling that reaches it is blocked
    ['http://127.0.0.1:4290/api', true],
    ['http://127.0.0.1:4290/api?x=1', true],
    ['http://127.0.0.1:4290/apix', true],
    ['http://127.0.0.1:4290/api%2Fapply%2Fbasics', true],
    ['http://127.0.0.1:4290/form', false],
    ['http://127.0.0.1:41234/', false],
    ['http://127.0.0.1/', false],
    // not loopback, whatever the port or path
    ['http://10.0.0.1:3430/api/x', false],
    ['https://acme.example:3430/api/x', false],
    ['https://127.0.0.1.example:3430/', false],
    ['data:text/html,x', false],
  ])('%s -> %s', (url, out) => expect(g.blocks(url)).toBe(out));
  it('a gate given no app ports blocks nothing here (the gate specs and the API-guard arm)', () => {
    expect(new Gate().blocks('http://127.0.0.1:3430/')).toBe(false);
    expect(new Gate().blocks('http://127.0.0.1:3430/api/apply')).toBe(false);
    expect(new Gate({ appPorts: [] }).blocks('http://127.0.0.1:3430/api/apply')).toBe(true);
  });
  it('an unparsable URL is blocked (fail closed)', () => expect(g.blocks('http://[zz/')).toBe(true));
});
