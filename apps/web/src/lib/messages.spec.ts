import { act, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { ApiError } from '@/api/client';
import { Announcer, MessageBar } from '@/features/shell/MessageBar';
import { dismissMessage, messageBox, runUndo, saveWords, savedElsewhere, sendBox, forgetUndo, toast, unsay, type MessageBox, type Undo } from './messages';

const shown = () => document.querySelector('[data-message-bar] .flex-1')?.textContent ?? null;
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const say = (f: () => void) => act(f);
const undo = (name: string, run: () => Promise<unknown> = () => Promise.resolve()): Undo => ({ said: `${name} is back.`, failed: `Couldn't undo ${name}.`, run });

beforeEach(() => { vi.useFakeTimers(); document.body.innerHTML = ''; render(createElement(MessageBar)); });
afterEach(() => { act(() => toast.dismiss()); vi.useRealTimers(); });

it('one message at a time, gone after 10 seconds', async () => {
  say(() => toast('One'));
  say(() => toast('Two'));
  expect(shown()).toBe('Two');
  await tick(9_900);
  expect(shown()).toBe('Two');
  await tick(200);
  expect(shown()).toBeNull();
});

it('a failure is never replaced unseen: the success waits for it to go, and only the newest success is kept', async () => {
  say(() => toast.error('Refused'));
  say(() => toast('Saved one'));
  say(() => toast('Saved two'));
  say(() => toast.error('Refused too'));
  expect(shown()).toBe('Refused');
  say(dismissMessage);
  expect(shown()).toBe('Saved two');
  say(() => toast('Saved three'));
  // The second failure still has its turn, and replaces nothing that failed.
  expect(shown()).toBe('Saved three');
  await tick(10_100);
  expect(shown()).toBe('Refused too');
});

it.each([
  ['a menu is open', () => { document.body.appendChild(Object.assign(document.createElement('div'), { role: 'menu' })); return () => document.querySelector('[role="menu"]')!.remove(); }],
  ['text is being typed', () => { const box = document.body.appendChild(document.createElement('input')); box.focus(); const press = () => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })); press(); const key = setInterval(press, 1000); return () => { clearInterval(key); box.blur(); }; }],
])('while %s, a message neither ends nor is replaced by background work', async (_, busy) => {
  say(() => toast('Passed'));
  const free = busy();
  say(() => toast('Acme is back.', { waits: true }));
  expect(shown()).toBe('Passed');
  await tick(60_000);
  expect(shown()).toBe('Passed');
  free();
  await tick(10_500);
  expect(shown()).toBe('Acme is back.');
});

it('holds up to 20 decisions and takes back the newest first', async () => {
  const done: number[] = [];
  say(() => { for (let i = 1; i <= 21; i++) toast(`Did ${i}`, { undo: undo(String(i), async () => void done.push(i)) }); });
  for (let i = 0; i < 22; i++) { await act(async () => { runUndo(); }); }
  expect(done).toEqual(Array.from({ length: 20 }, (_, i) => 21 - i));
});

it('a refused Undo says so and is dropped, the older one stays; a server that did not answer keeps it', async () => {
  const older = vi.fn(async () => undefined);
  const gone = vi.fn(() => Promise.reject(new ApiError(400, 'Nothing to undo.')));
  const down = vi.fn().mockRejectedValueOnce(new ApiError(503, 'No server.')).mockResolvedValue(undefined);
  say(() => { toast('a', { undo: undo('a', older) }); toast('b', { undo: undo('b', gone) }); toast('c', { undo: undo('c', down) }); });
  await act(async () => { runUndo(); });
  expect(shown()).toBe("Couldn't undo c. No server.");
  await act(async () => { runUndo(); });
  expect([down.mock.calls.length, shown()]).toEqual([2, 'c is back.']);
  await act(async () => { runUndo(); });
  expect(shown()).toBe("Couldn't undo b. It has changed since.");
  await act(async () => { runUndo(); });
  expect([gone.mock.calls.length, older.mock.calls.length]).toEqual([1, 1]);
});

it('its Undo button offers the next older one once it has answered', async () => {
  say(() => { toast('a', { undo: undo('a') }); toast('b', { undo: undo('b') }); });
  await act(async () => { screen.getByRole('button', { name: /^Undo/ }).click(); });
  expect(shown()).toBe('b is back.');
  await act(async () => { screen.getByRole('button', { name: /^Undo/ }).click(); });
  expect([shown(), screen.queryByRole('button', { name: /^Undo/ })]).toEqual(['a is back.', null]);
});

it('a floating run box beside the app holds no message back; an open box does', async () => {
  const box = document.body.appendChild(Object.assign(document.createElement('div'), { role: 'dialog' }));
  say(() => toast('Background', { waits: true }));
  expect(shown()).toBe('Background');
  say(dismissMessage);
  box.dataset.state = 'open';
  say(() => toast('Later', { waits: true }));
  expect(shown()).toBeNull();
  box.remove();
  await tick(1000);
  expect(shown()).toBe('Later');
});

it('an Undo shows what it did at once, and an unrelated failure comes back after it', async () => {
  say(() => toast('a', { undo: undo('a') }));
  say(() => toast.error('Something else failed'));
  await act(async () => { runUndo(); });
  expect(shown()).toBe('a is back.');
  say(dismissMessage);
  expect(shown()).toBe('Something else failed');
});

it('after a refused Undo the next Z shows what it did, and a new answer replaces the refusal', async () => {
  const gone = () => Promise.reject(new ApiError(400, 'Nothing to undo.'));
  say(() => { toast('a', { undo: undo('a') }); toast('b', { undo: undo('b', gone) }); });
  await act(async () => { runUndo(); });
  expect(shown()).toBe("Couldn't undo b. It has changed since.");
  await act(async () => { runUndo(); });
  expect(shown()).toBe('a is back.');
  say(dismissMessage);
  expect(shown()).toBeNull();
  say(() => toast('c', { undo: undo('c', gone) }));
  await act(async () => { runUndo(); });
  say(() => toast('News', { waits: true }));
  expect(shown()).toBe("Couldn't undo c. It has changed since.");
  say(() => toast('Passed on Acme.'));
  expect(shown()).toBe('Passed on Acme.');
});

it('a failure that comes during an open box keeps its 10 seconds until the person is free', async () => {
  const box = document.body.appendChild(Object.assign(document.createElement('div'), { role: 'alertdialog' }));
  say(() => toast.error('Lost'));
  await tick(60_000);
  box.remove();
  await tick(9_000);
  expect(shown()).toBe('Lost');
  await tick(1_100);
  expect(shown()).toBeNull();
});

it('a text box counts as being typed in for 3 seconds after a key, not for as long as it has focus', async () => {
  const box = document.body.appendChild(document.createElement('input'));
  box.focus();
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
  say(() => toast('News', { waits: true }));
  await tick(2_500);
  expect(shown()).toBeNull();
  await tick(1_000);
  expect(shown()).toBe('News');
});

it('news of one kind that piled up is said as one; else each gets 5 seconds while others wait', async () => {
  const box = document.body.appendChild(Object.assign(document.createElement('div'), { role: 'menu' }));
  const read = (name: string) => toast(`${name} is in To decide.`, { waits: true, kind: { name: 'read', n: 1, many: (n) => `${n} jobs were read.` } });
  say(() => { read('A'); read('B'); read('C'); toast('Other news.', { waits: true }); });
  box.remove();
  await tick(600);
  expect(shown()).toBe('3 jobs were read.');
  await tick(5_100);
  expect(shown()).toBe('Other news.');
  await tick(9_000);
  expect(shown()).toBe('Other news.');
});

it('the pointer on the bar holds the message', async () => {
  say(() => toast('Passed'));
  const bar = document.querySelector('[data-message-bar]')!;
  fireEvent.pointerEnter(bar, { pointerType: 'mouse' });
  await tick(60_000);
  expect(shown()).toBe('Passed');
  fireEvent.pointerLeave(bar);
  await tick(10_100);
  expect(shown()).toBeNull();
});

it('one Undo at a time: a second press while it is out does nothing', async () => {
  const first = vi.fn(async () => undefined);
  const second = vi.fn(() => new Promise<void>(() => undefined));
  say(() => { toast('a', { undo: undo('a', first) }); toast('b', { undo: undo('b', second) }); });
  await act(async () => { runUndo(); runUndo(); });
  expect([second.mock.calls.length, first.mock.calls.length]).toEqual([1, 0]);
});

it('a press on the bar just after it appeared does nothing; the keyboard is not held back', async () => {
  say(() => toast('Passed'));
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }), { detail: 2 });
  expect(shown()).toBe('Passed');
  await tick(400);
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }), { detail: 1 });
  expect(shown()).toBeNull();
  say(() => toast('Again'));
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }));
  expect(shown()).toBeNull();
});

it('reads a failure as one, with no double full stop', async () => {
  render(createElement(Announcer));
  const read = () => document.querySelector('[data-announcer]')!.textContent;
  say(() => toast('Passed on Acme.', { undo: undo('a') }));
  expect(read()).toBe('Passed on Acme. Undo is available.');
  say(() => toast.error('Could not save.'));
  expect([read(), document.querySelector('[data-announcer]')!.getAttribute('aria-live')]).toEqual(['Error: Could not save.', 'polite']);
});

it.each([
  ['an Undo', { undo: undo('a') }],
  ['a button', { action: { label: 'Open', onClick: vi.fn() } }],
  ['a button, itself news', { waits: true, action: { label: 'Open', onClick: vi.fn() } }],
])('a message offering %s keeps its full 10 seconds; news waits behind it', async (_, offer) => {
  say(() => toast('Moved Acme.', offer));
  await tick(100);
  say(() => toast('Beta is back.', { waits: true }));
  await tick(9_700);
  expect(shown()).toBe('Moved Acme.');
  await tick(500);
  expect(shown()).toBe('Beta is back.');
});

describe('a message with a box', () => {
  const sent: string[] = [];
  const said = vi.fn();
  const box = (of: string, send?: MessageBox['send']): MessageBox => ({ label: 'Reason', placeholder: 'Why? (optional)', saved: '', text: '', send: send ?? (async (t) => { sent.push(`${of}: ${t}`); return said; }) });
  const input = () => screen.queryByRole('textbox', { name: 'Reason' }) as HTMLInputElement | null;
  const type = (value: string) => say(() => fireEvent.change(input()!, { target: { value } }));
  const passed = (of = 'a', o: Parameters<typeof toast>[1] = {}) => say(() => toast(`Passed on ${of}.`, { box: box(of), ...o }));
  const enter = () => act(async () => { fireEvent.submit(input()!.closest('form')!); });
  beforeEach(() => { sent.length = 0; said.mockClear(); window.history.replaceState(null, '', '/'); });

  it('stays 20 seconds while empty, and as long as it holds words', async () => {
    passed();
    await tick(19_500);
    expect(shown()).toBe('Passed on a.');
    await tick(800);
    expect(shown()).toBeNull();
    passed();
    type('too far');
    await tick(120_000);
    expect([shown(), input()!.value, sent]).toEqual(['Passed on a.', 'too far', []]);
  });

  it('Enter sends once, and nothing for an empty box', async () => {
    passed();
    await enter();
    expect([sent, !!input()]).toEqual([[], true]);
    type('  too far  ');
    const form = input()!.closest('form')!;
    await act(async () => { fireEvent.submit(form); fireEvent.submit(form); });
    expect([sent, input(), said.mock.calls]).toEqual([['a: too far'], null, [[false]]]);
  });

  it.each([
    ['the next message takes its place', () => say(() => toast('Passed on b.'))],
    ['it is dismissed', () => say(dismissMessage)],
    ['the person goes to another job', async () => { window.history.pushState(null, '', '/?job=2'); await tick(300); }],
    ['the page is left', () => say(() => window.dispatchEvent(new Event('pagehide')))],
  ])('words left unsent are sent once, unsaid, when %s', async (_, leave) => {
    passed();
    type('too far');
    await act(async () => { await leave(); });
    await tick(60_000);
    expect([sent, said.mock.calls.length]).toEqual([['a: too far'], 0]);
  });

  it('nothing takes the box from under the person in it', async () => {
    passed();
    say(() => input()!.focus());
    say(() => toast('Passed on b.'));
    expect([shown(), sent]).toEqual(['Passed on a.', []]);
  });

  it('Escape leaves the box and keeps the words', async () => {
    passed();
    say(() => input()!.focus());
    type('too far');
    say(() => fireEvent.keyDown(input()!, { key: 'Escape' }));
    expect([document.activeElement === input(), input()!.value, shown(), sent]).toEqual([false, 'too far', 'Passed on a.', []]);
  });

  it('Undo drops the words; an Undo the server did not answer gives them back', async () => {
    passed('a', { undo: undo('a') });
    type('too far');
    await act(async () => { runUndo(); });
    expect([shown(), input(), sent]).toEqual(['a is back.', null, []]);
    say(dismissMessage);
    passed('b', { undo: undo('b', () => Promise.reject(new ApiError(503, 'No server.'))) });
    type('too near');
    await act(async () => { runUndo(); });
    expect([shown(), input()!.value, sent]).toEqual(["Couldn't undo b. No server.", 'too near', []]);
  });

  it('a send that was refused waits with its words; closing it drops them', async () => {
    say(() => toast.error('Could not save.', { drops: true, box: { ...box('a'), text: 'kept' } }));
    window.history.pushState(null, '', '/?job=3');
    await tick(60_000);
    expect([shown(), input()!.value, sent]).toEqual(['Could not save.', 'kept', []]);
    say(dismissMessage);
    expect([shown(), sent]).toEqual([null, []]);
  });

  it('a box that starts with saved words is held and sent only once they are changed, emptied too', async () => {
    say(() => toast('Follow up.', { box: { ...box('a'), saved: 'Ask Sam', text: 'Ask Sam' } }));
    await tick(20_300);
    expect([shown(), sent]).toEqual([null, []]);
    say(() => toast('Follow up.', { box: { ...box('b'), saved: 'Ask Sam', text: 'Ask Sam' } }));
    type('');
    await tick(120_000);
    expect(shown()).toBe('Follow up.');
    await enter();
    expect(sent).toEqual(['b: ']);
  });

  it('the same thing said again keeps the words typed and not sent in the new box', async () => {
    say(() => toast('Jan 7.', { id: 'f', box: box('first') }));
    type('Call Priya');
    say(() => toast('Jan 14.', { id: 'f', box: box('second') }));
    expect([shown(), input()!.value, sent]).toEqual(['Jan 14.', 'Call Priya', []]);
    await enter();
    expect(sent).toEqual(['second: Call Priya']);
  });

  it('the same thing said with no box drops the words: what was cleared takes none', async () => {
    say(() => toast('Jan 7.', { id: 'f', box: box('first') }));
    type('Call Priya');
    say(() => toast('No follow-up.', { id: 'f' }));
    await tick(30_000);
    expect(sent).toEqual([]);
  });

  it('a send that is refused comes back with its words and the reason', async () => {
    say(() => toast('Passed.', { box: messageBox({ label: 'Reason', placeholder: '', failed: "Couldn't save it.", send: () => Promise.reject(new ApiError(500, 'No room.')) }) }));
    type('too far');
    await enter();
    expect([shown(), input()!.value]).toEqual(["Couldn't save it. No room.", 'too far']);
  });

  const fails = (of: string, answers: boolean[] = []) => messageBox({
    label: 'Reason', placeholder: '', failed: `Couldn't save ${of}.`,
    send: (t) => (sent.push(`${of}: ${t}`), answers.shift() ? Promise.resolve(() => toast('Saved.')) : Promise.reject(new ApiError(500, 'No room.'))),
  });
  /** A save that answers when told to. */
  const slow = () => {
    let ok!: () => void, no!: (e: Error) => void;
    const answer = new Promise<void>((r, x) => { ok = r; no = x; });
    const send = (t: string) => (sent.push(t), answer.then(() => said));
    return { ok: () => act(async () => ok()), no: () => act(async () => no(new ApiError(500, 'No room.'))), send };
  };
  const retried = async (answers: boolean[]) => {
    say(() => toast('Passed.', { box: fails('a', answers) }));
    type('too far');
    await enter();
    expect(shown()).toBe("Couldn't save a. No room.");
    await tick(1000);
    await enter();
  };

  it('a retry that works takes the failure away and says so', async () => {
    await retried([false, true]);
    expect([shown(), sent.length]).toEqual(['Saved.', 2]);
  });

  it('a retry keeps the words on screen until it is answered, and a second failure has them', async () => {
    const s = slow();
    say(() => toast('Passed.', { box: fails('a') }));
    type('too far');
    await enter();
    const again = { ...messageBox({ label: 'Reason', placeholder: '', failed: "Couldn't save a.", send: s.send }) };
    say(() => toast.error("Couldn't save a.", { drops: true, box: { ...again, text: 'too far' } }));
    say(dismissMessage);
    await enter();
    expect([shown(), input()!.value, screen.queryByRole('button', { name: 'Save' })]).toEqual(['Saving…', 'too far', null]);
    await s.no();
    expect([shown(), input()!.value]).toEqual(["Couldn't save a. No room.", 'too far']);
  });

  it('after a refused Undo the words are still about the decision: sent when that message goes', async () => {
    passed('a', { undo: undo('a', () => Promise.reject(new ApiError(409, 'Changed.'))) });
    type('too far');
    await act(async () => { runUndo(); });
    expect([shown(), input()!.value]).toEqual(["Couldn't undo a. Changed.", 'too far']);
    say(dismissMessage);
    expect(sent).toEqual(['a: too far']);
  });

  it('an Undo waits for words still being saved, then takes back both and says nothing of them', async () => {
    const s = slow();
    const run = vi.fn(async () => undefined);
    say(() => toast('Passed.', { undo: undo('a', run), box: box('a', s.send) }));
    type('too far');
    await enter();
    await act(async () => { runUndo(); });
    expect(run).not.toHaveBeenCalled();
    await s.ok();
    expect([run.mock.calls.length, said.mock.calls.length, shown()]).toEqual([1, 0, 'a is back.']);
  });

  it('a save that fails under an Undo says no failure, and a refused Undo gives the words back', async () => {
    for (const refused of [false, true]) {
      say(() => toast.dismiss());
      const s = slow();
      say(() => toast('Passed.', { undo: undo('a', () => (refused ? Promise.reject(new ApiError(409, 'Changed.')) : Promise.resolve())), box: messageBox({ label: 'Reason', placeholder: '', failed: "Couldn't save.", send: s.send }) }));
      type('too far');
      await enter();
      await act(async () => { runUndo(); });
      await s.no();
      expect([shown(), input()?.value]).toEqual(refused ? ["Couldn't undo a. Changed.", 'too far'] : ['a is back.', undefined]);
    }
  });

  it('a failed save is gone once its decision is taken back', async () => {
    say(() => toast('Passed.', { undo: undo('a'), box: fails('a') }));
    type('too far');
    await enter();
    await act(async () => { runUndo(); });
    expect(shown()).toBe('a is back.');
    say(dismissMessage);
    expect(shown()).toBeNull();
  });

  it('leaving the page sends a failed save that waits behind another message too, once', async () => {
    say(() => toast.error('Refused.'));
    say(() => toast.error("Couldn't save.", { drops: true, box: { ...box('b'), text: 'waiting' } }));
    say(() => window.dispatchEvent(new Event('pagehide')));
    say(() => window.dispatchEvent(new Event('pagehide')));
    expect(sent).toEqual(['b: waiting']);
  });

  const failed = (words: string) => toast.error("Couldn't save.", { drops: true, box: { ...box('b'), words: 'k', text: words } });
  const leave = () => say(() => { window.dispatchEvent(new Event('pagehide')); window.dispatchEvent(new Event('pageshow')); });

  it('a failed save whose words were saved another way stays, and only its own Save sends them', async () => {
    say(() => failed('mine'));
    say(() => savedElsewhere('k', 'other'));
    await act(async () => { void saveWords('k', async () => undefined); });
    expect(shown()).toBe("Couldn't save.");
    leave();
    say(() => sendBox());
    expect(sent).toEqual([]);
    await enter();
    expect(sent).toEqual(['b: mine']);
  });

  it('and one that waits behind another message is not sent on leaving either', () => {
    say(() => toast.error('Refused.'));
    say(() => failed('mine'));
    say(() => savedElsewhere('k', 'other'));
    leave();
    expect(sent).toEqual([]);
  });

  it('typed in again, its words are unsent words once more', () => {
    say(() => failed('mine'));
    say(() => savedElsewhere('k', 'other'));
    type('mine, again');
    leave();
    expect(sent).toEqual(['b: mine, again']);
  });

  it('a failed save that holds the words just saved goes', () => {
    say(() => failed(' mine '));
    say(() => savedElsewhere('k', 'mine'));
    expect(shown()).toBeNull();
    leave();
    expect(sent).toEqual([]);
  });

  it('a failed save does not take the Undo of the message it replaces: that comes back once it is closed', () => {
    say(() => toast('Follow up on Monday.', { undo: undo('the day') }));
    say(() => failed('mine'));
    expect(shown()).toBe("Couldn't save.");
    say(dismissMessage);
    expect(shown()).toBe('Follow up on Monday.');
    expect(screen.getByRole('button', { name: /^Undo/ })).toBeTruthy();
  });

  it('and one already undone by then does not come back', async () => {
    const day = undo('the day');
    say(() => toast('Follow up on Monday.', { undo: day }));
    say(() => failed('mine'));
    await act(async () => { runUndo(day); });
    say(dismissMessage);
    say(dismissMessage);
    expect(shown()).toBeNull();
  });

  it('after Save the bar takes no press for 800 ms', async () => {
    say(() => toast('Passed.', { box: box('a') }));
    type('too far');
    await tick(400);
    await enter();
    const x = () => say(() => fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }), { detail: 1 }));
    await tick(700);
    x();
    expect(shown()).toBe('Passed.');
    await tick(200);
    x();
    expect(shown()).toBeNull();
  });

  it.each(['a message that has just appeared', 'a bar that has just taken a Save'])('%s takes a press on its text box, and on no button', async (when) => {
    passed('a');
    if (when.startsWith('a bar')) { await tick(400); type('x'); await enter(); passed('b'); await tick(400); }
    const press = (el: Element) => fireEvent.mouseDown(el, { detail: 1 });
    expect([press(input()!), press(screen.getByRole('button', { name: 'Dismiss message' }))]).toEqual([true, false]);
  });

  it.each([['by itself', false], ['by Save', true]])('a failed save sent again %s: "Saving…" goes when it is saved', async (_, asked) => {
    const s = slow();
    say(() => toast.error("Couldn't save.", { drops: true, box: { ...box('a', s.send), id: 'box-x', text: 'too far' } }));
    if (asked) await enter(); else say(() => sendBox());
    expect(shown()).toBe('Saving…');
    await s.ok();
    expect(said.mock.calls.length).toBe(asked ? 1 : 0);
    if (!asked) expect(shown()).toBeNull();
  });

  it('one decision\'s failure waits behind another\'s box, and is said when that message goes', async () => {
    const s = slow();
    say(() => toast('Passed on a.', { undo: undo('a'), box: messageBox({ label: 'Reason', placeholder: '', failed: "Couldn't save a.", send: s.send }) }));
    type('why A');
    await enter();
    passed('b', { undo: undo('b') });
    await s.no();
    expect([shown(), input()!.value]).toEqual(['Passed on b.', '']);
    passed('c', { undo: undo('c') });
    expect(shown()).toBe('Passed on c.');
    say(dismissMessage);
    expect([shown(), input()!.value]).toEqual(["Couldn't save a. No room.", 'why A']);
  });

  it('a save that fails under an Undo leaves nothing waiting to be said either', async () => {
    const s = slow();
    say(() => toast('Passed.', { undo: undo('a'), box: messageBox({ label: 'Reason', placeholder: '', failed: "Couldn't save.", send: s.send }) }));
    type('too far');
    await enter();
    await act(async () => { runUndo(); });
    await s.no();
    say(dismissMessage);
    expect(shown()).toBeNull();
  });

  it('after a refused Undo, a save of the words that fails is said again', async () => {
    say(() => toast('Passed.', { undo: undo('a', () => Promise.reject(new ApiError(409, 'Changed.'))), box: fails('a') }));
    type('too far');
    await act(async () => { runUndo(); });
    await tick(1000);
    await enter();
    expect(shown()).toBe("Couldn't save a. No room.");
  });
});


describe('the words saved last win', () => {
  const later = () => { let ok!: () => void, no!: (e: Error) => void; const p = new Promise<void>((y, n) => { ok = y; no = n; }); return { p, ok, no }; };

  it('a save waits for the one still out on the same job, and no other job waits', async () => {
    window.dispatchEvent(new Event('pageshow')); // tests above left the page
    const first = later();
    const sent: string[] = [];
    void saveWords('x:1', () => { sent.push('first'); return first.p; }).catch(() => 0);
    void saveWords('x:1', async () => { sent.push('second'); });
    void saveWords('x:2', async () => { sent.push('other'); });
    expect(sent).toEqual(['first', 'other']);
    await act(async () => first.no(new Error('No room.')));
    expect(sent).toEqual(['first', 'other', 'second']);
  });

  it('a page being left sends the waiting save at once', async () => {
    const first = later();
    const sent: string[] = [];
    void saveWords('x:3', () => first.p);
    void saveWords('x:3', async () => { sent.push('second'); });
    window.dispatchEvent(new Event('pagehide'));
    expect(sent).toEqual(['second']);
    window.dispatchEvent(new Event('pageshow'));
    await act(async () => first.ok());
    expect(sent).toEqual(['second']);
  });
});

describe('a refused save of words that newer ones replace', () => {
  const box = (words: string, send: () => Promise<unknown>) => messageBox({ words, label: 'Reason', placeholder: '', failed: "Couldn't save.", send: () => saveWords(words, send).then(() => () => undefined) });
  const refused = () => Promise.reject(new Error('No room.'));
  const shown = () => screen.queryByText(/Couldn't save/);

  it('goes once later words are saved, and is not sent again', async () => {
    window.dispatchEvent(new Event('pageshow'));
    await act(async () => { await box('y:1', refused).send('mine').catch(() => 0); });
    expect(shown()).not.toBeNull();
    await act(async () => { await saveWords('y:1', async () => undefined); });
    expect(shown()).toBeNull();
  });

  it('is not said when the later words are already on their way: only theirs are kept', async () => {
    let no!: (e: Error) => void;
    const first = box('y:2', () => new Promise((_y, n) => { no = n; })).send('mine').catch(() => 0);
    const second = box('y:2', refused).send('later').catch(() => 0);
    await act(async () => { no(new Error('No room.')); await first; await second; });
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('later');
    act(() => dismissMessage());
    expect(shown()).toBeNull();
  });
});

describe('an Undo that would let the app send again', () => {
  it('a delete whose Undo stands alone is not reached by the Undo of a later decision', async () => {
    const restored = vi.fn(async () => undefined), passed = vi.fn(async () => undefined);
    say(() => toast('Deleted.', { undo: { ...undo('the answer', restored), alone: true } }));
    say(() => toast('Passed.', { undo: undo('the pass', passed) }));
    await act(async () => { runUndo(); });
    await act(async () => { runUndo(); });
    expect([passed.mock.calls.length, restored.mock.calls.length]).toEqual([1, 0]);
  });

  it('and is taken at once, while it is the newest', async () => {
    const restored = vi.fn(async () => undefined);
    say(() => toast('Deleted.', { undo: { ...undo('the answer', restored), alone: true } }));
    await act(async () => { runUndo(); });
    expect(restored).toHaveBeenCalledOnce();
  });

  it('a setting forgotten has no Undo left, on its message or for Z', async () => {
    const back = vi.fn(async () => undefined);
    say(() => toast('Saved.', { undo: { ...undo('the setting', back), control: 'c' } }));
    say(() => forgetUndo('c'));
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
    await act(async () => { runUndo(); });
    expect(back).not.toHaveBeenCalled();
  });
});

it('a message taken away by its id goes, shown or waiting, and the others stay', async () => {
  say(() => toast.error('Refused', { id: 'a' }));
  say(() => toast('Saved', { id: 'b' }));
  say(() => unsay('b')); // still waiting behind the failure
  say(() => toast('Other', { id: 'c' }));
  say(() => unsay('a'));
  expect(shown()).toBe('Other');
  say(() => unsay('nothing'));
  expect(shown()).toBe('Other');
  say(() => unsay('c'));
  expect(shown()).toBeNull();
});
