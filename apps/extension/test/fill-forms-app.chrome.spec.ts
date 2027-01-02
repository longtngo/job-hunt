// A whole form when the person, the app or the job is not in the simple state (real Chrome, the real API). See fill-forms.ts.
import { describe, expect, it } from 'vitest';
import { pages, said, fileIn, EMAIL, PDF, ASHBY, LEVER, GH_EMBED, GH_NEW, wait, api, load, press, when, named, entry, ours, click, sent, ASHBY_FORM, LEVER_FORM, GH_FORM, holds, essays, holdPolls, until, withoutEssays, setup } from './fill-forms';

describe('whole application forms against the real API (real Chrome)', () => {
  setup();

  // In a frame from another site Chrome counts our own bar over any part of the frame as covering everything in it, so
  // the tags there are guarded without its word on that (press-guard.ts).
  it('Looks right is pressed in a company’s frame that our bar lies over', async () => {
    const o = await load(GH_EMBED, true, 0);
    await press(o);
    const done = await named(o, 'done');
    await click(o, { k: 'next' });
    await click(o, { label: /^Looks right: / }, true);
    await when(o, (s) => s.counts.check === done.counts.check - 1, 10_000);
  }, 60_000);

  // A drop box named "Résumé", whose site reads the file and fills the form by itself (Rippling, backlog 302).
  it('a drop box named with accents gets the resume, and the site that then fills fields from it breaks nothing', async () => {
    const was = pages[LEVER];
    pages[LEVER] = `<!doctype html><title>Acme</title><form id="application-form">
      <div><label for="n">Full name*</label><input id="n" name="name" required></div>
      <div><label for="e">Email*</label><input id="e" type="email" name="email" required></div>
      <div><label for="c">Current company</label><input id="c" name="company"></div>
      <div><label for="r">R\u00e9sum\u00e9*</label><p>The r\u00e9sum\u00e9 will be parsed to fill in the application details</p>
        <div role="button" tabindex="0" style="position:relative;padding:20px;border:1px dashed">Drop or select (.doc / .docx / .pdf)<input id="r" type="file" required accept=".doc,.docx,.pdf" style="position:absolute;inset:0;opacity:0"></div></div>
      <button>Submit</button></form><script>window.__sent=[];document.forms[0].onsubmit=(e)=>{e.preventDefault();__sent.push(1)};
      r.onchange=()=>setTimeout(()=>{for(const [el,v] of [[n,'N. OKAFOR'],[c,'Parsed Inc']]){el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));}},300);</script>`;
    const o = await load(LEVER);
    pages[LEVER] = was;
    await press(o);
    const done = await named(o, 'done');
    await wait(1_000);
    expect(entry(done, 'Résumé')).toMatchObject({ state: 'yours', required: true });
    expect(await fileIn(o)).toMatchObject({ bytes: Array.from(PDF) });
    // What the site took from the file stands beside ours, and the run is still a finished one.
    expect(await o.frame.evaluate(() => ['n', 'e', 'c'].map((i) => (document.getElementById(i) as HTMLInputElement).value))).toEqual(['N. OKAFOR', EMAIL, 'Parsed Inc']);
    expect((await said(o)).at(-1)!.name).toBe('done');
    expect(await sent(o)).toEqual([]);
  }, 60_000);

  it('two tabs at once: each gets its own job and its own values', async () => {
    const [a, b] = [await load(ASHBY), await load(LEVER)];
    await Promise.all([press(a), press(b)]);
    for (const [o, v] of [[a, ASHBY_FORM], [b, LEVER_FORM]] as const) {
      await named(o, 'done');
      await o.page.bringToFront();
      expect(await holds(o)).toEqual(v.filled);
      const forJob = (await ours(o, 0)).find((d) => d.k === 'for')!.data;
      expect(forJob).toContain(new URL(v.url).host);
      expect(await sent(o)).toEqual([]);
    }
  }, 60_000);

  it('Stop while the long answers are written, then Try again writes them', async () => {
    const release = await holdPolls();
    try {
      const o = await load(ASHBY);
      await press(o);
      await when(o, (s) => entry(s, 'Name').state === 'yours' && essays(s).every((e) => e.state === 'writing'));
      // All the details stand in the form: on a busy machine Stop came before the last of them, which it then drops.
      await until(() => holds(o), (v) => Object.keys(withoutEssays).every((k) => k in v));
      await click(o, { k: 'stop' });
      await named(o, 'stopped');
      await release();
      await wait(2_000);
      expect(await holds(o)).toEqual(withoutEssays);
      await click(o, { k: 'retry' });
      await when(o, (s) => s.name === 'done' && essays(s).every((e) => e.state === 'ai'));
      expect(await holds(o)).toEqual(ASHBY_FORM.filled);
      expect(await sent(o)).toEqual([]);
    } finally {
      await release();
    }
  }, 60_000);

  it('the app stopped mid-run and started again: said, and Try again writes the long answers', async () => {
    const release = await holdPolls();
    try {
      const o = await load(ASHBY);
      await press(o);
      await when(o, (s) => entry(s, 'Name').state === 'yours' && essays(s).every((e) => e.state === 'writing'));
      await api.stop();
      await release();
      await when(o, (x) => essays(x).every((e) => e.why === 'unreached'));
      expect(await holds(o)).toEqual(withoutEssays);
      await api.start();
      await click(o, { k: 'retry' });
      await when(o, (s) => s.name === 'done' && essays(s).every((e) => e.state === 'ai'));
      expect(await holds(o)).toEqual(ASHBY_FORM.filled);
      expect(await sent(o)).toEqual([]);
    } finally {
      await release();
      await api.stop();
      await api.start();
    }
  }, 90_000);

  it('a job not in Job hunt: Add to Job hunt, then the long answers come in', async () => {
    const o = await load(GH_NEW, true);
    await press(o);
    const done = await named(o, 'done');
    expect(essays(done).map((e) => [e.state, e.why])).toEqual([['left', 'needs-job'], ['left', 'needs-job']]);
    const jobs = async () => JSON.stringify(await api.call('jobs'));
    expect(await jobs()).not.toContain('4002');
    await click(o, { k: 'job' });
    await when(o, (s) => essays(s).every((e) => e.state === 'ai'), 60_000);
    expect(await holds(o)).toEqual(GH_FORM.filled);
    // The posting's own link, not the company's page around it.
    expect(await jobs()).toContain('greenhouse.io/acme/jobs/4002');
    expect(await jobs()).not.toContain('/careers');
    expect(await sent(o)).toEqual([]);
  }, 90_000);
});
