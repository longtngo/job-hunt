import { StrictMode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { EMPTY_TRACE, type ChatMessage, type JobSummary } from '@jh/shared';
import { toast } from '@/lib/messages';
import { detail, noLearning, testQueryClient } from '../test/fixtures';
import { server } from '../test/setup';
import App from './app';

// The chat beside the job, against a server whose answers are written by hand: `say` adds text to a job's answer, `end` saves it.
const job = (id: number): JobSummary => ({
  id, url: `https://x.test/${id}`, status: 'ingested', outcome: null, company: `Co${id}`, companySource: 'post', via: [], title: 'Engineer',
  workMode: 'Remote', location: null, salary: null, salaryShort: null, techs: ['Go'], score: 9 - id, stale: false, unscored: false, dealbreakerHit: false,
  statusChangedAt: '2026-11-01', roundCount: 0, why: null, archived: false, isNew: false, movedBack: false, snoozedFrom: null, snoozeUntil: null, wokeAt: null, byHand: false, ratedByYou: 0, scoreYours: false, researchSkipped: null, duplicateOf: null, similarApplied: null, matchFailed: false, matchedBy: null, applyAgain: false, copyBlock: false, blockedBy: null, followUpOn: null, followUpReason: null, hasChat: false, stopped: false,
});
type Chat = { rows: ChatMessage[]; busy: boolean; text: string; stream?: ReadableStreamDefaultController<Uint8Array> };
let chats: Map<string, Chat>;
const chat = (id: number | string) => chats.get(String(id)) ?? chats.set(String(id), { rows: [], busy: false, text: '' }).get(String(id))!;
const row = (c: Chat, role: ChatMessage['role'], text: string, outcome: ChatMessage['outcome'] = null): ChatMessage => ({ id: c.rows.length + 1, role, text, outcome, error: null, at: '2026-11-30T10:00:00.000Z', trace: EMPTY_TRACE });
const say = (id: number, text: string) => act(async () => { const c = chat(id); c.text += text; c.stream!.enqueue(new TextEncoder().encode(text)); await new Promise((r) => setTimeout(r, 30)); });
const save = (id: number, outcome: ChatMessage['outcome']) => {
  const c = chat(id);
  c.rows.push(row(c, 'assistant', c.text, outcome));
  c.busy = false;
  c.stream!.close();
};
const end = (id: number) => act(async () => { save(id, 'done'); await new Promise((r) => setTimeout(r, 80)); });

beforeEach(() => {
  chats = new Map();
  toast.dismiss();
  localStorage.clear();
  server.use(
    http.get('*/api/jobs', () => HttpResponse.json({ noProfile: false, rejected: [], line: 5, jobs: [1, 2, 3].map((id) => ({ ...job(id), hasChat: chat(id).rows.length > 0 })) })),
    http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id), { company: `Co${params.id}` }))),
    http.get('*/api/jobs/:id/chat', ({ params }) => { const c = chat(String(params.id)); return HttpResponse.json({ messages: c.rows, busy: c.busy, sources: [] }); }),
    http.post('*/api/jobs/:id/chat', async ({ params, request }) => {
      const c = chat(String(params.id));
      const body = await request.json() as { text: string };
      c.rows.push(row(c, 'user', body.text));
      c.busy = true;
      c.text = '';
      return new HttpResponse(new ReadableStream<Uint8Array>({ start: (s) => { c.stream = s; } }), { headers: { 'content-type': 'text/plain' } });
    }),
    http.post('*/api/jobs/:id/chat/stop', ({ params }) => { save(Number(params.id), 'stopped'); return new HttpResponse(null, { status: 204 }); }),
    http.delete('*/api/jobs/:id/chat', ({ params }) => {
      const c = chat(String(params.id));
      if (c.busy) return HttpResponse.json({ message: 'A reply is still coming.' }, { status: 409 });
      c.rows = [];
      return new HttpResponse(null, { status: 204 });
    }),
    http.get('*/api/profile', () => HttpResponse.json({ resumeFile: 'r.pdf' })),
    http.get('*/api/learning', () => HttpResponse.json(noLearning)),
    http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })),
    http.get('*/api/apply/answers', () => HttpResponse.json([])),
    http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
    http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false, login: null, profile: null, task: null, view: 'none' } })),
  );
});

// Strict, as the dev build is: an effect that runs twice on mount must do its work once.
const start = () => render(<StrictMode><QueryClientProvider client={testQueryClient()}><App /></QueryClientProvider></StrictMode>);
const card = (id: number) => document.querySelector<HTMLElement>(`article[data-job-id="${id}"]`)!;
const rowChat = (id: number) => within(card(id)).getByRole('button', { name: new RegExp(`^Ask about Co${id}`) });
const openRowChat = async (id: number) => { await waitFor(() => expect(card(id)).toBeTruthy()); fireEvent.click(rowChat(id)); await heading(id); };
const heading = (id: number) => screen.findByRole('heading', { name: new RegExp(`^Ask about Co${id}`) });
const openJob = (id: number) => fireEvent.click(card(id));
const chatRegion = () => screen.getByRole('region', { name: 'Chat' });
const box = () => within(chatRegion()).getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
const ask = async (text: string) => {
  fireEvent.change(box(), { target: { value: text } });
  await waitFor(() => expect(within(chatRegion()).getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBeNull());
  fireEvent.keyDown(box(), { key: 'Enter' });
  await within(chatRegion()).findByRole('button', { name: 'Stop' });
};
const messages = () => within(within(chatRegion()).getByRole('region', { name: 'Messages' }));
const said = () => chatRegion().querySelector('[data-said]')!.textContent;
const has = (text: string) => waitFor(() => expect(messages().getByText(text)).toBeTruthy());
const toasts = () => [...document.querySelectorAll('[data-message-bar]')].map((b) => b.textContent);

it('an answer goes on while another job is open: the row says so, one message offers Open, and it is there', async () => {
  start();
  await openRowChat(1);
  await ask('why');
  await say(1, 'Because ');
  openJob(2);
  await heading(2); // the chat follows the job
  expect(within(chatRegion()).queryByText('Because')).toBeNull();
  expect(rowChat(1).getAttribute('aria-label')).toMatch(/writing an answer/);
  expect(within(chatRegion()).getByRole('button', { name: 'Co1: writing an answer' })).toBeTruthy();
  await say(1, 'it fits.');
  await end(1);
  await waitFor(() => expect(rowChat(1).getAttribute('aria-label')).toBe('Ask about Co1, answer ready'));
  expect(toasts()).toHaveLength(1);
  expect(toasts()[0]).toContain('Answer ready about Co1');
  expect(within(chatRegion()).getByRole('button', { name: 'Co1: answer ready' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open' }));
  await heading(1);
  await has('Because it fits.');
  await waitFor(() => expect(rowChat(1).getAttribute('aria-label')).toBe('Ask about Co1, has a chat'));
});

it('two jobs answer at once, each into its own chat', async () => {
  start();
  await openRowChat(1);
  await ask('one');
  openJob(2);
  await heading(2);
  await ask('two');
  await say(1, 'first answer');
  await say(2, 'second answer');
  await has('second answer');
  expect(within(chatRegion()).queryByText('first answer')).toBeNull();
  openJob(1);
  await heading(1);
  await has('first answer');
  expect(within(chatRegion()).queryByText('second answer')).toBeNull();
  await end(1);
  await end(2);
  await has('first answer');
});

it('closing the chat does not stop the answer: the part written is there on return, and more arrives', async () => {
  start();
  await openRowChat(1);
  await ask('why');
  await say(1, 'Part ');
  fireEvent.click(screen.getByRole('button', { name: 'Hide chat' }));
  expect(screen.queryByRole('region', { name: 'Chat' })).toBeNull();
  await say(1, 'two.');
  fireEvent.click(rowChat(1));
  await heading(1);
  await has('Part two.');
  expect(said()).toBe(''); // nothing is read out while it arrives
  expect(within(chatRegion()).getByText('Writing the answer')).toBeTruthy();
  await end(1);
  await waitFor(() => expect(within(chatRegion()).queryByText('Writing the answer')).toBeNull());
  expect(messages().getAllByText('Part two.')).toHaveLength(1);
  await waitFor(() => expect(said()).toBe('Part two.')); // read out once, whole, with no message bar
  expect(toasts()).toEqual([]);
});

it('Stop keeps the part written; Clear while an answer is being written is refused and loses nothing', async () => {
  start();
  await openRowChat(1);
  await ask('why');
  await say(1, 'Half of it');
  const clear = async () => {
    fireEvent.keyDown(screen.getByRole('button', { name: 'Chat options' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Clear this chat...' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Clear chat' }));
  };
  await clear();
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('A reply is still coming.'));
  expect(toasts()).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
  await has('Half of it');
  fireEvent.click(await within(chatRegion()).findByRole('button', { name: 'Stop' }));
  await has('Stopped.');
  await within(chatRegion()).findByRole('button', { name: 'Send' });
  expect(said()).toBe(''); // a stopped answer is not read out
  await has('Half of it');
  await clear();
  await has('Ask anything about this job');
  expect(screen.queryByText('A reply is still coming.')).toBeNull();
});

it('a question half typed stays with its job', async () => {
  start();
  await openRowChat(1);
  fireEvent.change(box(), { target: { value: 'for one' } });
  openJob(2);
  await heading(2);
  expect(box().value).toBe('');
  fireEvent.change(box(), { target: { value: 'for two' } });
  openJob(1);
  await heading(1);
  expect(box().value).toBe('for one');
  fireEvent.click(screen.getByRole('button', { name: 'Hide chat' }));
  openJob(2);
  fireEvent.click(rowChat(2));
  await heading(2);
  expect(box().value).toBe('for two');
});

it('arriving text is added to the text there, so a selection in it stays', async () => {
  start();
  await openRowChat(1);
  await ask('why');
  await say(1, 'First words');
  await has('First words');
  const node = within(chatRegion()).getByText('First words').firstChild as Text;
  const range = document.createRange();
  range.setStart(node, 0);
  range.setEnd(node, 5);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await say(1, ' and more');
  await has('First words and more');
  expect(window.getSelection()!.toString()).toBe('First');
  await end(1);
  expect(window.getSelection()!.toString()).toBe('First');
  expect(node.isConnected).toBe(true); // the saved answer is the element that was arriving
});

it('recent chats are in the chat\'s menu and open their job', async () => {
  chat(3).rows.push(row(chat(3), 'user', 'old question'));
  start();
  await openRowChat(1);
  fireEvent.keyDown(screen.getByRole('button', { name: 'Chat options' }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: /^Co3/ }));
  await heading(3);
  await has('old question');
});

// Item 1: a letter typed for the chat must never decide on a job.
/** A key as the browser types it: into whatever has focus once the key's own handlers have run. */
const type = (key: string) => {
  const kept = fireEvent.keyDown(document.activeElement!, { key, shiftKey: key !== key.toLowerCase() });
  const el = document.activeElement;
  if (kept && el instanceof HTMLTextAreaElement) fireEvent.change(el, { target: { value: el.value + key } });
};
const decides = () => {
  const out: string[] = [];
  server.events.on('request:start', ({ request }) => { if (/\/api\/jobs\/\d+(\/status|\/snooze)?$/.test(new URL(request.url).pathname) && request.method !== 'GET') out.push(request.method); });
  return out;
};
const answered = async () => { start(); await openRowChat(1); await ask('why'); await say(1, 'Good pay.'); await end(1); await has('Good pay.'); };

it.each([
  ['the chat title', () => chatRegion().querySelector<HTMLElement>('[data-chat-title]')!],
  ['Hide chat', () => within(chatRegion()).getByRole('button', { name: 'Hide chat' })],
  ['Chat options', () => within(chatRegion()).getByRole('button', { name: 'Chat options' })],
  ['the messages', () => within(chatRegion()).getByRole('region', { name: 'Messages' })],
  ['Copy', () => within(chatRegion()).getAllByRole('button', { name: 'Copy message' })[0]],
  ['Send', () => within(chatRegion()).getByRole('button', { name: 'Send' })],
])('a letter with focus on %s goes into the question box and decides nothing', async (_, from) => {
  await answered();
  const writes = decides();
  for (const k of ['p', 'a', 's', 'o', 'j', 'k', 'z', 'P']) {
    fireEvent.change(box(), { target: { value: '' } });
    const at = from();
    at.removeAttribute('disabled'); // Send with an empty box takes no focus
    act(() => at.focus());
    type(k);
    expect([k, box().value, document.activeElement]).toEqual([k, k, box()]);
  }
  expect(writes).toEqual([]);
  expect(screen.queryByRole('menu')).toBeNull();
});

it('with a chat on screen a letter goes into the question wherever focus is, also after a press elsewhere; once closed it decides', async () => {
  await answered();
  const writes = decides();
  for (const from of [() => card(2), () => screen.getByRole('region', { name: 'Open job' }), () => document.body]) {
    fireEvent.change(box(), { target: { value: '' } });
    fireEvent.pointerDown(document.body);
    act(() => (document.activeElement as HTMLElement).blur());
    act(() => from().focus());
    type('p');
    expect(box().value).toBe('p');
  }
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Hide chat' }));
  act(() => screen.getByRole('region', { name: 'Open job' }).focus());
  type('p'); // the X ends the swallowing at once, and the letters that decide work from the job's section too
  await waitFor(() => expect(writes.length).toBeGreaterThan(0));
});

const pause = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
/** Holds the next question on its way: the server has it once the returned function runs. */
const holdPost = (answer?: () => Response) => {
  let go!: () => void;
  const gate = new Promise<void>((r) => { go = r; });
  server.use(http.post('*/api/jobs/:id/chat', async ({ params, request }) => {
    await gate;
    if (answer) return answer();
    const c = chat(String(params.id));
    c.rows.push(row(c, 'user', ((await request.json()) as { text: string }).text));
    c.busy = true;
    c.text = '';
    return new HttpResponse(new ReadableStream<Uint8Array>({ start: (s) => { c.stream = s; } }), { headers: { 'content-type': 'text/plain' } });
  }));
  return () => act(async () => { go(); await new Promise((r) => setTimeout(r, 80)); });
};
const type_ = async (text: string) => {
  fireEvent.change(box(), { target: { value: text } });
  await waitFor(() => expect(within(chatRegion()).getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBeNull());
  fireEvent.keyDown(box(), { key: 'Enter' });
};

it('a chat opened from another row and closed adds no entry, and Back does not open it again', async () => {
  start();
  await waitFor(() => expect(card(2)).toBeTruthy());
  openJob(2);
  await pause(30);
  await openRowChat(3);
  await pause(30);
  const len = window.history.length;
  fireEvent.click(screen.getByRole('button', { name: 'Hide chat' }));
  await pause(30);
  expect(window.history.length).toBe(len);
  expect(window.location.search).toBe('?job=3');
  await act(async () => { window.history.back(); await new Promise((r) => setTimeout(r, 80)); });
  expect(window.location.search).not.toContain('chat=');
  expect(screen.queryByRole('region', { name: 'Chat' })).toBeNull();
});

it('a refused question goes back in front of what was typed since, on its own line, and says so', async () => {
  const release = holdPost(() => HttpResponse.json({ message: 'A reply is still coming.' }, { status: 409 }));
  start();
  await openRowChat(1);
  await type_('first question');
  fireEvent.change(box(), { target: { value: 'second words' } });
  await release();
  expect(box().value).toBe('first question\nsecond words');
  expect(within(chatRegion()).getByText(/back in the box, above what you typed/)).toBeTruthy();
});

it('no message while the chat is on screen', async () => {
  start();
  await openRowChat(1);
  await ask('why');
  act(() => box().blur()); // a message waits while the person types: nothing may hold this one back
  await end(1);
  await pause(50);
  expect(toasts()).toEqual([]);
  expect(rowChat(1).getAttribute('aria-label')).toBe('Ask about Co1, has a chat');
});

it.each([
  ['stopped', [], 'Ask about Co1, has a chat'],
  ['error', [expect.stringContaining('No answer about Co1. The question is kept.')], 'Ask about Co1, answer failed'],
] as const)('an answer that ends %s while another job is open says %o and marks the row', async (outcome, said_, label) => {
  start();
  await openRowChat(1);
  await ask('why');
  openJob(2);
  await heading(2);
  await act(async () => { save(1, outcome); await new Promise((r) => setTimeout(r, 80)); });
  await waitFor(() => expect(rowChat(1).getAttribute('aria-label')).toBe(label));
  expect(toasts()).toEqual(said_);
});

it('the second press of a double click on Send does not stop the answer', async () => {
  start();
  await openRowChat(1);
  fireEvent.change(box(), { target: { value: 'why' } });
  await waitFor(() => expect(within(chatRegion()).getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBeNull());
  fireEvent.click(within(chatRegion()).getByRole('button', { name: 'Send' }), { detail: 1 }); // a pointer: Enter holds nothing
  fireEvent.click(await within(chatRegion()).findByRole('button', { name: 'Stop' }), { detail: 1 });
  await pause(80);
  expect(chat(1).busy).toBe(true);
});

it.each([['composing', { isComposing: true }], ['key code 229, as Safari sends it', { keyCode: 229 }]] as const)('Enter while %s does not send', async (_, how) => {
  start();
  await openRowChat(1);
  fireEvent.change(box(), { target: { value: 'ni' } });
  await waitFor(() => expect(within(chatRegion()).getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBeNull());
  fireEvent.keyDown(box(), { key: 'Enter', ...how });
  await pause(80);
  expect(chat(1).rows).toEqual([]);
  expect(box().value).toBe('ni');
});

it('Stop pressed before the server has the question stops it once it has', async () => {
  const release = holdPost();
  start();
  await openRowChat(1);
  await type_('why');
  fireEvent.click(await within(chatRegion()).findByRole('button', { name: 'Stop' }));
  await pause(100);
  await release();
  await waitFor(() => expect(chat(1).rows.at(-1)?.outcome).toBe('stopped'), { timeout: 2000 });
});

it('more than 8,000 characters: how many too many is said, nothing is sent, the text stays', async () => {
  start();
  await openRowChat(1);
  fireEvent.change(box(), { target: { value: 'x'.repeat(8003) } });
  expect(within(chatRegion()).getByText('3 characters over the 8,000 limit.')).toBeTruthy();
  expect(within(chatRegion()).getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBe('true');
  fireEvent.keyDown(box(), { key: 'Enter' });
  await pause(80);
  expect(chat(1).rows).toEqual([]);
  expect(box().value).toHaveLength(8003);
});

it('a half-typed question is there after a reload, and gone once sent', async () => {
  const first = start();
  await openRowChat(1);
  fireEvent.change(box(), { target: { value: 'half a' } });
  first.unmount();
  window.history.replaceState(null, '', '/');
  start();
  await openRowChat(1);
  expect(box().value).toBe('half a');
  await ask('whole');
  expect(sessionStorage.getItem('jh.chatDraft.1')).toBeNull();
});

it('an answer shows as Markdown and HTML as typed, an unfinished ** until it ends, and is read out in words', async () => {
  start();
  await openRowChat(1);
  await ask('why');
  await say(1, 'The **pay');
  expect(messages().getByText('The **pay')).toBeTruthy();
  await say(1, '** is good.\n\n- one\n- **two**\n\n3. three\n\n[a](http://x.test) <b>no</b>');
  const at = () => chatRegion().querySelector('[data-answer]')!;
  expect([...at().querySelectorAll('strong')].map((s) => s.textContent)).toEqual(['pay', 'two']);
  expect([...at().querySelectorAll('ul li')].map((s) => s.textContent)).toEqual(['one', 'two']);
  expect(at().querySelector<HTMLLIElement>('ol li')!.value).toBe(3);
  const link = at().querySelector('a')!;
  expect([link.textContent, link.getAttribute('href'), link.target, link.rel]).toEqual(['a', 'http://x.test/', '_blank', 'noopener noreferrer']);
  expect(at().querySelectorAll('b, img')).toHaveLength(0);
  expect(at().textContent).toContain('<b>no</b>');
  expect(at().textContent).not.toContain('**');
  await end(1);
  await waitFor(() => expect(said()).toBe('The pay is good.\n\n- one\n- two\n\n3. three\n\na (http://x.test/) <b>no</b>'));
});

it('while a draft arrives its copy waits and the answer carries the cursor; both are done with when it ends', async () => {
  start();
  await openRowChat(1);
  await ask('why');
  await say(1, 'Here.\n\n```answer\n**Because**');
  const at = () => chatRegion().querySelector('[data-answer]')!;
  const copy = () => within(chatRegion()).getByRole('button', { name: 'Copy draft' });
  await waitFor(() => expect(copy().getAttribute('aria-disabled')).toBe('true'));
  copy().focus();
  expect(at().hasAttribute('data-live')).toBe(true);
  expect(at().querySelectorAll('[data-caret]')).toHaveLength(1);
  await end(1);
  await waitFor(() => expect(copy().getAttribute('aria-disabled')).toBeNull()); // its fence never closed
  expect(document.activeElement).toBe(copy());
  expect(at().hasAttribute('data-live')).toBe(false);
  expect(at().querySelectorAll('[data-caret]')).toHaveLength(0);
  await waitFor(() => expect(said()).toBe('Here.\n\nBecause')); // the draft read as its card shows it
});

it('after a reload in mid-answer the row is marked, and the message comes when it ends', async () => {
  const first = start();
  await openRowChat(1);
  await ask('why');
  first.unmount();
  window.history.replaceState(null, '', '/');
  start();
  await waitFor(() => expect(card(1)).toBeTruthy());
  await waitFor(() => expect(rowChat(1).getAttribute('aria-label')).toBe('Ask about Co1, writing an answer'));
  expect(toasts()).toEqual([]);
  chat(1).rows.push(row(chat(1), 'assistant', 'done', 'done'));
  chat(1).busy = false;
  await waitFor(() => expect(toasts().join()).toContain('Answer ready about Co1'), { timeout: 4000 });
  expect(rowChat(1).getAttribute('aria-label')).toBe('Ask about Co1, answer ready');
});

it('the empty chat says what the AI reads and that it can search the web', async () => {
  start();
  await openRowChat(1);
  await waitFor(() => expect(messages().getByText(/The AI reads the post, the company research, the score.*can search the web/)).toBeTruthy());
});

/** A question whose stream can be cut, with the chat's reads lost until `back()`. */
const lost = () => {
  let down = false;
  server.use(http.get('*/api/jobs/:id/chat', ({ params }) => {
    const c = chat(String(params.id));
    return down ? HttpResponse.error() : HttpResponse.json({ messages: c.rows, busy: c.busy, sources: [] });
  }));
  return { cut: (id: number) => act(async () => { down = true; chat(id).stream!.error(new Error('lost')); await new Promise((r) => setTimeout(r, 80)); }), back: () => { down = false; } };
};

it('a connection lost for a moment does not lose the answer: it is waited for and said', async () => {
  const net = lost();
  start();
  await openRowChat(1);
  await ask('why');
  openJob(2);
  await heading(2);
  await net.cut(1);
  await pause(100);
  expect(rowChat(1).getAttribute('aria-label')).toMatch(/writing an answer/);
  chat(1).rows.push(row(chat(1), 'assistant', 'Late but here', 'done'));
  chat(1).busy = false;
  net.back();
  await waitFor(() => expect(toasts().join()).toContain('Answer ready about Co1'), { timeout: 4000 });
});

it('the open chat recovers by itself after a lost connection', async () => {
  const net = lost();
  start();
  await openRowChat(1);
  await ask('why');
  await net.cut(1);
  chat(1).rows.push(row(chat(1), 'assistant', 'Late but here', 'done'));
  chat(1).busy = false;
  net.back();
  await waitFor(() => expect(messages().getByText('Late but here')).toBeTruthy(), { timeout: 4000 });
  expect(within(chatRegion()).queryByRole('button', { name: 'Retry' })).toBeNull();
});

it('the server gone in mid-answer: the question left with no reply is marked failed and said', async () => {
  const net = lost();
  start();
  await openRowChat(1);
  await ask('why');
  openJob(2);
  await heading(2);
  await net.cut(1);
  chat(1).busy = false; // restarted: the reply was never saved
  net.back();
  await waitFor(() => expect(toasts().join()).toContain('No answer about Co1. The question is kept.'), { timeout: 4000 });
  expect(rowChat(1).getAttribute('aria-label')).toBe('Ask about Co1, answer failed');
});

const reload = async (first: { unmount: () => void }) => {
  first.unmount();
  window.history.replaceState(null, '', '/');
  start();
};

it('a question refused while the person is elsewhere is back in its box after a reload', async () => {
  const release = holdPost(() => HttpResponse.json({ message: 'A reply is still coming.' }, { status: 409 }));
  const first = start();
  await openRowChat(1);
  await type_('first question');
  openJob(2);
  await heading(2);
  await release();
  await reload(first);
  await openRowChat(1);
  await waitFor(() => expect(box().value).toBe('first question'));
});

it('a question the server had not read when the page reloaded is back in its box, once', async () => {
  holdPost();
  const first = start();
  await openRowChat(1);
  await type_('first question');
  await reload(first);
  await openRowChat(1);
  await waitFor(() => expect(box().value).toBe('first question'));
  fireEvent.change(box(), { target: { value: '' } });
  cleanup();
  window.history.replaceState(null, '', '/');
  start();
  await openRowChat(1);
  await pause(100);
  expect(box().value).toBe('');
});

it('a chat whose job goes stops asking for its answer', async () => {
  let reads = 0;
  const first = start();
  await openRowChat(1);
  await ask('why');
  server.use(http.get('*/api/jobs/:id/chat', () => { reads++; return HttpResponse.json({ message: 'no' }, { status: 404 }); }));
  first.unmount();
  window.history.replaceState(null, '', '/');
  start();
  await waitFor(() => expect(reads).toBe(1));
  await pause(2300);
  expect(reads).toBe(1);
});

it('C from the Pass button, then Escape: focus does not go back to Pass, where Enter would pass the job', async () => {
  start();
  await waitFor(() => expect(card(2)).toBeTruthy());
  openJob(2);
  const pass = await screen.findByRole('button', { name: 'Pass' });
  act(() => pass.focus());
  fireEvent.keyDown(pass, { key: 'c' });
  await heading(2);
  await waitFor(() => expect(document.activeElement).toBe(box()));
  fireEvent.keyDown(box(), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Chat' })).toBeNull());
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  expect(document.activeElement!.matches('[data-job-title]')).toBe(true);
});

it('with the list hidden behind the chat, moving to a job scrolls no list row (it would scroll the page); the row comes into sight with the list', async () => {
  const real = window.matchMedia;
  window.matchMedia = ((q: string) => ({ ...real(q), media: q, matches: q === '(max-width: 1365px)', addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
  const orig = Element.prototype.scrollIntoView;
  const rows: (string | null)[] = [];
  Element.prototype.scrollIntoView = function (this: Element) { if (this.matches('article')) rows.push(this.getAttribute('data-job-id')); };
  try {
    start();
    await waitFor(() => expect(card(2)).toBeTruthy());
    openJob(1);
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Pass' }), { key: 'c' });
    await heading(1);
    await waitFor(() => expect(document.activeElement).toBe(box()));
    rows.length = 0;
    fireEvent.click(screen.getByRole('button', { name: /^Next job/ }));
    await heading(2);
    await pause(50);
    expect(rows).toEqual([]);
    fireEvent.keyDown(box(), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Chat' })).toBeNull());
    await waitFor(() => expect(rows).toContain('2'));
  } finally { window.matchMedia = real; Element.prototype.scrollIntoView = orig; }
});
