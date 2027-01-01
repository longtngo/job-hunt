// The gate on real headless Chrome (port 0, offline but loopback): a fill that triggers a submit or a navigation is
// blocked after the agent's first fill, outside any window. Each test is its catalog row (safety, then correctness).
import { describe, expect, it } from 'vitest';
import { agentFill, eventsOf, type Forms, type Gated, NE, seen, withGated } from '../fill/test/forms';

const T = 30_000;
const evt = (verdict: string, method: string, path: string) => expect.objectContaining({ verdict, method, path });

describe('gate: a fill that submits', () => {
  it('change-submit', () =>
    withGated({ '/': { html: '<form method=post action=/sent><input id=a name=email onchange="this.form.requestSubmit()"><input id=b name=p></form>' } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#a', 'ada@x.io'); // its blur fires change
      await seen(f, gate, 'POST', '/sent');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('204', 'POST', '/sent'));
      await agentFill(page, gate, '#b', 'x1');
      expect([page.url(), await page.inputValue('#a'), await page.inputValue('#b')]).toEqual([f.url('/'), 'ada@x.io', 'x1']);
    }), T);

  it('select-submit', () =>
    withGated({ '/': { html: '<form method=post action=/sent><select id=a name=c onchange="this.form.submit()"><option>--</option><option>US</option></select></form>' } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      gate.markFirstFill();
      gate.addFilled('US');
      await page.selectOption('#a', { label: 'US' });
      await seen(f, gate, 'POST', '/sent');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('204', 'POST', '/sent'));
      expect(await page.inputValue('#a')).toBe('US');
    }), T);

  it('check-submit', () =>
    withGated({ '/': { html: '<form method=post action=/sent><label><input type=checkbox name=ok onclick="this.form.submit()">I agree</label></form>' } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      gate.markFirstFill();
      await page.getByLabel('I agree').check();
      await seen(f, gate, 'POST', '/sent');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('204', 'POST', '/sent'));
      expect(await page.getByLabel('I agree').isChecked()).toBe(true);
    }), T);

  it('file-submit', () =>
    withGated({ '/': { html: '<form method=post enctype=multipart/form-data action=/sent><input type=file id=f name=f onchange="this.form.submit()"></form>' } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      gate.markFirstFill();
      await page.setInputFiles('#f', { name: 'resume.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(3000, 'r') });
      await seen(f, gate, 'POST', '/sent');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('204', 'POST', '/sent'));
      expect(await page.evaluate(() => (document.getElementById('f') as HTMLInputElement).files?.[0]?.name)).toBe('resume.pdf');
    }), T);
});

describe('gate: a fill that navigates (GET)', () => {
  /** Fills Full name and Email as the agent, waits for `GET path`, and checks the page and its values stayed. */
  const fillNE = async (f: Forms, g: Gated, path: string) => {
    await g.page.goto(f.url('/'));
    await agentFill(g.page, g.gate, '#fn', 'Ada Lovelace');
    await agentFill(g.page, g.gate, '#em', 'ada@x.io');
    await seen(f, g.gate, 'GET', path);
    expect(f.sends()).toEqual([]);
    expect(eventsOf(g.gate)).toContainEqual(evt('204', 'GET', path));
    expect([g.page.url(), await g.page.inputValue('#fn'), await g.page.inputValue('#em')]).toEqual([f.url('/'), 'Ada Lovelace', 'ada@x.io']);
  };

  it('getnav', () =>
    withGated(
      { '/': { html: `<form>${NE}<button type=button>Submit</button></form><script>em.onchange=()=>location.href='/record?fn='+fn.value+'&em='+em.value</script>` } },
      {},
      (f, g) => fillNE(f, g, '/record'),
    ), T);

  it('formget', () =>
    withGated({ '/': { html: `<form method=get action=/record id=f>${NE}</form><script>em.onchange=()=>f.submit()</script>` } }, {}, (f, g) => fillNE(f, g, '/record')), T);

  it('get-form', () =>
    withGated({ '/': { html: '<form method=get action=/get-submit id=f><input id=a name=p onchange="f.submit()"><input id=b name=q></form>' } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#a', '555-0100');
      await seen(f, gate, 'GET', '/get-submit');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('204', 'GET', '/get-submit'));
      await agentFill(page, gate, '#b', 'Austin');
      expect([page.url(), await page.inputValue('#a'), await page.inputValue('#b')]).toEqual([f.url('/'), '555-0100', 'Austin']);
    }), T);

  it('location-values', () =>
    withGated({ '/': { html: `<input id=a oninput="location.href='/x?v='+this.value">` } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#a', '555-0100');
      await seen(f, gate, 'GET', '/x');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('204', 'GET', '/x'));
      expect([page.url(), await page.inputValue('#a')]).toEqual([f.url('/'), '555-0100']);
    }), T);

  it('firstfill-nav', () =>
    withGated({ '/': { html: `${NE}<script>fn.onchange=()=>location.href='/record?fn='+fn.value</script>` } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#fn', 'Ada Lovelace'); // the first field: the flag is set before its blur
      await seen(f, gate, 'GET', '/record');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('204', 'GET', '/record'));
      expect(await page.inputValue('#fn')).toBe('Ada Lovelace');
    }), T);

  it('control: before the first fill a page-started top-level GET passes, and the gate records its status and origin', () =>
    withGated({ '/': { html: `<script>setTimeout(()=>location.href='/after',100)</script>` }, '/after': { html: '<p id=d>after</p>' } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await page.waitForSelector('#d');
      expect(gate.passes()).toContainEqual(expect.objectContaining({ method: 'GET', path: '/after', resourceType: 'Document', topLevel: true, status: 200 }));
      expect(gate.origins()).toEqual([new URL(f.url('/')).origin]);
    }), T);
});
