import { useState } from 'react';
import { act, fireEvent, screen, waitFor, cleanup, within } from '@testing-library/react';
import { spoken } from '../../test/toasts';
import { http, HttpResponse } from 'msw';
import { copy, JOBS_BATCH_MAX, type CreateJobsResult } from '@jh/shared';
import { server } from '../../test/setup';
import { renderWithClient } from '../../test/fixtures';
import { AddJobsDialog } from './AddJobsDialog';
import { Notes } from '@/features/detail/Sections';
import { DetailSheet } from '@/features/detail/DetailSheet';
import { detail } from '../../test/fixtures';
import { useDrafts } from '@/lib/drafts';
import { dismissMessage, runUndo } from '@/lib/messages';
import { EMPTY_DRAFT, type HandDraft } from './HandForm';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const empty: CreateJobsResult = { created: [], new: [], duplicates: [], archived: [], invalid: [], repeatedInBatch: [] };
const LI = 'https://www.linkedin.com/jobs/view/1';
const mixed: CreateJobsResult = {
  ...empty,
  new: ['https://a.test/1', LI],
  duplicates: [{ url: 'https://b.test/2', id: 7, status: 'applied' }],
  archived: [{ url: 'https://c.test/3', id: 9, archivedAt: '2026-11-03T10:00:00.000Z' }],
  invalid: ['not-a-url'],
  repeatedInBatch: ['https://a.test/1'],
};
const TEXT = ['https://a.test/1', 'https://b.test/2', 'https://c.test/3', 'not-a-url', 'https://a.test/1', LI].join('\n');

const setup = (result: CreateJobsResult = mixed, draft: HandDraft = EMPTY_DRAFT) => {
  const posts: { urls: string[]; dryRun?: boolean }[] = [];
  server.use(http.post('*/api/jobs', async ({ request }) => {
    const b = (await request.json()) as { urls: string[]; dryRun?: boolean };
    posts.push(b);
    return HttpResponse.json(b.dryRun ? result : { ...empty, created: b.urls.map((url, id) => ({ url, id })) });
  }), http.get('*/api/jobs', () => HttpResponse.json({ jobs: [] })));
  const props = { onClose: vi.fn(), onOpen: vi.fn(), onAdded: vi.fn(), onDraft: vi.fn(), draft };
  renderWithClient(<AddJobsDialog {...props} />);
  return { posts, ...props };
};
const type = (v: string) => fireEvent.change(screen.getByLabelText('Job links, one on each line'), { target: { value: v } });
const check = async () => { fireEvent.click(screen.getByRole('button', { name: /^Check/ })); await screen.findByRole('button', { name: /^Add \d+ new job/ }); };
const row = (u: string) => screen.getByText(u).closest('li')!;

describe('AddJobsDialog', () => {
  it('opens on Paste links; Type it in shows its intro and form', () => {
    setup();
    expect(screen.getByRole('tab', { name: 'Paste links' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByLabelText('Job links, one on each line')).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Type it in' }), { button: 0 });
    expect(screen.getByText('For a job with no link, or one you want on the board as is. Only the first two are needed. Nothing is read, researched or scored.')).toBeTruthy();
    expect(screen.getByLabelText('Company')).toBeTruthy();
    expect(screen.queryByLabelText('Job links')).toBeNull();
  });

  it('opens on Type it in when a typed draft is kept', () => {
    setup(mixed, { ...EMPTY_DRAFT, company: 'Typed Co' });
    expect(screen.getByRole('tab', { name: 'Type it in' }).getAttribute('aria-selected')).toBe('true');
    expect((screen.getByLabelText('Company') as HTMLInputElement).value).toBe('Typed Co');
  });

  it('pasted text survives a visit to Type it in', () => {
    setup();
    type('https://a.test/1');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Type it in' }), { button: 0 });
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Paste links' }), { button: 0 });
    expect((screen.getByLabelText('Job links, one on each line') as HTMLTextAreaElement).value).toBe('https://a.test/1');
  });

  describe('a save in flight', () => {
    let release: () => void;
    const added = vi.fn();
    function Host() {
      const [open, setOpen] = useState(true);
      const [draft, setDraft] = useState<HandDraft>({ ...EMPTY_DRAFT, company: 'Acme', title: 'Engineer' });
      return (
        <>
          <p data-testid="draft">{draft.company}</p>
          {open && <AddJobsDialog draft={draft} onDraft={setDraft} onClose={() => setOpen(false)} onOpen={vi.fn()} onAdded={(id) => { added(id); setOpen(false); setDraft(EMPTY_DRAFT); }} />}
        </>
      );
    }
    beforeEach(() => {
      added.mockReset();
      const gate = new Promise<void>((r) => { release = r; });
      server.use(http.post('*/api/jobs/manual', async () => { await gate; return HttpResponse.json({ created: { id: 3 } }, { status: 201 }); }), http.get('*/api/jobs', () => HttpResponse.json({ jobs: [] })));
      renderWithClient(<Host />);
      fireEvent.click(screen.getByRole('button', { name: 'Save job' }));
    });
    const lands = async () => {
      expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy(); // still the form that sent it
      release();
      await waitFor(() => expect(added).toHaveBeenCalledWith(3));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByTestId('draft').textContent).toBe('');
    };

    it('the tabs cannot be switched, and the answer lands', async () => {
      await screen.findByRole('button', { name: 'Saving…' });
      fireEvent.mouseDown(screen.getByRole('tab', { name: 'Paste links' }), { button: 0 });
      expect(screen.getByRole('tab', { name: 'Type it in' }).getAttribute('aria-selected')).toBe('true');
      await lands();
    });

    it('Esc does not close it, and the answer lands', async () => {
      await screen.findByRole('button', { name: 'Saving…' });
      fireEvent.keyDown(screen.getByLabelText('Company'), { key: 'Escape' });
      await new Promise((r) => setTimeout(r, 30));
      await lands();
    });

    it('a click outside does not close it, and the answer lands', async () => {
      await screen.findByRole('button', { name: 'Saving…' });
      const scrim = document.querySelector('[data-slot="dialog-overlay"]') as HTMLElement;
      fireEvent.pointerDown(scrim, { button: 0 }); // Radix dismisses on a primary pointerdown outside once the click follows
      fireEvent.click(scrim);
      await new Promise((r) => setTimeout(r, 30));
      await lands();
    });

    it('the close button does not close it, and the answer lands', async () => {
      await screen.findByRole('button', { name: 'Saving…' });
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      await new Promise((r) => setTimeout(r, 30));
      await lands();
    });
  });

  describe('focus on close', () => {
    function Host() {
      const [open, setOpen] = useState(false);
      const [draft, setDraft] = useState<HandDraft>(EMPTY_DRAFT);
      return (
        <>
          <button onClick={() => setOpen(true)}>Opener</button>
          {open && <AddJobsDialog draft={draft} onDraft={setDraft} onClose={() => setOpen(false)} onOpen={vi.fn()} onAdded={() => setOpen(false)} />}
        </>
      );
    }
    const open = () => { const o = screen.getByRole('button', { name: 'Opener' }); o.focus(); fireEvent.click(o); return o; };

    it('Esc gives focus back to what opened the dialog', async () => {
      renderWithClient(<Host />);
      const opener = open();
      fireEvent.keyDown(screen.getByLabelText('Job links, one on each line'), { key: 'Escape' });
      await waitFor(() => expect(document.activeElement).toBe(opener));
    });

    it('a job saved by hand does not, so the caller can focus its row', async () => {
      server.use(http.post('*/api/jobs/manual', () => HttpResponse.json({ created: { id: 3 } }, { status: 201 })), http.get('*/api/jobs', () => HttpResponse.json({ jobs: [] })));
      renderWithClient(<Host />);
      const opener = open();
      fireEvent.mouseDown(screen.getByRole('tab', { name: 'Type it in' }), { button: 0 });
      fireEvent.change(screen.getByLabelText('Company'), { target: { value: 'Acme' } });
      fireEvent.change(screen.getByLabelText('Job title'), { target: { value: 'Engineer' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save job' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await new Promise((r) => setTimeout(r, 50));
      expect(document.activeElement).not.toBe(opener);
    });
  });

  it('Cancel closes and keeps the typed job', () => {
    const { onDraft, onClose } = setup(mixed, { ...EMPTY_DRAFT, company: 'Typed Co' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onDraft).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  describe('what was typed is kept until it is used', () => {
    function Host({ onAdded = () => undefined }: { onAdded?: () => void }) {
      const [open, setOpen] = useState(true);
      const [draft, setDraft] = useState<HandDraft>(EMPTY_DRAFT);
      return (
        <>
          <button onClick={() => setOpen((o) => !o)}>Toggle</button>
          {open && <AddJobsDialog draft={draft} onDraft={setDraft} onClose={() => setOpen(false)} onOpen={vi.fn()} onAdded={() => { onAdded(); setOpen(false); }} />}
        </>
      );
    }
    const box = () => screen.getByLabelText('Job links, one on each line') as HTMLTextAreaElement;
    const toggle = () => fireEvent.click(screen.getByRole('button', { name: 'Toggle', hidden: true }));
    const jobs = (answer: (b: { urls: string[]; dryRun?: boolean }) => CreateJobsResult | Promise<CreateJobsResult>) => server.use(
      http.post('*/api/jobs', async ({ request }) => HttpResponse.json(await answer((await request.json()) as { urls: string[] }))),
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [] })),
    );
    const add = async () => { fireEvent.click(screen.getByRole('button', { name: /^Check/ })); fireEvent.click(await screen.findByRole('button', { name: /^Add \d/ })); };

    it('opens with the field of the tab shown focused, not the close button', async () => {
      jobs(() => empty);
      renderWithClient(<Host />);
      await waitFor(() => expect(document.activeElement).toBe(box()));
      fireEvent.mouseDown(screen.getByRole('tab', { name: 'Type it in' }), { button: 0 });
      fireEvent.change(screen.getByLabelText('Company'), { target: { value: 'A' } });
      toggle();
      toggle();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Company')));
    });

    it('both half done: the tab used last comes back', async () => {
      jobs(() => empty);
      renderWithClient(<Host />);
      type('https://a.test/1');
      fireEvent.mouseDown(screen.getByRole('tab', { name: 'Type it in' }), { button: 0 });
      fireEvent.change(screen.getByLabelText('Company'), { target: { value: 'A' } });
      fireEvent.mouseDown(screen.getByRole('tab', { name: 'Paste links' }), { button: 0 });
      toggle();
      toggle();
      expect(screen.getByRole('tab', { name: 'Paste links' }).getAttribute('aria-selected')).toBe('true');
      fireEvent.mouseDown(screen.getByRole('tab', { name: 'Type it in' }), { button: 0 });
      toggle();
      toggle();
      expect(screen.getByRole('tab', { name: 'Type it in' }).getAttribute('aria-selected')).toBe('true');
    });

    const undo = (title: string) => ([...spoken.getHistory()].reverse().find((x) => 'title' in x && x.title === title) as unknown as { action: { onClick: () => void } }).action.onClick();

    it('Clear empties the links, and its Undo brings them back', async () => {
      jobs(() => empty);
      renderWithClient(<Host />);
      expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
      type('https://a.test/1');
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
      expect(box().value).toBe('');
      expect(document.activeElement).toBe(box());
      act(() => undo('Cleared the links'));
      await waitFor(() => expect(box().value).toBe('https://a.test/1'));
    });

    it('Clear empties the typed job, and its Undo brings it back', async () => {
      jobs(() => empty);
      renderWithClient(<Host />);
      fireEvent.mouseDown(screen.getByRole('tab', { name: 'Type it in' }), { button: 0 });
      const company = () => screen.getByLabelText('Company') as HTMLInputElement;
      expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
      fireEvent.change(company(), { target: { value: 'Typed Co' } });
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
      expect(company().value).toBe('');
      expect(document.activeElement).toBe(company());
      act(() => undo('Cleared what you typed'));
      await waitFor(() => expect(company().value).toBe('Typed Co'));
    });

    it.each([
      ['in brackets', 'the role (https://a.test/1)', ['https://a.test/1']],
      ['in angle brackets', '<https://a.test/1>', ['https://a.test/1']],
      ['as a markdown link', '[Senior Engineer](https://a.test/1)', ['https://a.test/1']],
      ['in quotes', '"https://a.test/1" \u201chttps://a.test/2\u201d \'https://a.test/3\'', ['https://a.test/1', 'https://a.test/2', 'https://a.test/3']],
      ['before a full stop or comma', 'see https://a.test/1, then https://a.test/2.', ['https://a.test/1', 'https://a.test/2']],
      ['with brackets of its own', 'https://a.test/role_(remote)', ['https://a.test/role_(remote)']],
      ['beside one with no https', 'https://a.test/1 www.b.test/2', ['https://a.test/1', 'www.b.test/2']],
      ['on a line of its own words', 'not-a-url\nhttps://a.test/1', ['https://a.test/1']],
    ])('reads a link %s', async (_how, text, urls) => {
      const sent: string[][] = [];
      jobs((b) => { sent.push(b.urls); return empty; });
      renderWithClient(<Host />);
      type(text);
      fireEvent.click(screen.getByRole('button', { name: /^Check/ }));
      await waitFor(() => expect(sent).toEqual([urls]));
    });

    it('pasted links come back after Escape, Cancel and a click outside', async () => {
      jobs(() => empty);
      renderWithClient(<Host />);
      type('https://a.test/1');
      for (const close of [
        () => fireEvent.keyDown(box(), { key: 'Escape' }),
        () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })),
        () => toggle(),
      ]) {
        close();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        toggle();
        expect(box().value).toBe('https://a.test/1');
      }
    });

    it('once added, only the refused links stay', async () => {
      jobs((b) => (b.dryRun ? { ...empty, new: ['https://a.test/1'], invalid: ['nope'] } : { ...empty, created: [{ url: 'https://a.test/1', id: 1 }] }));
      const added = vi.fn();
      renderWithClient(<Host onAdded={added} />);
      type('https://a.test/1\nnope');
      await add();
      await waitFor(() => expect(added).toHaveBeenCalled());
      toggle();
      expect(box().value).toBe('nope');
    });

    it('once added, the lines without a link stay in the box, in place', async () => {
      jobs((b) => (b.dryRun ? { ...empty, new: ['https://a.test/1'] } : { ...empty, created: [{ url: 'https://a.test/1', id: 1 }] }));
      const added = vi.fn();
      renderWithClient(<Host onAdded={added} />);
      type('first note\nhttps://a.test/1\nsecond note');
      await add();
      await waitFor(() => expect(added).toHaveBeenCalled());
      toggle();
      expect(box().value).toBe('first note\nsecond note');
    });

    it('a link that was not added after all keeps the box open and says why', async () => {
      jobs((b) => (b.dryRun
        ? { ...empty, new: ['https://a.test/1', 'https://a.test/2'] }
        : { ...empty, created: [{ url: 'https://a.test/1', id: 1 }], duplicates: [{ url: 'https://a.test/2', id: 2, status: 'applied' }] }));
      const added = vi.fn();
      renderWithClient(<Host onAdded={added} />);
      type('https://a.test/1\nhttps://a.test/2');
      await add();
      await screen.findByText('Already in Applied');
      expect(screen.getByText('Added')).toBeTruthy();
      expect(screen.getAllByRole('button', { name: 'Open' })).toHaveLength(2);
      expect(screen.queryByRole('button', { name: /^Add/ })).toBeNull();
      expect(screen.getAllByRole('button', { name: 'Close' }).length).toBeGreaterThan(0);
      expect(added).not.toHaveBeenCalled();
    });

    it('the box does not close while the links are being added', async () => {
      let release!: () => void;
      const held = new Promise<void>((r) => { release = r; });
      jobs(async (b) => { if (b.dryRun) return { ...empty, new: ['https://a.test/1'] }; await held; return { ...empty, created: [{ url: 'https://a.test/1', id: 1 }] }; });
      const added = vi.fn();
      renderWithClient(<Host onAdded={added} />);
      type('https://a.test/1');
      await add();
      expect(screen.getByRole('button', { name: 'Adding...' })).toBeTruthy();
      fireEvent.keyDown(box(), { key: 'Escape' });
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Cancel' }).getAttribute('aria-disabled')).toBe('true');
      release();
      await waitFor(() => expect(added).toHaveBeenCalled());
    });

    it('the box taken away mid-add (the phone Back): the answer still empties it and moves nobody', async () => {
      let release!: () => void;
      const held = new Promise<void>((r) => { release = r; });
      jobs(async (b) => { if (b.dryRun) return { ...empty, new: ['https://a.test/1'] }; await held; return { ...empty, created: [{ url: 'https://a.test/1', id: 1 }] }; });
      const added = vi.fn();
      renderWithClient(<Host onAdded={added} />);
      type('https://a.test/1');
      await add();
      toggle();
      release();
      await new Promise((r) => setTimeout(r, 50));
      toggle();
      expect(box().value).toBe('');
      expect(added).not.toHaveBeenCalled();
    });

    it('a typed job saved after its box was taken away lets the draft go and moves nobody', async () => {
      let release!: () => void;
      const held = new Promise<void>((r) => { release = r; });
      server.use(http.post('*/api/jobs/manual', async () => { await held; return HttpResponse.json({ created: { id: 3 } }, { status: 201 }); }), http.get('*/api/jobs', () => HttpResponse.json({ jobs: [] })));
      const added = vi.fn();
      renderWithClient(<Host onAdded={added} />);
      fireEvent.mouseDown(screen.getByRole('tab', { name: 'Type it in' }), { button: 0 });
      fireEvent.change(screen.getByLabelText('Company'), { target: { value: 'Acme' } });
      fireEvent.change(screen.getByLabelText('Job title'), { target: { value: 'Engineer' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save job' }));
      await screen.findByRole('button', { name: 'Saving…' });
      toggle();
      release();
      await new Promise((r) => setTimeout(r, 50));
      toggle();
      expect(screen.getByRole('tab', { name: 'Paste links' }).getAttribute('aria-selected')).toBe('true');
      expect(added).not.toHaveBeenCalled();
    });
  });

  it('Check button counts non-empty lines, is disabled when empty', () => {
    setup();
    expect(screen.getByRole('button', { name: 'Check 0 links' }).getAttribute('aria-disabled')).toBe('true');
    type('https://a.test/1\n\n  \nhttps://a.test/2');
    expect(screen.getByRole('button', { name: 'Check 2 links' })).toBeTruthy();
    type('https://a.test/1');
    expect(screen.getByRole('button', { name: 'Check 1 link' })).toBeTruthy();
  });

  it('a line without a link is one row, and the button counts links only', async () => {
    const { posts } = setup({ ...empty, new: ['https://a.test/1'], invalid: ['Senior engineer at Acme'] });
    type('  Senior engineer at Acme  \nhttps://a.test/1');
    fireEvent.click(screen.getByRole('button', { name: 'Check 1 link' }));
    expect(await screen.findAllByRole('listitem')).toHaveLength(2);
    expect(posts[0].urls).toEqual(['https://a.test/1']); // the line with no link is shown, never sent
    expect(screen.getAllByRole('listitem')[0].textContent).toBe('Senior engineer at AcmeNot a job link');
  });

  it('the limit counts links only: 10 links and 42 lines without one can be checked', async () => {
    const links = Array.from({ length: 10 }, (_, i) => `https://a.test/${i}`);
    const { posts } = setup({ ...empty, new: links });
    type([...links, ...Array.from({ length: 42 }, (_, i) => `note ${i}`)].join('\n'));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check 10 links' }));
    expect(await screen.findAllByRole('listitem')).toHaveLength(52);
    expect(posts[0].urls).toEqual(links);
  });

  it('words alone are no link: nothing to check, and the line under the box says why', () => {
    setup();
    const under = () => document.getElementById('add-links-h')!.textContent;
    const usual = under();
    type('Senior engineer at Acme');
    expect(under()).toBe('No link found in this text.');
    type('');
    expect(under()).toBe(usual);
    type('Senior engineer at Acme');
    expect(screen.getByRole('button', { name: 'Check 0 links' }).getAttribute('aria-disabled')).toBe('true');
  });

  it('splits on any whitespace: two links on one line are two rows, the first a duplicate', async () => {
    const { posts } = setup({ ...empty, duplicates: [{ url: 'https://b.test/2', id: 7, status: 'applied' }], new: ['https://d.test/4'] });
    type('https://b.test/2 https://d.test/4\thttps://e.test/5');
    expect(screen.getByRole('button', { name: 'Check 3 links' })).toBeTruthy();
    await check();
    expect(posts[0].urls).toEqual(['https://b.test/2', 'https://d.test/4', 'https://e.test/5']);
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain('Already in Applied');
    expect(rows[1].textContent).toContain('New');
  });

  it('a link that is another post of a job you have says which job, opens it and is not counted', async () => {
    const post = { id: 7, company: 'Acme', companySource: 'post' as const, via: [], url: 'https://x.test/7', status: 'done' as const, archived: false, title: 'Cook',
      history: [{ kind: 'done' as const, outcome: 'Abandoned' as const, ended: 'passed' as const, at: '2026-12-04T12:00:00.000Z' }] };
    const { onOpen } = setup({ ...empty, duplicates: [{ url: 'https://b.test/2', id: 7, status: 'done', post }], new: ['https://d.test/4'] });
    type('https://b.test/2\nhttps://d.test/4');
    await check();
    expect(row('https://b.test/2').textContent).toContain('Already a post of Cook, Acme (you passed Dec 4)');
    expect(screen.getByRole('button', { name: 'Add 1 new job' })).toBeTruthy();
    fireEvent.click(within(row('https://b.test/2')).getByRole('button', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalledWith(7);
  });

  it('a duplicate still in the Inbox says inbox, not its status key', async () => {
    setup({ ...empty, duplicates: [{ url: 'https://b.test/2', id: 7, status: 'ingested' }] });
    type('https://b.test/2');
    fireEvent.click(screen.getByRole('button', { name: 'Check 1 link' }));
    expect((await screen.findByRole('listitem')).textContent).toContain('Already in Inbox');
  });

  it('mixed batch: per-line rows and the new count', async () => {
    const { posts } = setup();
    type(TEXT);
    await check();
    expect(posts[0]).toEqual({ urls: TEXT.split('\n').filter((l) => l.startsWith('http')), dryRun: true });
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(6);
    expect(rows[0].textContent).toContain('New');
    expect(rows[1].textContent).toContain('Already in Applied');
    expect(rows[2].textContent).toMatch(/Archived Nov 3/);
    expect(rows[3].textContent).toContain('Not a job link');
    expect(rows[4].textContent).toContain('Repeated above');
    expect(rows[5].textContent).toContain('New');
    expect(rows[5].textContent).toContain('read in your browser, one at a time');
    expect(rows[0].textContent).not.toContain('read in your browser');
    expect(screen.getByRole('button', { name: 'Add 2 new jobs' })).toBeTruthy();
  });

  it('editing after a check goes back to Check and drops the rows', async () => {
    setup();
    type(TEXT);
    await check();
    type(TEXT + '\nhttps://d.test/4');
    expect(screen.getByRole('button', { name: 'Check 6 links' })).toBeTruthy();
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  it('Open on a duplicate row reports its job id', async () => {
    const { onOpen } = setup();
    type(TEXT);
    await check();
    fireEvent.click(row('https://b.test/2').querySelector('button')!);
    expect(onOpen).toHaveBeenCalledWith(7);
  });

  it('Restore PATCHes archived:false and marks the row restored', async () => {
    setup();
    let body: unknown;
    server.use(http.patch('*/api/jobs/9', async ({ request }) => { body = await request.json(); return HttpResponse.json({}); }));
    type(TEXT);
    await check();
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(row('https://c.test/3').textContent).toContain('Restored'));
    expect(body).toEqual({ archived: false });
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
  });

  it('Add posts only the new urls (no dryRun) and reports success', async () => {
    const { posts, onAdded } = setup();
    type(TEXT);
    await check();
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 new jobs' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    expect(onAdded.mock.calls[0]).toEqual([]); // no id: only a job saved by hand clears the hand draft and takes focus
    expect(posts[1]).toEqual({ urls: ['https://a.test/1', LI] });
  });

  it('nothing new: Add is disabled', async () => {
    setup({ ...empty, invalid: ['https://x'] });
    type('https://x');
    await screen.findByRole('button', { name: 'Check 1 link' });
    fireEvent.click(screen.getByRole('button', { name: 'Check 1 link' }));
    const add = (await screen.findByRole('button', { name: 'Nothing new to add' })) as HTMLButtonElement;
    expect(add.getAttribute('aria-disabled')).toBe('true');
  });

  it('a failed add keeps the dialog open', async () => {
    const { onAdded } = setup();
    type(TEXT);
    await check();
    server.use(http.post('*/api/jobs', () => new HttpResponse(null, { status: 500 })));
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 new jobs' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add 2 new jobs' })).toBeTruthy());
    expect(onAdded).not.toHaveBeenCalled();
  });

  it('the textarea is locked while a check is in flight, so a late result cannot match edited text', async () => {
    setup();
    server.use(http.post('*/api/jobs', async () => { await new Promise((r) => setTimeout(r, 150)); return HttpResponse.json(mixed); }));
    type(TEXT);
    fireEvent.click(screen.getByRole('button', { name: /^Check/ }));
    await waitFor(() => expect((screen.getByLabelText('Job links, one on each line') as HTMLTextAreaElement).disabled).toBe(true));
    await screen.findByRole('button', { name: /^Add/ });
    expect((screen.getByLabelText('Job links, one on each line') as HTMLTextAreaElement).disabled).toBe(false);
  });

  it('sends each link without its tracking parameters, and lists it that way', async () => {
    const clean = 'https://a.test/1?id=4';
    const { posts } = setup({ ...empty, new: [clean] });
    type(`${clean}&utm_source=li&gh_src=x`);
    await check();
    expect(posts[0]).toEqual({ urls: [clean], dryRun: true });
    expect(row(clean).textContent).toContain('New');
  });

  it(`refuses more than ${JOBS_BATCH_MAX} links before sending anything`, () => {
    const { posts } = setup();
    const links = (n: number) => Array.from({ length: n }, (_, i) => `https://a.test/${i}`).join('\n');
    type(links(JOBS_BATCH_MAX + 1));
    // The Button keeps focus when disabled, so it carries aria-disabled; a click does nothing.
    expect(screen.getByRole('button', { name: /^Check/ }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /^Check/ }));
    screen.getByText(copy.tooManyLinks(JOBS_BATCH_MAX + 1));
    expect(posts).toEqual([]);
    type(links(JOBS_BATCH_MAX));
    expect(screen.getByRole('button', { name: /^Check/ }).getAttribute('aria-disabled')).toBeNull();
    expect(screen.queryByText(copy.tooManyLinks(JOBS_BATCH_MAX + 1))).toBeNull();
  });
});

describe('Undo of a job added by hand while text typed on it is not saved (M1)', () => {
  /** A question typed in the job's chat box, or words in a new round's form. */
  const Typed = ({ k }: { k: string }) => { useDrafts<string>().set(k, 'typed'); return null; };
  it.each([
    ['a note', <Notes id={41} initial="" />, () => fireEvent.change(screen.getByPlaceholderText('Anything you want to remember about this job'), { target: { value: 'call Sam' } })],
    ['a chat question', <Typed k="chat:41" />, () => undefined],
    ['a new round', <Typed k="new-41" />, () => undefined],
  ])('%s: refused in words, nothing taken out', async (_n, extra, type) => {
    let undone = 0;
    server.use(
      http.post('*/api/jobs/manual', () => HttpResponse.json({ created: { id: 41 } }, { status: 201 })),
      http.post('*/api/jobs/41/manual/undo', () => { undone++; return HttpResponse.json({}); }),
      http.patch('*/api/jobs/41', () => HttpResponse.json({})),
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [], noProfile: false })),
    );
    renderWithClient(<><AddJobsDialog onClose={() => undefined} onOpen={() => undefined} onAdded={() => undefined} draft={{ ...EMPTY_DRAFT, company: 'Zed', title: 'Engineer' }} onDraft={() => undefined} homeCity={null} />{extra}</>);
    fireEvent.click(screen.getByRole('button', { name: /^Save job/ }));
    const undo = await screen.findByRole('button', { name: /^Undo/, hidden: true });
    type();
    fireEvent.click(undo, { detail: 0 });
    expect(await screen.findByText(/Couldn't take it out: Zed, Engineer stays in your Inbox\. It has text you typed that is not saved\./, undefined, { timeout: 500 })).toBeTruthy();
    expect(undone).toBe(0);
    await act(() => new Promise<void>((r) => setTimeout(r, 700))); // the note's own debounce saves inside this test, not at its end
  });
});

describe('what an Undo of a hand-added job looks at, and where it leaves the person', () => {
  const serve = (notes: () => Response | Promise<Response> = () => HttpResponse.json({})) => {
    const st = { undone: 0 };
    server.use(
      http.post('*/api/jobs/manual', () => HttpResponse.json({ created: { id: 41 } }, { status: 201 })),
      http.post('*/api/jobs/41/manual/undo', () => { st.undone++; return HttpResponse.json({}); }),
      http.patch('*/api/jobs/41', notes),
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [], noProfile: false })),
      http.get('*/api/jobs/41', () => HttpResponse.json(detail(41, { scoreDetail: { score: 7, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], breakdown: { skills: 7, level: 7, location: 7, pay: 7, culture: 7 } } }))),
      http.get('*/api/jobs/41/runs', () => HttpResponse.json([])),
    );
    return st;
  };
  const save = async (extra?: React.ReactElement) => {
    renderWithClient(<><AddJobsDialog onClose={() => undefined} onOpen={() => undefined} onAdded={() => undefined} draft={{ ...EMPTY_DRAFT, company: 'Zed', title: 'Engineer' }} onDraft={() => undefined} homeCity={null} />{extra}</>);
    fireEvent.click(screen.getByRole('button', { name: /^Save job/ }));
    return screen.findByRole('button', { name: /^Undo/, hidden: true });
  };
  const refused = () => screen.findByText(/It has text you typed that is not saved\./, undefined, { timeout: 1500 });
  const note = () => fireEvent.change(screen.getByPlaceholderText('Anything you want to remember about this job'), { target: { value: 'call Sam' } });
  const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

  it.each([
    ['still out', () => new Promise<Response>(() => undefined)],
    ['refused', () => HttpResponse.json({ message: 'disk full' }, { status: 500 })],
  ])('a note whose save is %s keeps the job', async (_n, answer) => {
    const st = serve(answer);
    const undo = await save(<Notes id={41} initial="" />);
    note();
    await wait(800);
    // A refused save's own error stands over the message: closed, then Z.
    act(() => { if (undo.isConnected) return runUndo(); dismissMessage(); runUndo(); });
    expect(await refused()).toBeTruthy();
    expect(st.undone).toBe(0);
    cleanup(); // leaving sends a refused note again: inside this test, not into the next
    await wait(50);
  });

  it('a note that was saved does not keep it', async () => {
    const st = serve();
    const undo = await save(<Notes id={41} initial="" />);
    note();
    await wait(800);
    fireEvent.click(undo, { detail: 0 });
    await waitFor(() => expect(st.undone).toBe(1));
  });

  it('a score edit not saved keeps it', async () => {
    const st = serve();
    const undo = await save(<DetailSheet id={41} onClose={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit scores', hidden: true }));
    fireEvent.change(screen.getAllByRole('slider', { hidden: true })[0], { target: { value: '9' } });
    fireEvent.click(undo, { detail: 0 });
    expect(await refused()).toBeTruthy();
    expect(st.undone).toBe(0);
  });

  it.each([['the job', '/?job=41', undefined, -1], ['its chat', '/?job=41&chat=41', '?job=41', -2]])('with %s open, goes back past it', async (_n, url, beneath, by) => {
    const go = vi.spyOn(window.history, 'go').mockImplementation(() => undefined);
    serve();
    const undo = await save();
    window.history.replaceState({ jh: { from: 'Inbox', back: true }, ...(beneath && { beneath }) }, '', url);
    fireEvent.click(undo, { detail: 0 });
    await waitFor(() => expect(go).toHaveBeenCalledWith(by));
    go.mockRestore();
  });
});
