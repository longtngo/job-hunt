// A question the AI named goes through the same gates as one the code reads (backlog 5, design §5): what they hang on is read off the page.
import { scan, scanArgs, type Field } from '@jh/shared/form-scan';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { leftWhy } from './policy';
import { launchOffline } from './test/forms';

// One Chrome for the file and a page per read: a test here reads up to five pages, and a Chrome's start is most of a read.
let chrome: Awaited<ReturnType<typeof launchOffline>>;
beforeAll(async () => void (chrome = await launchOffline()), 60_000);
afterAll(() => chrome?.close());

/** `named`: what the AI said, each by a selector for its elements. It says nothing of the section or the words around: those are never its own. */
const read = async (inner: string, named: { at: string; kind: string; label: string; options?: string[] }[]): Promise<Field[]> => {
  const page = await chrome.ctx.newPage();
  await page.setContent(`<!doctype html><title>Apply</title><form><label for=n>Full name</label><input id=n name=n required><label>CV<input type=file></label>${inner}</form>`);
  const fields = (await page.evaluate(`((scan, a, named) => scan({ ...a, inPage: { found: named.map((q) => ({ els: [...document.querySelectorAll(q.at)], kind: q.kind, label: q.label, required: true, options: q.options ?? [], ...(q.kind === 'select' && { drawn: true }) })) } }).fields)(${scan.toString()}, ${JSON.stringify(scanArgs({ formKnown: false, written: {}, nextId: 1 }))}, ${JSON.stringify(named)})`)) as Field[];
  await page.close();
  return fields.filter((f) => f.found);
};
const LIST = (id: string, label: string) => `<p>${label}</p><div id=${id} role=combobox aria-haspopup=listbox tabindex=0 style="height:30px">Select</div>`;

describe('the gates on a question the AI named', () => {
  it.each<[string, string, { at: string; kind: string; label: string; options?: string[] }, string | null]>([
    ['a plain question', LIST('q', 'Favourite tool'), { at: '#q', kind: 'select', label: 'Favourite tool', options: ['Saw', 'Axe'] }, null],
    ["a reference's email", `<h3>Reference 1</h3>${LIST('q', 'Email')}`, { at: '#q', kind: 'select', label: 'Email' }, 'other-person'],
    ['self-identification', `<h3>Voluntary self-identification</h3>${LIST('q', 'Gender')}`, { at: '#q', kind: 'select', label: 'Gender', options: ['Male', 'Female', 'Non-binary'] }, 'voluntary'],
    ['a consent', '<div><span role=checkbox id=q tabindex=0 aria-checked=false style="display:inline-block;width:20px;height:20px"></span> I agree to the privacy policy and consent to the processing of my data</div>',
      { at: '#q', kind: 'checkbox', label: 'I agree to the privacy policy and consent to the processing of my data', options: ['I agree'] }, 'consent'],
    ['pay', LIST('q', 'Salary expectations'), { at: '#q', kind: 'select', label: 'Salary expectations' }, 'pay'],
    ['a secret, said only by the element itself', '<p>Number</p><div id=q role=combobox aria-haspopup=listbox aria-label="Social security number" tabindex=0 style="height:30px">-</div>', { at: '#q', kind: 'select', label: 'Number' }, 'secret'],
  ])('%s', async (_, inner, named, why) => {
    const [f, ...more] = await read(inner, [named]);
    expect(more).toEqual([]);
    expect(leftWhy(f)).toBe(why);
  });

  it('text aimed at an AI by it: left as a trap, whatever its words', async () => {
    const [f] = await read(LIST('q', 'Favourite tool'), [{ at: '#q', kind: 'select', label: 'Favourite tool', options: ['Saw'] }]);
    expect(leftWhy({ ...f, aimed: true })).toBe('trap');
  });

  it('is no question when its words do not stand by it, when the code reads it, or when an ancestor cuts it away', async () => {
    const q = LIST('q', 'Favourite tool');
    expect(await read(q, [{ at: '#q', kind: 'select', label: 'Your mother’s maiden name' }])).toEqual([]);
    expect(await read(q, [{ at: '#n', kind: 'text', label: 'Full name' }])).toEqual([]);
    // The words of the question before it, past another question's control.
    const two = `${LIST('a', 'Favourite tool')}<div><div>${LIST('b', 'Shift')}</div></div>`;
    expect((await read(two, [{ at: '#a', kind: 'select', label: 'Favourite tool' }, { at: '#b', kind: 'select', label: 'Favourite tool' }])).map((f) => f.label)).toEqual(['Favourite tool']);
    expect((await read(two, [{ at: '#a', kind: 'select', label: 'Favourite tool' }, { at: '#b', kind: 'select', label: 'Shift' }])).map((f) => f.label)).toEqual(['Favourite tool', 'Shift']);
    expect(await read('<p>Website</p><div style="width:1px;height:1px;overflow:hidden;position:absolute"><input id=q style="width:180px"></div>', [{ at: '#q', kind: 'text', label: 'Website' }])).toEqual([]);
  });

  // The gates hang on the page's whole line and what stands over it, not on how much of it the AI repeats.
  it.each([
    ['Social security number', 'Number', 'secret'], ['Desired salary amount', 'Amount', 'pay'],
    ['Do you have a disability?', 'Do you have a', 'voluntary'], ['I agree to the privacy policy', 'I agree to', 'consent'],
  ])('the AI says less than the page: %s', async (whole, label, why) => {
    const [f] = await read(LIST('q', whole), [{ at: '#q', kind: 'select', label, options: ['Yes', 'No'] }]);
    expect([f.label, leftWhy(f)]).toEqual([whole, why]);
    const [g] = await read(`<div>${whole}</div><div>Your answer</div>${LIST('q', 'Here')}`, [{ at: '#q', kind: 'select', label: 'Your answer', options: ['Yes', 'No'] }]);
    expect(leftWhy(g)).toBe(why);
  });

  it('two neighbours with their labels swapped are no questions; one box alone has the words after it', async () => {
    const two = `${LIST('a', 'Home country')}${LIST('b', 'Work country')}`;
    expect(await read(two, [{ at: '#a', kind: 'select', label: 'Work country' }, { at: '#b', kind: 'select', label: 'Home country' }])).toEqual([]);
    const box = (id: string, words: string) => `<div><span role=checkbox id=${id} tabindex=0 aria-checked=false style="display:inline-block;width:20px;height:20px"></span> ${words}</div>`;
    const boxes = box('a', 'Early shifts') + box('b', 'Late shifts');
    const of = (id: string, label: string) => read(boxes, [{ at: `#${id}`, kind: 'checkbox', label, options: [label] }]);
    expect((await Promise.all([of('a', 'Early shifts'), of('b', 'Late shifts'), of('a', 'Late shifts'), of('b', 'Early shifts')])).map((f) => f.map((x) => x.label))).toEqual([['Early shifts'], ['Late shifts'], [], []]);
  });
});
