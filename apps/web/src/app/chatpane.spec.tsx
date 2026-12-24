import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

const start = () => render(<QueryClientProvider client={testQueryClient()}><App /></QueryClientProvider>);
const card = (id: number) => document.querySelector<HTMLElement>(`article[data-job-id="${id}"]`)!;
const rowChat = (id: number) => within(card(id)).getByRole('button', { name: new RegExp(`^Ask about Co${id}`) });
const openRowChat = async (id: number) => { await waitFor(() => expect(card(id)).toBeTruthy()); fireEvent.click(rowChat(id)); await heading(id); };
const heading = (id: number) => screen.findByRole('heading', { name: new RegExp(`^Ask about Co${id}`) });
const openJob = (id: number) => fireEvent.click(card(id));
const chatRegion = () => screen.getByRole('region', { name: 'Chat' });
const box = () => within(chatRegion()).getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
const ask = async (text: string) => {
  fireEvent.change(box(), { target: { value: text } });
  await waitFor(() => expect((within(chatRegion()).getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false));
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
  fireEvent.click(screen.getByRole('button', { name: 'Close chat' }));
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
  await waitFor(() => expect(toasts().join()).toContain('A reply is still coming.'));
  fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
  await has('Half of it');
  fireEvent.click(await within(chatRegion()).findByRole('button', { name: 'Stop' }));
  await has('Stopped.');
  await has('Half of it');
  await clear();
  await has('Ask anything about this job');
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
  fireEvent.click(screen.getByRole('button', { name: 'Close chat' }));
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
  ['Close chat', () => within(chatRegion()).getByRole('button', { name: 'Close chat' })],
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

it('after a press on the chat\'s empty space a letter goes into the box; after one elsewhere it decides again', async () => {
  await answered();
  const writes = decides();
  fireEvent.pointerDown(chatRegion().querySelector('[data-chat-title]')!.parentElement!);
  act(() => (document.activeElement as HTMLElement).blur());
  type('p');
  expect(box().value).toBe('p');
  expect(writes).toEqual([]);
  fireEvent.pointerDown(document.body);
  act(() => (document.activeElement as HTMLElement).blur());
  type('p');
  await waitFor(() => expect(writes.length).toBeGreaterThan(0));
});

it('a deciding key does nothing with focus outside the job, a row or a card', async () => {
  await answered();
  const writes = decides();
  act(() => screen.getAllByRole('button', { name: /Find a job|Add job|Profile/ })[0].focus());
  type('p');
  await new Promise((r) => setTimeout(r, 80));
  expect(writes).toEqual([]);
});
