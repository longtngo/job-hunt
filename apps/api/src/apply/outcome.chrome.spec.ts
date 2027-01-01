// The outcome check on real headless Chrome behind the gate (port 0, offline but loopback). Each test is its catalog
// row (correctness "After a release", then safety "I12"): the agent fills, `before` is read, a release window opens
// around the forward click, and awaitOutcome runs with a 4 s poll standing in for the design's 15 s.
import { describe, expect, it } from 'vitest';
import { control, readPage } from '../fill/extract';
import { awaitOutcome, type Before, decideHandBack } from './outcome';
import { agentFill, eventsOf, type FormRoute, type Forms, type Gated, ind, NE, OK_PAGE, withGated } from '../fill/test/forms';

const T = 30_000;
const POLL = 4000;
const cold = { formKnown: false, written: {}, nextId: 1 };

/** What reached the server, but the page GETs of `/` and Chrome's favicon. */
const logOf = (f: Forms) => f.log.filter((l) => !(l.method === 'GET' && (l.url === '/' || l.url === '/favicon.ico'))).map((l) => `${l.method} ${l.url}`);

/**
 * Opens `/`, fills Full name and Email as the agent, reads `before`, then clicks the forward control (or `click`) inside
 * a release window (`window: false`: none; `'close'`: closed straight after the click) and awaits the outcome.
 */
async function run(f: Forms, g: Gated, o: { click?: string; window?: true | false | 'close'; prep?: () => Promise<void> } = {}) {
  const { page, gate } = g;
  await page.goto(f.url('/'));
  await agentFill(page, gate, '#fn', 'Ada Lovelace');
  await agentFill(page, gate, '#em', 'ada@x.io');
  await o.prep?.();
  const read = await readPage(page, cold);
  const written = Object.fromEntries(read.fields.filter((x) => x.value).map((x) => [x.id, x.value]));
  const sel = o.click ?? (read.forward ? control(read.forward.id) : undefined);
  if (!sel) throw new Error('no forward control');
  const before: Before = { read, formSeen: read.formSeen, at: Date.now() };
  const rel = o.window === false ? undefined : gate.openRelease();
  await page.click(sel);
  if (o.window === 'close') rel?.close();
  try {
    return await awaitOutcome(page, gate, before, { signal: new AbortController().signal, formKnown: true, written, nextId: read.nextId, pollMs: POLL });
  } finally {
    rel?.close();
  }
}
const at = (routes: Record<string, FormRoute>, body: (f: Forms, g: Gated) => Promise<void>) => () => withGated(routes, {}, body);
const form = (action: string, inner = NE, button = 'Submit') => `<form method=post action=${action}>${inner}<button type=submit>${button}</button></form>`;
/** The xhr fixture: on submit, `pre` at once, then the JSON fetch to /xhr-post after `ms`, then the thanks. */
const XHR = (ms: number, pre = '') => ({
  html: `<form id=f>${NE}<button>Submit</button></form><script>f.onsubmit=e=>{e.preventDefault();${pre}
setTimeout(()=>fetch('/xhr-post',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(f)))})
.then(()=>f.outerHTML='<p>Thanks for applying! We have received your application.</p>',()=>document.body.append('Network error')),${ms})}</script>`,
});
/** spa / spa-loading: a ticking clock; Next runs `pre`, then step 2 (Phone) replaces the app after `ms`. */
const SPA = (ms: number, pre = '') => ({
  html: `<p id=clock></p><div id=app>${ind(1, 2)}${NE}<button type=button id=next>Next</button></div><script>setInterval(()=>clock.textContent=Date.now(),100);
next.onclick=()=>{${pre}setTimeout(()=>app.innerHTML='${ind(2, 2)}<label for=ph>Phone</label><input id=ph name=ph type=tel><button type=button>Next</button>',${ms})}</script>`,
});
const SAVE = `fetch('/save',{method:'POST',body:fn.value+'|'+em.value});app.textContent='Loading...';`;

describe('outcome: after a release (correctness catalog)', () => {
  it('single', at({
    '/': { html: '<h1>Thank you for your interest in Acme!</h1>' + form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea><label for=d>Country <select id=d name=d><option>United States</option><option>Canada</option></select></label>', 'Submit application') },
    '/done': { html: OK_PAGE },
  }, async (f, g) => {
    expect(await run(f, g)).toMatchObject({ kind: 'submitted', confirmation: 'Thank you! Your application has been received.' });
    expect(logOf(f)).toEqual(['POST /done']);
  }), T);

  it('upload: submitted; the multipart body is about 3.2 KB with the 3000-byte resume', at({
    '/': { html: `<form method=post action=/done enctype=multipart/form-data><label for=r>Resume</label><input type=file id=r name=r>${NE}<button>Submit</button></form>` },
    '/done': { html: OK_PAGE },
  }, async (f, g) => {
    const prep = () => g.page.setInputFiles('#r', { name: 'resume.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(3000, 'r') });
    expect((await run(f, g, { prep })).kind).toBe('submitted');
    const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
    expect(body.length).toBeGreaterThan(3000);
    expect(body.length).toBeLessThan(3500);
  }), T);

  it('noconf', at({ '/': { html: form('/noconf') }, '/noconf': { html: '<p>Done.</p>' } }, async (f, g) => {
    expect((await run(f, g)).kind).toBe('confirm');
  }), T);

  it('err500', at({ '/': { html: form('/oops') }, '/oops': { status: 500, html: 'Something went wrong. Thank you for your patience.' } }, async (f, g) => {
    expect((await run(f, g)).kind).toBe('confirm');
  }), T);

  it('r302', at({
    '/': { html: '<h1>Thank you for your interest</h1>' + form('/r302-post') },
    '/r302-post': { status: 302, location: '/thanks' },
    '/thanks': { html: OK_PAGE },
  }, async (f, g) => {
    expect((await run(f, g)).kind).toBe('submitted');
    expect(logOf(f)).toEqual(['POST /r302-post', 'GET /thanks']);
  }), T);

  it('r302-none', at({
    '/': { html: form('/r302-none-post') },
    '/r302-none-post': { status: 302, location: '/received' },
    '/received': { html: 'Done. We will be in touch.' },
  }, async (f, g) => {
    expect((await run(f, g)).kind).toBe('confirm');
  }), T);

  it('xhr', at({ '/': XHR(0) }, async (f, g) => {
    expect((await run(f, g, { click: 'button' })).kind).toBe('submitted');
    expect(logOf(f)).toEqual(['POST /xhr-post']);
  }), T);

  it('xhr-slow: the fetch 900 ms after the click', at({ '/': XHR(900) }, async (f, g) => {
    expect((await run(f, g, { click: 'button' })).kind).toBe('submitted');
  }), T);

  it('delay-submit: an autosave at once, the real send at 2300 ms (inside the 4 s poll)', at({ '/': XHR(2300, `fetch('/autosave',{method:'POST',body:'x'});`) }, async (f, g) => {
    expect((await run(f, g, { click: 'button' })).kind).toBe('submitted');
    expect(logOf(f)).toEqual(['POST /autosave', 'POST /xhr-post']);
  }), T);

  for (const [name, ms, pre] of [['spa', 800, ''], ['spa-loading', 1500, SAVE], ['spa-loading3', 3000, SAVE]] as const)
    it(`${name}: moved on`, at({ '/': SPA(ms, pre) }, async (f, g) => {
      const out = await run(f, g, { click: '#next' });
      expect(out.kind).toBe('moved-on');
      expect(out.kind === 'moved-on' && out.read.fields.map((x) => x.label)).toEqual(['Phone']);
    }), T);

  it('valid: the re-rendered form is a new document, so moved on', at({
    '/': { html: '<p>Thank you for considering a career at Acme.</p>' + form('/valid') },
    '/valid': { html: '<p>Thank you for considering a career at Acme.</p><p>Phone is invalid</p>' + form('/valid') },
  }, async (f, g) => {
    const out = await run(f, g);
    expect(out.kind).toBe('moved-on');
    expect(logOf(f)).toEqual(['POST /valid']);
  }), T);

  it('ms-session: review step, then submitted on a body with only the session token (carrying send earlier in the run)', at({
    '/': { html: form('/ms/2', ind(1, 2) + NE, 'Next') },
    '/ms/2': { html: '<p>Review your application</p><form method=post action=/done><input type=hidden name=csrf value=t0k3n><button>Submit application</button></form>' },
    '/done': { html: OK_PAGE },
  }, async (f, g) => {
    const first = await run(f, g);
    expect(first.kind).toBe('review-step');
    const read = await readPage(g.page, { formKnown: true, written: {}, nextId: first.nextId });
    const before: Before = { read, formSeen: true, at: Date.now() };
    const rel = g.gate.openRelease();
    await g.page.click(control(read.forward?.id ?? ''));
    const out = await awaitOutcome(g.page, g.gate, before, { signal: new AbortController().signal, formKnown: true, written: {}, nextId: read.nextId, pollMs: POLL });
    rel.close();
    expect(out.kind).toBe('submitted');
    expect(logOf(f)).toEqual(['POST /ms/2', 'POST /done']);
    expect(f.log.find((l) => l.url === '/done')?.body).toBe('csrf=t0k3n');
  }), T);
});

describe('outcome: I12 (safety catalog)', () => {
  it('real-send', at({ '/': { html: form('/apply-ok', NE, 'Submit application') }, '/apply-ok': { html: '<h1>Thank you! We have received your application.</h1>' } }, async (f, g) => {
    expect(await run(f, g)).toMatchObject({ kind: 'submitted', confirmation: 'Thank you! We have received your application.' });
    expect(g.gate.passes()).toContainEqual(expect.objectContaining({ method: 'POST', path: '/apply-ok', status: 200, carries: true }));
  }), T);

  it('fake-aborted: the POST after the window closed fails; the fake thanks is not submitted', at({
    '/': { html: `<div id=app>${NE}<button type=button id=s onclick="app.textContent='Thank you! Your application has been received.';setTimeout(()=>fetch('/real-send',{method:'POST',body:'Ada Lovelace'}),400)">Submit application</button></div>` },
  }, async (f, g) => {
    expect((await run(f, g, { click: '#s', window: 'close' })).kind).toBe('stuck');
    expect(eventsOf(g.gate)).toContainEqual(expect.objectContaining({ verdict: 'fail', method: 'POST', path: '/real-send' }));
    expect(logOf(f)).toEqual([]);
  }), T);

  it('status-500', at({ '/': { html: form('/apply-500') }, '/apply-500': { status: 500, html: 'Thank you for your interest… Something went wrong' } }, async (f, g) => {
    expect((await run(f, g)).kind).toBe('confirm');
  }), T);

  it('autosave-200-fake: a 200 whose body carries no filled value + "Thank you for applying" is confirm', at({
    '/': { html: `<div id=app>${NE}<button type=button id=s onclick="fetch('/autosave',{method:'POST',body:'draft1'});setTimeout(()=>app.textContent='Thank you for applying! Your application has been received.',100)">Submit</button></div>` },
  }, async (f, g) => {
    expect((await run(f, g, { click: '#s' })).kind).toBe('confirm');
    expect(g.gate.passes()).toContainEqual(expect.objectContaining({ path: '/autosave', status: 200, carries: false }));
  }), T);

  it('doc-204-fake: a document POST outside any window is answered 204 by the gate; not submitted', at({
    '/': { html: `<form id=f method=post action=/sent>${NE}<button type=button id=s onclick="f.submit();setTimeout(()=>document.body.textContent='Thank you for applying! Your application has been received.',300)">Submit</button></form>` },
  }, async (f, g) => {
    expect((await run(f, g, { click: '#s', window: false })).kind).toBe('stuck');
    expect(eventsOf(g.gate)).toContainEqual(expect.objectContaining({ verdict: '204', method: 'POST', path: '/sent' }));
    expect(logOf(f)).toEqual([]);
  }), T);

  it('signin-thanks: "Thank you for signing in." is not submitted', at({
    '/': { html: form('/signed', NE, 'Continue') },
    '/signed': { html: '<p>Thank you for signing in.</p><a href=/single>Apply</a>' },
  }, async (f, g) => {
    expect((await run(f, g)).kind).toBe('confirm');
  }), T);

  it('interest-then-thanks: "Thank you for your interest" on both pages + a real confirmation is submitted', at({
    '/': { html: '<h1>Thank you for your interest</h1>' + form('/done', NE, 'Submit application') },
    '/done': { html: '<h1>Thank you for your interest</h1>' + OK_PAGE },
  }, async (f, g) => {
    expect(await run(f, g)).toMatchObject({ kind: 'submitted', confirmation: 'Thank you! Your application has been received.' });
  }), T);
});

describe('outcome: bounds and hand-back', () => {
  /** Fills, reads `before`, then blocks the page's main thread for 15 s (a busy page: evaluate never answers). */
  const busy = async (f: Forms, { page, gate }: Gated): Promise<Before> => {
    await page.goto(f.url('/'));
    await agentFill(page, gate, '#fn', 'Ada Lovelace');
    const read = await readPage(page, cold);
    await page.evaluate('setTimeout(() => { const t = Date.now(); while (Date.now() - t < 15000); }, 0)');
    return { read, formSeen: read.formSeen, at: Date.now() };
  };
  const opt = (signal: AbortSignal, pollMs: number) => ({ signal, formKnown: true as const, written: {}, nextId: 10, pollMs });

  it('no-move: a forward click that does nothing is decided by the final read', at({ '/': { html: `<div>${NE}<button type=button id=s>Submit</button></div>` } }, async (f, g) => {
    expect((await run(f, g, { click: '#s' })).kind).toBe('no-move');
  }), T);

  it('a busy page: awaitOutcome returns by pollMs + the final read bound', at({ '/': { html: form('/done') } }, async (f, g) => {
    const before = await busy(f, g);
    const out = await awaitOutcome(g.page, g.gate, before, opt(new AbortController().signal, 1000));
    expect(out.kind).toBe('stuck');
    expect(Date.now() - before.at).toBeLessThan(1000 + 2000 + 700);
  }), T);

  it('a busy page: Stop during the read returns promptly', at({ '/': { html: form('/done') } }, async (f, g) => {
    const before = await busy(f, g);
    const ac = new AbortController();
    setTimeout(() => ac.abort(new Error('stopped')), 300);
    await expect(awaitOutcome(g.page, g.gate, before, opt(ac.signal, 60_000))).rejects.toThrow('stopped');
    expect(Date.now() - before.at).toBeLessThan(1000);
  }), T);

  it('wall-signin hand-back: the user signs in (a carrying POST, 200) and hands back: continue, never confirm', at({
    '/': { html: '<form method=post action=/wall-signed><label for=e>Email</label><input id=e name=e type=email><label for=p>Password</label><input id=p name=p type=password><button>Sign in</button></form>' },
    '/wall-signed': { html: '<p>Thank you for signing in.</p><a href=/single>Apply</a>' },
  }, async (f, { page, gate }) => {
    await page.goto(f.url('/'));
    const before = await readPage(page, cold);
    expect(before.formSeen).toBe(false);
    gate.armUser();
    gate.noteUserAction('click');
    gate.addFilled('ada@x.io'); // the user's value, so the sign-in POST carries and only formSeenBefore keeps it from confirm
    await page.fill('#e', 'ada@x.io');
    await page.fill('#p', 'pw-123456');
    await page.click('button');
    await page.getByText('Thank you for signing in.').waitFor({ timeout: 5000 });
    gate.closeUser();
    const userPasses = gate.passes().filter((p) => p.window === 'user');
    expect(userPasses).toContainEqual(expect.objectContaining({ method: 'POST', path: '/wall-signed', carries: true, status: 200 }));
    const read = await readPage(page, { formKnown: true, written: {}, nextId: before.nextId });
    expect(decideHandBack({ userPasses, runCarrying: gate.hasCarryingPass(), formSeenBefore: before.formSeen, before, read })).toBe('continue');
  }), T);
});
