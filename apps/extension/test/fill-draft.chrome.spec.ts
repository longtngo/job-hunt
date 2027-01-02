// A draft that used the context folders (backlog 300): read and changed in the panel, and in the page only by Fill it in. The page
// here listens to all it can, and has `frame-src 'none'`, which does not stop a frame of the extension's own.
import { describe, expect, it } from 'vitest';
import { app, by, click, doc, drawn, find, framedForm, h, input, load, onFields, page, shot, press, setup, sum, until, wait, words } from './fill-bar';

const TEXT = 'DRAFTSECRET I moved a live system without stopping it.';
const TITLE = 'TITLESECRET service move';
const PLAIN = 'I have built tools that people rely on.';
const ESSAY = { text: TEXT, plain: PLAIN, files: [{ title: TITLE, folder: 'work/harbor', day: '2026-01-20' }] };

/** Records every key, input, selection, message and change of the DOM, at the window, before any script of ours. */
const SPY = `<meta http-equiv="Content-Security-Policy" content="frame-src 'none'"><script>
  window.__heard = [];
  const say = (x) => window.__heard.push(x);
  for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'change', 'selectionchange', 'select', 'copy', 'message', 'compositionstart'])
    addEventListener(type, (e) => say([type, e.key, typeof e.data === 'string' ? e.data : JSON.stringify(e.data), String(getSelection()), e.target?.value].join('|')), true);
  new MutationObserver((records) => records.forEach((m) => say('dom|' + [...m.addedNodes].map((n) => n.outerHTML ?? n.textContent).join('') +
    (m.attributeName ? m.target.getAttribute?.(m.attributeName) : '') + (m.type === 'characterData' ? m.target.data : ''))))
    .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
</script>`;

const heard = () => page.evaluate(() => (window as unknown as { __heard: string[] }).__heard);
const everything = async () => (await heard()).join('\n') + (await page.evaluate(() => document.documentElement.outerHTML + document.body.innerText));
const why = () => page.inputValue('[name=why]');
const frame = () => until(() => page.frames().find((f) => f.url().endsWith('/draft.html')), (f) => !!f) as Promise<NonNullable<ReturnType<typeof page.frames>[number]>>;
// A frame that is on its way out reads as no value yet.
const boxValue = async () => (await frame()).locator('#text').inputValue().catch(() => '');
const typeInDraft = async (text: string) => {
  const box = await find((d) => d.k.startsWith('frame:'));
  await page.mouse.click(box.x + box.w / 2, box.y + 30);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(text);
};

async function ready(): Promise<void> {
  app.state.answers = { 'Why us': ESSAY };
  await load(SPY + doc(input('Full name', 'name') + '<label>Why us<textarea name="why" required></textarea></label>'));
  await press();
  await sum('1 to approve, 1 left for you');
}
/** Open, loaded, and stood long enough to be pressed. */
async function opened(): Promise<void> {
  await click('read');
  await find((d) => d.k === 'fill' && !d.hidden);
  await until(boxValue, (v) => v !== '');
}

describe('a draft that used the context folders (real Chrome)', { timeout: 60_000 }, () => {
  setup();

  it('reaches the page by nothing until Fill it in, and then as the person left it', async () => {
    await ready();
    expect(app.state.drafts).toEqual([true]);
    expect(await onFields()).toContain('Draft ready, used your files. Read it: Why us');
    await shot('draft-ready');
    // The control: what is typed in the page's own field is heard.
    await page.click('[name=name]');
    await page.keyboard.type('control');
    expect((await heard()).filter((x) => x.startsWith('keydown|')).map((x) => x.split('|')[1]).join('')).toContain('control');
    await page.evaluate(() => void ((window as unknown as { __heard: string[] }).__heard.length = 0));

    await opened();
    await typeInDraft(' EDITSECRET');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+c');
    const inFrame = await frame();
    await inFrame.locator('#sum').click();
    expect(await inFrame.locator('#list').innerText()).toContain(`${TITLE}\nwork/harbor, 20 Jan 2026`);
    await wait(500);
    await shot('draft-open');
    const seen = await everything();
    expect(seen).not.toMatch(/DRAFTSECRET|TITLESECRET|EDITSECRET/);
    expect((await heard()).filter((x) => /^(key|input|beforeinput|message)/.test(x))).toEqual([]);
    expect(await why()).toBe('');

    // Closed by Escape from inside the frame, and open again: the edit is there.
    // Not awaited: the key takes its own frame away, and Chrome then often never says the key was handled (3 of 8 presses hung).
    void page.keyboard.press('Escape').catch(() => undefined);
    await by('read');
    await opened();
    expect(await boxValue()).toBe(`${TEXT} EDITSECRET`);
    await wait(900);
    await click('fill');
    await until(why, (v) => v === `${TEXT} EDITSECRET`);
    await find((d) => d.k === 'news' && d.data === 'Filled in. It counts as checked.');
    await until(onFields, (all) => all.includes('You approved this: Why us'));
    await shot('draft-filled');
  });

  it('a double click on Read the draft, or a press at once on Fill it in, fills nothing', async () => {
    await ready();
    await wait(900);
    const read = await by('read');
    await page.mouse.dblclick(read.x + read.w / 2, read.y + read.h / 2);
    await until(boxValue, (v) => v === TEXT);
    await wait(1_000);
    expect(await why()).toBe('');
    await click('shut');
    await click('read');
    // As soon as there is something to approve: the frame has the text, and the button is not greyed any more.
    await until(boxValue, (v) => v === TEXT);
    await wait(100);
    const fill = await find((d) => d.k === 'fill' && !d.hidden);
    await page.mouse.click(fill.x + fill.w / 2, fill.y + fill.h / 2);
    await wait(1_500);
    expect(await why()).toBe('');
  });

  it('two drafts open one after the other', async () => {
    app.state.answers = { 'Why us': ESSAY, 'Why now': { ...ESSAY, text: 'SECOND draft.' } };
    await load(doc('<label>Why us<textarea name="why" required></textarea></label><label>Why now<textarea name="now" required></textarea></label>'));
    await press();
    await sum('2 to approve');
    await opened();
    await wait(900);
    await click('fill');
    await until(boxValue, (v) => v === 'SECOND draft.');
    expect(await page.inputValue('[name=now]')).toBe('');
    await wait(900);
    await click('fill');
    await until(() => page.inputValue('[name=now]'), (v) => v === 'SECOND draft.');
    expect(await why()).toBe(TEXT);
  });

  it('without my files: the plain answer goes in, and the one with the files can still be read and take its place', async () => {
    await ready();
    await opened();
    await wait(900);
    await click('plain');
    await until(why, (v) => v === PLAIN);
    await find((d) => d.k === 'news' && d.data === 'Written from your resume only. Check it in the page.');
    expect(app.state.plain).toEqual(['2']);
    expect((await drawn()).find((d) => d.k === 'read')!.text).toBe('Read the one with my files');
    await opened();
    await wait(900);
    await click('fill');
    await until(why, (v) => v === TEXT);
    expect((await words()).join('|')).not.toContain('DRAFTSECRET');
  });

  it('the panel is sized by the grip, stays at that size, and never gets past the window', async () => {
    await ready();
    await page.emulateMedia({ colorScheme: 'dark' });
    await opened();
    expect(await (await frame()).evaluate(() => document.documentElement.className)).toBe('dark');
    await shot('draft-dark');
    const size = async () => {
      const bar = await by('bar');
      return [Math.round(bar.w), Math.round(bar.h)];
    };
    expect(await size()).toEqual([400, 500]);
    const grip = await by('grip');
    await page.mouse.move(grip.x + 10, grip.y + 10);
    await page.mouse.down();
    // Across the frame, where the pointer is another page's.
    await page.mouse.move(grip.x - 40, grip.y + 100, { steps: 5 });
    await page.mouse.up();
    expect(await size()).toEqual([350, 440]);
    // Not awaited: the key takes its own frame away, and Chrome then often never says the key was handled (3 of 8 presses hung).
    void page.keyboard.press('Escape').catch(() => undefined);
    await opened();
    expect(await size()).toEqual([350, 440]);
    // The arrows from the grip.
    for (let i = 0; i < 12 && !(await by('grip')).focused; i++) await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowUp');
    expect(await size()).toEqual([374, 464]);
    await page.setViewportSize({ width: 360, height: 420 });
    await wait(300);
    const bar = await by('bar');
    expect([bar.x >= 0, bar.y >= 0, bar.x + bar.w <= 360, bar.y + bar.h <= 420]).toEqual([true, true, true, true]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'light' });
    await h.worker.evaluate(() => chrome.storage.local.remove('draftSize'));
  });

  it('a form in a frame: the panel is on the page around it, and the tag on the field opens the draft there', async () => {
    app.state.answers = { 'Why us': ESSAY, 'Full name': { ai: 'Ada' } };
    await framedForm(doc(input('Full name', 'name') + '<label>Why us<textarea name="why" required></textarea></label>'));
    const inside = page.frameLocator('iframe[src*=greenhouse]').locator('[name=why]');
    await sum('1 to approve, 1 to check');
    // The tag is the frame's, beside its field where there is room: pressed by where it is drawn.
    await wait(900);
    const box = (await inside.boundingBox())!;
    await page.mouse.click(box.x + box.width + 40, box.y + 12);
    await until(boxValue, (v) => v === TEXT);
    // Pressed again while it is open: it stays, and can still be filled in.
    await wait(900);
    await page.mouse.click(box.x + box.width + 40, box.y + 12);
    await wait(900);
    await click('fill');
    await until(() => inside.inputValue(), (v) => v === TEXT);
  }, 90_000);
});
