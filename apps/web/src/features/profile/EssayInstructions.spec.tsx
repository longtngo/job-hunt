import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { ESSAY_INSTRUCTIONS_MAX } from '@jh/shared';
import { server } from '../../test/setup';
import { renderWithClient } from '../../test/fixtures';
import { ApplicationDetails } from './ApplicationDetails';
import { EssayInstructions } from './EssayInstructions';
import { useProfilePage } from './ProfilePage';
import { LeaveDialog, leave } from './leave';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const profile = (o: object = {}) => ({
  preferences: {}, resumeFile: 'cv.pdf', resumeImportedAt: 1, version: 1, staleCount: 0, unscoredCount: 0,
  autoDismiss: { enabled: false, below: 5, quiet: false }, homeCity: null, useLearned: true,
  apply: {}, toolCalls: 8, essayInstructions: null, ...o,
});
type Body = Record<string, unknown>;
/** Serves the profile and records every PATCH body. The instructions follow the API's own rule (trimmed, blank stores null, over the
 * top is a 400), so a test cannot pass while the screen counts differently from the server. `answer` may answer one; `wait` delays
 * every answer, so a save is still out when the next press or the leaving comes. */
const serveProfile = (o: object = {}, answer?: (b: Body) => Response | undefined | Promise<Response | undefined>, wait = 0) => {
  let p = profile(o) as Body;
  const patches: Body[] = [];
  server.use(
    http.get('*/api/profile', () => HttpResponse.json(p)),
    http.patch('*/api/profile', async ({ request }) => {
      const b = (await request.json()) as Body;
      patches.push(b);
      if (wait) await new Promise((r) => setTimeout(r, wait));
      const answered = await answer?.(b);
      if (answered) return answered;
      const { apply, essayInstructions, ...rest } = b as { apply?: Body; essayInstructions?: unknown };
      const keys = [...Object.keys(rest), ...(essayInstructions === undefined ? [] : ['essayInstructions'])];
      const replaced: Body = Object.fromEntries(keys.map((k) => [k, p[k]]));
      let next: Body = { ...p, ...rest };
      if (essayInstructions !== undefined) {
        const t = typeof essayInstructions === 'string' ? essayInstructions.trim() || null : essayInstructions;
        if (t && String(t).length > ESSAY_INSTRUCTIONS_MAX) return HttpResponse.json({ message: `Essay instructions can be at most ${ESSAY_INSTRUCTIONS_MAX} characters.` }, { status: 400 });
        next = { ...next, essayInstructions: t };
      }
      const stored = p.apply as Body;
      if (apply) replaced.apply = Object.fromEntries(Object.keys(apply).map((k) => [k, stored[k] ?? null]));
      p = { ...next, apply: Object.fromEntries(Object.entries({ ...stored, ...apply }).filter(([, v]) => v != null)) };
      return HttpResponse.json({ ...p, replaced });
    }),
  );
  return patches;
};

/** The page as Settings draws it: the instructions inside Application details, right before the saved answers. */
const Page = () => useProfilePage((p) => (
  <>
    <ApplicationDetails p={p}>
      <EssayInstructions p={p} />
    </ApplicationDetails>
    <LeaveDialog />
  </>
));

const open = async (o: object = {}, answer?: Parameters<typeof serveProfile>[1], wait = 0) => {
  const patches = serveProfile(o, answer, wait);
  renderWithClient(<Page />);
  await screen.findByRole('heading', { name: 'Essay instructions' });
  return patches;
};
const part = () => screen.getByRole('heading', { name: 'Essay instructions' }).closest('section')!;
const box = () => screen.getByLabelText('Essay instructions') as HTMLTextAreaElement;
/** Opens the box: Add instructions when none is saved, Edit when some is. */
const openBox = () => fireEvent.click(screen.getByRole('button', { name: /Add instructions|Edit/ }));
const typed = (value: string) => fireEvent.change(box(), { target: { value } });
const save = () => fireEvent.click(within(part()).getByRole('button', { name: 'Save' }));
const cancel = () => fireEvent.click(within(part()).getByRole('button', { name: 'Cancel' }));
/** The text as it is shown, in the element that keeps its line breaks. */
const shown = () => part().querySelector('.whitespace-pre-wrap');
const count = () => part().querySelector('[data-count]')?.textContent;
const textbox = () => within(part()).queryByRole('textbox');
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const bar = () => screen.queryByRole('region', { name: 'Unsaved changes' });
const dialog = () => screen.getByRole('dialog');
const n = (x: number) => x.toLocaleString('en-US');
const settle = async (ms = 60) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };

describe('Essay instructions', () => {
  it('none saved: a button says Add instructions, and the box opens with the text focused and the cursor at the end', async () => {
    await open();
    expect(part().textContent).toContain('Every essay draft in Fill the form follows these.');
    expect(shown()).toBeNull();
    expect(count()).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Add instructions' }));
    expect(document.activeElement).toBe(box());
    expect(box().selectionStart).toBe(box().value.length);
    expect(box().getAttribute('placeholder')).toBe('Example: Keep it under 200 words. Name one real project.');
    expect(part().textContent).toContain("It still invents no facts and keeps the form's length limit.");
    expect(count()).toBe(`0 of ${n(ESSAY_INSTRUCTIONS_MAX)}`);
  });

  it('saved text shows as it was typed, keeping its line breaks; Edit opens the box with it and the cursor at the end', async () => {
    await open({ essayInstructions: 'Keep it under 60 words.\nNever say passionate.' });
    expect(shown()?.textContent).toBe('Keep it under 60 words.\nNever say passionate.');
    expect(shown()!.className.split(' ')).toEqual(expect.arrayContaining(['whitespace-pre-wrap', 'wrap-anywhere']));
    expect(textbox()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(box().value).toBe('Keep it under 60 words.\nNever say passionate.');
    expect(document.activeElement).toBe(box());
    expect(box().selectionStart).toBe(box().value.length);
  });

  it.each([
    ['only spaces and empty lines', '  \n\n   \n  ', 0],
    ['Windows line ends', 'a\r\nb\r\n', 3],
    ['an emoji, which the API counts as its five code units', '👩‍💻', 5],
    ['spaces behind the words', '  hello  ', 5],
  ])('the counter counts what the API will store (%s)', async (_what, text, over) => {
    await open();
    openBox();
    typed(text);
    expect(count()).toBe(`${n(over)} of ${n(ESSAY_INSTRUCTIONS_MAX)}`);
  });

  it('2,000 characters after the trim are never refused: the counter says 2,000, the save is sent, and the server takes it', async () => {
    const patches = await open();
    openBox();
    // 1,995 letters and an emoji (five code units), then three spaces: the trimmed text is exactly 2,000.
    const text = `${'a'.repeat(ESSAY_INSTRUCTIONS_MAX - 5)}👩‍💻   `;
    typed(text);
    expect(count()).toBe(`${n(ESSAY_INSTRUCTIONS_MAX)} of ${n(ESSAY_INSTRUCTIONS_MAX)}`);
    expect(box().getAttribute('aria-invalid')).toBeNull();
    save();
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ essayInstructions: text.trim() });
    expect(patches[0].essayInstructions).toHaveLength(ESSAY_INSTRUCTIONS_MAX);
    await waitFor(() => expect(shown()?.textContent).toBe(text.trim()));
  });

  it('too long: the box is marked and says how many too many, typing is never cut off, and Save sends nothing and puts focus on the box', async () => {
    const patches = await open();
    openBox();
    const text = 'a'.repeat(ESSAY_INSTRUCTIONS_MAX + 139);
    typed(text);
    expect(count()).toBe(`${n(ESSAY_INSTRUCTIONS_MAX + 139)} of ${n(ESSAY_INSTRUCTIONS_MAX)}`);
    expect(box().getAttribute('aria-invalid')).toBe('true');
    expect(part().textContent).toContain('139 characters too many. Shorten it to save.');
    save();
    await settle();
    expect(patches).toHaveLength(0);
    expect(document.activeElement).toBe(box());
    expect(box().value).toBe(text); // nothing was taken away from what was typed
    typed('a'.repeat(ESSAY_INSTRUCTIONS_MAX));
    expect(box().getAttribute('aria-invalid')).toBeNull();
    expect(part().textContent).not.toContain('too many');
  });

  it('one character too many says "1 character too many"', async () => {
    await open();
    openBox();
    typed('a'.repeat(ESSAY_INSTRUCTIONS_MAX + 1));
    expect(part().textContent).toContain('1 character too many. Shorten it to save.');
  });

  it('a save refused keeps the text and the box, and says why beside the buttons', async () => {
    const patches = await open({}, () => HttpResponse.json({ message: 'Internal server error' }, { status: 500 }));
    openBox();
    typed('Keep it short.');
    save();
    await waitFor(() => expect(part().textContent).toContain("Couldn't save. Check your connection and try again."));
    expect(box().value).toBe('Keep it short.');
    expect(shown()).toBeNull();
    expect(patches).toHaveLength(1);
  });

  it('Cancel brings the saved text back and puts focus on Edit', async () => {
    const patches = await open({ essayInstructions: 'Keep it short.' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    typed('Different words.');
    cancel();
    expect(shown()?.textContent).toBe('Keep it short.');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit' })));
    expect(patches).toHaveLength(0);
  });

  it('saving empty text stores none, and the button says Add instructions again', async () => {
    const patches = await open({ essayInstructions: 'Keep it short.' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    typed('');
    save();
    await waitFor(() => expect(patches).toEqual([{ essayInstructions: '' }]));
    expect(textbox()).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add instructions' })));
    expect(shown()).toBeNull();
  });

  it('Save with nothing changed only closes the box', async () => {
    const patches = await open({ essayInstructions: 'Keep it short.' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    save();
    await settle();
    expect(patches).toHaveLength(0);
    expect(textbox()).toBeNull();
    expect(shown()?.textContent).toBe('Keep it short.');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit' })));
  });

  it('Save pressed twice sends once', async () => {
    const patches = await open({}, undefined, 30);
    openBox();
    typed('Keep it short.');
    save();
    save();
    await settle(80);
    expect(patches).toHaveLength(1);
    await waitFor(() => expect(shown()?.textContent).toBe('Keep it short.'));
  });

  it('leaving with unsaved text asks, and Save sends it first', async () => {
    const patches = await open();
    openBox();
    typed('Keep it short.');
    const go = vi.fn();
    act(() => leave(go));
    expect(await screen.findByText('Essay instructions changes are not saved.')).toBeTruthy();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(go).toHaveBeenCalled());
    expect(patches).toEqual([{ essayInstructions: 'Keep it short.' }]);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(shown()?.textContent).toBe('Keep it short.'));
  });

  it('Discard drops the text and brings the saved one back', async () => {
    const patches = await open({ essayInstructions: 'Keep it short.' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    typed('Different words.');
    const go = vi.fn();
    act(() => leave(go));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(go).toHaveBeenCalled());
    expect(patches).toHaveLength(0);
    expect(shown()?.textContent).toBe('Keep it short.');
  });

  it('leaving while the save is out says it is saving, and goes on once it lands', async () => {
    const patches = await open({}, undefined, 40);
    openBox();
    typed('Keep it short.');
    save();
    const go = vi.fn();
    act(() => leave(go));
    expect(await screen.findByText('Saving Essay instructions changes...')).toBeTruthy();
    await waitFor(() => expect(go).toHaveBeenCalled());
    expect(patches).toHaveLength(1);
  });

  it('a save answered after Cancel does not reopen the box or clear what was typed since', async () => {
    const patches = await open({ essayInstructions: 'Keep it short.' }, undefined, 40);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    typed('Different words.');
    save();
    cancel();
    expect(shown()?.textContent).toBe('Keep it short.');
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    typed('New words.');
    await settle(100);
    expect(box().value).toBe('New words.');
    expect(patches).toHaveLength(1);
  });

  it('a Cancel does not stop the next save from closing the box', async () => {
    await open({ essayInstructions: 'Old' });
    openBox(); typed('dropped'); cancel();
    openBox(); typed('New'); save();
    await waitFor(() => expect(shown()?.textContent).toBe('New'));
  });

  /** Counts the looks for the button that opened the box. */
  const looks = () => {
    const all = vi.spyOn(document, 'querySelector');
    return () => all.mock.calls.filter(([q]) => q.startsWith('#essay-instructions')).length;
  };
  /** Saved, as the server says, but without the text: the button is never drawn, so it is looked for to the end. */
  const noText = () => HttpResponse.json(profile());

  it('the page left while the button is looked for: the looking ends', async () => {
    await open({}, noText);
    openBox(); typed('Keep it short.');
    const n = looks();
    save();
    await waitFor(() => expect(n()).toBeGreaterThan(1));
    cleanup();
    const then = n();
    await settle(120);
    expect(n()).toBe(then);
  });

  it('the page left while the save is out: its answer looks for nothing', async () => {
    const patches = await open({}, noText, 30);
    openBox(); typed('Keep it short.');
    save();
    await waitFor(() => expect(patches).toHaveLength(1));
    cleanup();
    const n = looks();
    await settle(150);
    expect(n()).toBe(0);
  });

  it('focus moved elsewhere while the button is looked for stays there', async () => {
    await open({}, noText);
    openBox(); typed('Keep it short.');
    const n = looks();
    save();
    await waitFor(() => expect(n()).toBeGreaterThan(1));
    const other = document.querySelector<HTMLElement>('#application-details input')!;
    other.focus();
    await settle(50);
    const then = n();
    await settle(120);
    expect(n()).toBe(then);
    expect(document.activeElement).toBe(other);
  });

  it('a draft found waiting opens the box without focus; Edit pressed after that focuses it', async () => {
    serveProfile({ essayInstructions: 'Old' });
    const Toggle = () => { const [on, setOn] = useState(true); return <><button onClick={() => setOn(!on)}>Toggle</button>{on && <Page />}</>; };
    renderWithClient(<Toggle />);
    await screen.findByRole('heading', { name: 'Essay instructions' });
    openBox(); typed('Waiting');
    const toggle = () => fireEvent.click(screen.getByText('Toggle'));
    toggle(); toggle();
    expect(box().value).toBe('Waiting');
    expect(document.activeElement).not.toBe(box());
    cancel();
    openBox();
    expect(document.activeElement).toBe(box());
  });

  it('an unsaved change in the application details is not lost when the instructions are saved', async () => {
    const patches = await open();
    type('City', 'Oslo');
    openBox();
    typed('Keep it short.');
    save();
    await waitFor(() => expect(shown()?.textContent).toBe('Keep it short.'));
    expect(field('City').value).toBe('Oslo');
    expect(bar()?.textContent).toContain('not saved yet');
    expect(patches).toEqual([{ essayInstructions: 'Keep it short.' }]);
  });

  it('unsaved instructions survive the application details Save, and that save sends nothing of them', async () => {
    const patches = await open();
    openBox();
    typed('Keep it short.');
    type('City', 'Oslo');
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches.some((b) => b.apply !== undefined)).toBe(true));
    expect(box().value).toBe('Keep it short.');
    expect(patches.filter((b) => b.essayInstructions !== undefined)).toHaveLength(0);
    expect(bar()).toBeNull();
  });

  it('the profile could not be read: the page says so, as its other parts do', async () => {
    server.use(http.get('*/api/profile', () => HttpResponse.json({ message: 'nope' }, { status: 500 })));
    renderWithClient(<Page />);
    expect(await screen.findByText("Couldn't load your profile.")).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Essay instructions' })).toBeNull();
  });
});