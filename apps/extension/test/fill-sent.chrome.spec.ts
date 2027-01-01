// A form the person submits after Fill the form (real Chrome, backlog 287): real presses, real submits and real page changes, at the vendors' addresses
// answered here. What the worker makes of each is fill/sent.spec.ts's.
import { describe, expect, it } from 'vitest';
import { app, CV, DOC, EMAIL, GH, h, input, LEVER, NAME, page, setup, until, UUID, wait, WHY, command, tabOf, docsOf } from './fill-run';

const HEAD = '<!doctype html><meta charset="utf-8"><title>Apply</title>';
const THANKS = `${HEAD}<h1>Application submitted!</h1>`;
const LV = LEVER(1);
const JOB = LV.replace(/\/apply$/, '');
const leverForm = (inner = NAME + EMAIL + WHY, script = '') => `${HEAD}<form id="f" method="post" action="${JOB}/thanks">${inner}${CV}<button>Submit application</button></form>${script}`;
const sends = () => h.worker.evaluate(async () => (((await chrome.storage.local.get('sends'))['sends'] ?? []) as { state: string }[]).map((s) => s.state));
const states = (want: string[]) => until(sends, (s) => s.join() === want.join());

/** The form at Lever's own address, filled. `posts`: what reached the site. */
async function lever(html = leverForm(), answer: (url: string) => { status?: number; body: string } = () => ({ body: THANKS })) {
  const posts: string[] = [];
  await page.route('https://jobs.lever.co/**', (r) => {
    const q = r.request();
    if (q.method() === 'POST') posts.push(q.postData() ?? '');
    return r.fulfill({ contentType: 'text/html; charset=utf-8', ...(q.url() === LV && q.method() === 'GET' ? { body: html } : answer(q.url())) });
  });
  await page.goto(LV);
  await filled();
  return posts;
}
async function filled(frames = 1): Promise<void> {
  app.state.answers = { 'Full name': 'Ada Lovelace', Email: 'ada@example.com', 'Why us': { ai: 'Because of the engines.' } };
  const tabId = await tabOf();
  await until(() => docsOf(tabId), (d) => d.length === frames);
  await command(tabId);
  const doc = page.frames().at(-1)!;
  await until(() => doc.evaluate(() => (document.querySelector('[name=why]') as HTMLTextAreaElement).value), (v) => v !== '');
  await wait(500);
}

describe('a form submitted after Fill the form (real Chrome)', () => {
  setup();
  const clean = async () => h.worker.evaluate(() => chrome.storage.local.remove('sends'));

  it('the page leaves at once: what stood in it at the press is told once, as the site confirms; the page is shown none of it', async () => {
    await clean();
    const posts = await lever();
    await page.fill('[name=why]', 'My own words.');
    await page.click('text=Submit application');
    await states(['done']);
    expect(posts).toHaveLength(1);
    expect(app.state.sent).toMatchObject([{ confirmed: 'site', pageUrl: LV, answers: [
      { label: 'Full name', value: 'Ada Lovelace', from: 'details' }, { label: 'Email', value: 'ada@example.com' }, { label: 'Why us', value: 'My own words.', long: true, from: 'ai', changed: true }, { label: 'CV', value: '' },
    ] }]);
    expect(await page.evaluate(() => document.documentElement.outerHTML + JSON.stringify(Object.keys(window).filter((k) => k.startsWith('jh'))))).not.toMatch(/own words|"jh/);
  });

  it('a read-only list box the person chose in is told with its answer (backlog 301)', async () => {
    await clean();
    const box = '<label for="nb">Notice period *</label><input id="nb" role="combobox" aria-haspopup="listbox" type="text" readonly onclick="this.value=\'2 weeks\'">';
    await lever(leverForm(NAME + EMAIL + WHY + box));
    await page.click('#nb');
    await page.click('text=Submit application');
    await states(['done']);
    expect(app.state.sent[0].answers).toContainEqual(expect.objectContaining({ label: 'Notice period', value: '2 weeks' }));
  });

  it('Enter in a line sends it just so', async () => {
    await clean();
    await lever();
    await page.press('[name=email]', 'Enter');
    await states(['done']);
    expect(app.state.sent).toHaveLength(1);
  });

  it('a field left empty: the browser stops it, and nothing is told until it goes', async () => {
    await clean();
    const posts = await lever(leverForm(NAME + EMAIL + WHY + input('Phone', 'phone')));
    await page.click('text=Submit application');
    await states(['refused']);
    await page.fill('[name=phone]', '555');
    await page.click('text=Submit application');
    await states(['done']);
    expect(posts).toHaveLength(1);
    expect(app.state.sent).toMatchObject([{ confirmed: 'site' }]);
    expect(app.state.sent[0].answers).toContainEqual(expect.objectContaining({ label: 'Phone', value: '555' }));
  });

  it('the server answers with an error at another address: not told as sent', async () => {
    await clean();
    await lever(leverForm().replace('/thanks"', '/apply/error"'), () => ({ status: 500, body: `${HEAD}<h1>Something went wrong</h1>` }));
    await page.click('text=Submit application');
    await states(['unclear']);
    await until(() => app.state.sent.length, (n) => n === 1);
    expect(app.state.sent.map((s) => s.confirmed)).toEqual([null]);
  });

  it.each([
    ['clicks the button itself', `document.querySelector('button').click()`],
    ['submits the form itself', `document.getElementById('f').submit()`],
    ['goes to the confirmation page', `location.href = '${JOB}/thanks'`],
    ['makes up a press', `document.querySelector('button').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))`],
  ])('a page that %s moves no job: it is asked, with no answers', async (_n, code) => {
    await clean();
    await lever();
    await page.evaluate(code);
    await states(['unclear']);
    await until(() => app.state.sent.length, (n) => n === 1);
    expect(app.state.sent).toMatchObject([{ confirmed: null, answers: [] }]);
  });

  it('a confirmation page opened in a tab with no fill is nothing', async () => {
    await clean();
    await page.route('https://jobs.lever.co/**', (r) => r.fulfill({ contentType: 'text/html', body: THANKS }));
    await page.goto(`${JOB}/thanks`);
    await wait(1_500);
    expect(await sends()).toEqual([]);
    expect(app.state.sent).toEqual([]);
  });

  it('Ashby: the page stays, and its own box says so; a code, a password and a self-ID answer are not told', async () => {
    await clean();
    const url = `https://jobs.ashbyhq.com/acme/${UUID}1/application`;
    await h.worker.evaluate(async () => {
      const { fillSites } = await chrome.storage.local.get('fillSites');
      await chrome.storage.local.set({ fillSites: [...(fillSites as string[]), 'https://jobs.ashbyhq.com acme'] });
    });
    const private_ = input('Gender', 'gender', 'value="Woman"') + input('Password', 'pw', 'type="password" value="hunter22"') + input('Security code', 'code', 'value="123456"');
    await page.route('https://jobs.ashbyhq.com/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: `${HEAD}<div id="root"><form id="f">${NAME + EMAIL + WHY + private_ + CV}<button type="button">Submit Application</button></form></div>
      <script>document.querySelector('button').onclick = () => setTimeout(() => { document.getElementById('root').innerHTML = '<div class="_success_1 ashby-application-form-success-container"><h2>Success</h2></div>' }, 800)</script>` }));
    await page.goto(url);
    await filled();
    await page.click('text=Submit Application');
    await states(['sending']);
    await states(['done']);
    expect(app.state.sent).toMatchObject([{ confirmed: 'site', pageUrl: url, selfId: 1 }]);
    expect(JSON.stringify(app.state.sent)).not.toMatch(/Woman|hunter22|123456|Gender|Password/);
  });

  it("a form in the vendor's frame on a company's page", async () => {
    await clean();
    const gh = GH(7);
    await page.route('https://job-boards.greenhouse.io/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: r.request().url() === gh
      ? `${HEAD}<form id="f" method="post" action="https://job-boards.greenhouse.io/acme/jobs/7/confirmation">${NAME + EMAIL + WHY + CV}<button>Submit application</button></form>` : THANKS }));
    app.state.pages['/careers'] = `${DOC}<h1>Careers</h1><iframe src="${gh}" width="800" height="700"></iframe>`;
    await page.goto(`${app.state.origin}/careers`);
    await filled(2);
    await page.frames()[1].click('text=Submit application');
    await states(['done']);
    expect(app.state.sent).toMatchObject([{ confirmed: 'site', pageUrl: `${app.state.origin}/careers`, frameUrl: gh }]);
  });

  it('a form in steps: both are told, and only the last press is the send', async () => {
    await clean();
    await lever(leverForm(`<div id="s1">${NAME + EMAIL + WHY}</div><div id="s2"></div>`, `<script>
      const b = document.querySelector('button'); b.type = 'button'; b.textContent = 'Next';
      b.onclick = () => { b.onclick = null; s1.innerHTML = ''; s2.innerHTML = '<label>Notice<input name="notice"></label>'; setTimeout(() => { b.type = 'submit'; b.textContent = 'Submit application' }, 100) };
    </script>`));
    await page.click('text=Next');
    await page.fill('[name=notice]', 'Two weeks');
    expect(await sends()).toEqual([]);
    await page.click('text=Submit application');
    await states(['done']);
    expect(app.state.sent[0].answers.filter((a) => a.value).map((a) => a.value)).toEqual(['Ada Lovelace', 'ada@example.com', 'Because of the engines.', 'Two weeks']);
  });
});
