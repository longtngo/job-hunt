import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { McpServerView, ReportsRootView } from '@jh/shared';
import { toast } from '@/lib/messages';
import { server } from '../../test/setup';
import { renderWithClient, testQueryClient } from '../../test/fixtures';
import { AiToolsPage } from './AiToolsPage';
import { LeaveDialog, leave } from '@/features/profile/leave';
import { defaultTicked, FolderPicker, folderLabel } from './FolderPicker';
import { spoken } from '../../test/toasts';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const FOLDERS = [{ name: 'atlas', files: 20 }, { name: 'pickup-v2', files: 10 }, { name: 'velrayo', files: 5 }];
const test = (o = {}) => ({ at: Date.now() - 120_000, ok: true, ms: 400, tools: ['search', 'read', 'list'], tail: '', ...o });
const rootOf = (o: Partial<ReportsRootView> = {}): ReportsRootView => ({ name: 'reports', root: '/home/u/reports', include: ['atlas', 'pickup-v2'], folders: FOLDERS, ...o });
const reports = (o: Partial<McpServerView> = {}, r: Partial<ReportsRootView> = {}): McpServerView => ({ id: 1, name: 'Reports', kind: 'reports', enabled: true, features: ['essay'], roots: [rootOf(r)], argv: ['/bin/reports-mcp', '--dir=/home/u/reports', '--include=reports/atlas,reports/pickup-v2', '--max-calls=8'], test: test(), ...o });
const custom = (o: Partial<McpServerView> = {}): McpServerView => ({ id: 2, name: 'Notes search', kind: 'custom', enabled: true, features: [], argv: ['npx', '-y', 'notes-mcp'], test: test({ tools: ['find_note', 'get_note'] }), ...o });
const list = (servers: McpServerView[], customAllowed = true) => HttpResponse.json({ servers, customAllowed, reportsRoot: '/home/u/reports' });
let probes = 0;
const PROFILE = { preferences: {}, resumeFile: null, resumeImportedAt: null, version: 1, staleCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false }, apply: {}, applyStop: 'unsure', applyReviewAt: 'page', applyKeepOpenMin: 10, toolCalls: 8 };
beforeEach(() => { probes = 0; server.use(http.get('*/api/profile', () => HttpResponse.json(PROFILE))); });
const serve = (servers: McpServerView[], customAllowed = true, probeBody: object = { ok: true, ms: 300, tools: ['search'], folders: FOLDERS, tail: '' }) => server.use(
  http.get('*/api/ai-tools', () => list(servers, customAllowed)),
  http.post('*/api/ai-tools/probe', async ({ request }) => { probes++; const { root } = await request.json() as { root: string }; return HttpResponse.json({ name: root.replace(/\/+$/, '').split('/').pop(), ...probeBody }); }),
);

const show = async () => {
  const r = renderWithClient(<AiToolsPage />);
  await screen.findByRole('heading', { name: 'What the chat may use' });
  screen.queryAllByRole('button', { name: 'Change folders' }).forEach((b) => fireEvent.click(b)); // the roots sit behind it
  return r;
};
const addTool = async (kind?: 'reports' | 'custom') => {
  fireEvent.click(await screen.findByRole('button', { name: 'Add a tool' }));
  if (kind) fireEvent.click(screen.getByRole('button', { name: kind === 'reports' ? /^Your reports/ : /^Another tool/ }));
};
const sw = (name: string) => screen.getByRole('switch', { name });
const on = (e: HTMLElement) => e.getAttribute('aria-checked') === 'true';

describe('defaultTicked / folderLabel', () => {
  it.each([['uniexpress-x', 'work'], ['uniuni_app', 'work'], ['unimap_front', 'work'], ['pickup-v2', 'work'], ['bundle', 'work'], ['dcr-5200', 'work'], ['dispatch-security', 'work'], ['prm', 'work'], ['warehouse', 'work'], ['netsuite-sync-defects', 'work'], ['delivery-api', 'work'],
    ['velrayo', 'not sure'], ['data-download', 'not sure'], ['routing-TSP-algo', 'not sure'], ['cost-optimization', 'not sure'], ['atlas', null], ['my-bundle', null], ['warehouse2', null]])('%s is %s', (n, l) => {
    expect(folderLabel(n)).toBe(l);
    expect(defaultTicked(n)).toBe(l === null);
  });
});

describe('AiToolsPage', () => {
  const two = () => reports({ roots: [rootOf({ include: ['atlas'] }), rootOf({ name: 'cents', root: '/home/u/cents', include: [], folders: [{ name: 'essays', files: 4 }] })] });
  it('two roots: description, a section each with path and trash, the empty one open with its own note', async () => {
    serve([two()]);
    await show();
    expect(await screen.findByText('Your engineering reports in 2 folders, read-only.')).toBeTruthy();
    expect(screen.getByText('/home/u/cents')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove root cents' }).getAttribute('title')).toBe('Remove root');
    expect(screen.getByText('No folder ticked in cents: features that use Reports will find nothing there.')).toBeTruthy();
  });
  it('a root trash needs a second press, then PATCHes the other root unchanged', async () => {
    let body: unknown; serve([two()]);
    server.use(http.patch('*/api/ai-tools/servers/1', async ({ request }) => { body = await request.json(); return HttpResponse.json(two()); }));
    await show();
    const b = await screen.findByRole('button', { name: 'Remove root cents' });
    fireEvent.click(b); expect(b.textContent).toBe('Confirm?'); expect(body).toBeUndefined();
    fireEvent.click(b);
    await waitFor(() => expect(body).toEqual({ roots: [{ root: '/home/u/reports', include: ['atlas'] }], base: [{ root: '/home/u/reports', include: ['atlas'] }, { root: '/home/u/cents', include: [] }] }));
  });
  it('ticking in one root leaves the other as it was; removing the first keeps the second include', async () => {
    let body: unknown; serve([two()]);
    server.use(http.patch('*/api/ai-tools/servers/1', async ({ request }) => { body = await request.json(); return HttpResponse.json(two()); }),
      http.post('*/api/ai-tools/probe', () => HttpResponse.json({ ok: true, ms: 1, tools: [], folders: [{ name: 'essays', files: 4 }], tail: '' })));
    await show();
    fireEvent.click(await screen.findByRole('checkbox', { name: /essays/ }));
    await waitFor(() => expect(body).toEqual({ roots: [{ root: '/home/u/reports', include: ['atlas'] }, { root: '/home/u/cents', include: ['essays'] }], base: [{ root: '/home/u/reports', include: ['atlas'] }, { root: '/home/u/cents', include: [] }] }));
    body = undefined;
    const b = screen.getByRole('button', { name: 'Remove root reports' });
    fireEvent.click(b); fireEvent.click(b);
    await waitFor(() => expect(body).toEqual({ roots: [{ root: '/home/u/cents', include: [] }], base: [{ root: '/home/u/reports', include: ['atlas'] }, { root: '/home/u/cents', include: [] }] }));
  });
  it('while one edit is in flight every picker and trash in the entry is disabled, then re-enabled', async () => {
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    const off = (b: HTMLElement) => (b as HTMLInputElement).disabled || b.getAttribute('aria-disabled') === 'true'; // ProfilePage-style inputs disable natively, Button and these checkboxes via aria-disabled
    let patches = 0; serve([two()]);
    server.use(http.patch('*/api/ai-tools/servers/1', async () => { patches++; await gate; return HttpResponse.json(two()); }),
      http.post('*/api/ai-tools/probe', () => HttpResponse.json({ ok: true, ms: 1, tools: [], folders: [{ name: 'essays', files: 4 }, { name: 'atlas', files: 2 }], tail: '' })));
    await show();
    fireEvent.click(await screen.findByRole('checkbox', { name: /essays/ })); // in cents
    fireEvent.click(screen.getAllByText(/^Folders it may read/)[0]); // open the reports picker too
    await waitFor(() => expect(screen.getAllByRole('checkbox', { name: /atlas|essays/ }).length).toBe(4));
    const boxes = screen.getAllByRole('checkbox', { name: /atlas|essays/ });
    const trash = [screen.getByRole('button', { name: 'Remove root reports' }), screen.getByRole('button', { name: 'Remove root cents' })] as HTMLButtonElement[];
    await waitFor(() => expect(patches).toBe(1));
    await waitFor(() => { for (const b of [...boxes, ...trash]) expect(off(b)).toBe(true); });
    fireEvent.click(trash[0]); fireEvent.click(trash[0]); fireEvent.click(boxes[0]);
    expect(patches).toBe(1);
    release();
    await waitFor(() => { for (const b of [...boxes, ...trash]) expect(off(b)).toBe(false); });
  });
  it('while a tick is in flight the server switch sends nothing and the server Remove is disabled', async () => {
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    const off = (b: HTMLElement) => (b as HTMLButtonElement).disabled || b.getAttribute('aria-disabled') === 'true';
    let patches = 0; serve([two()]);
    server.use(http.patch('*/api/ai-tools/servers/1', async () => { patches++; await gate; return HttpResponse.json(two()); }),
      http.delete('*/api/ai-tools/servers/1', () => { patches += 100; return new HttpResponse(null, { status: 204 }); }),
      http.post('*/api/ai-tools/probe', () => HttpResponse.json({ ok: true, ms: 1, tools: [], folders: [{ name: 'essays', files: 4 }], tail: '' })));
    await show();
    fireEvent.click(await screen.findByRole('checkbox', { name: /essays/ }));
    await waitFor(() => expect(patches).toBe(1));
    const rm = screen.getByRole('button', { name: 'Remove' });
    await waitFor(() => expect(off(rm)).toBe(true));
    fireEvent.click(rm); fireEvent.click(rm);
    fireEvent.click(screen.getByRole('switch', { name: 'Use Reports' }));
    await new Promise((r) => setTimeout(r, 50));
    expect(patches).toBe(1);
    release();
    await waitFor(() => expect(off(rm)).toBe(false));
  });
  it('while the server Remove is in flight the root trashes are disabled too', async () => {
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    serve([two()]);
    server.use(http.delete('*/api/ai-tools/servers/1', async () => { await gate; return new HttpResponse(null, { status: 204 }); }));
    await show();
    const rm = await screen.findByRole('button', { name: 'Remove' });
    fireEvent.click(rm); fireEvent.click(rm);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove root cents' }).getAttribute('aria-disabled')).toBe('true'));
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove root cents' }).getAttribute('aria-disabled')).toBeNull());
  });
  it('the redaction note shows once under all roots, not once per picker', async () => {
    serve([two()]);
    await show();
    await screen.findByText('/home/u/cents');
    fireEvent.click(screen.getAllByText(/^Folders it may read/)[0]);
    expect(screen.getAllByText(/Before the AI sees any text/).length).toBe(1);
  });
  it('F4: the entry reads roots, then "+ Add report folder", then Command, under the redaction note of the tool', async () => {
    serve([two()]);
    await show();
    const trash = await screen.findByRole('button', { name: 'Remove root cents' });
    const order = [screen.getByText(/Before the AI sees any text/), trash, screen.getByRole('button', { name: '+ Add report folder' }), screen.getByText('Command')];
    order.slice(1).forEach((el, i) => expect(order[i].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING, `step ${i}`).toBeTruthy());
  });
  it("the last root's confirm sends DELETE, never roots: []", async () => {
    let deleted = false, patched = false, sent: unknown; serve([reports()]);
    server.use(http.delete('*/api/ai-tools/servers/1', async ({ request }) => { deleted = true; sent = await request.json(); return new HttpResponse(null, { status: 204 }); }), http.patch('*/api/ai-tools/servers/1', () => { patched = true; return HttpResponse.json(reports()); }));
    await show();
    const b = await screen.findByRole('button', { name: 'Remove root reports' });
    expect(b.getAttribute('title')).toBe('Remove root (last folder: removes the Reports server)');
    fireEvent.click(b); fireEvent.click(b);
    await waitFor(() => expect(deleted).toBe(true)); expect(patched).toBe(false);
    expect(sent).toEqual({ base: [{ root: '/home/u/reports', include: ['atlas', 'pickup-v2'] }] }); // D1: the list this screen rendered, no name or folders
  });
  it('populated: switch, chip, tool chips, folders summary, Test, Remove, and the tested line', async () => {
    serve([reports()]);
    await show();
    
    expect(screen.getByRole('switch', { name: 'Use Reports' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Connected · 3 tools')).toBeTruthy();
    for (const t of ['search', 'read', 'list']) expect(screen.getByText(t)).toBeTruthy();
    expect(screen.getByText('Folders it may read · 2 of 3 folders, 30 files')).toBeTruthy();
    expect(screen.getByText('Started and answered in 0.4 s. Tested 2 minutes ago.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Test' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('the folders part lists folders with labels and counts, and ticking one patches include', async () => {
    serve([reports()]);
    let body: unknown;
    server.use(http.patch('*/api/ai-tools/servers/1', async ({ request }) => { body = await request.json(); return HttpResponse.json(reports()); }));
    await show();
    fireEvent.click(await screen.findByText('Folders it may read · 2 of 3 folders, 30 files'));
    expect(await screen.findByText('· not sure')).toBeTruthy();
    expect(screen.getByText('· work')).toBeTruthy();
    expect(screen.getByText('Before the AI sees any text, emails, phone numbers, ticket ids (like DCR-1234), IP addresses, tokens and passwords are replaced with [hidden].')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: /velrayo/ }));
    await waitFor(() => expect(body).toEqual({ roots: [{ root: '/home/u/reports', include: ['atlas', 'pickup-v2', 'velrayo'] }], base: [{ root: '/home/u/reports', include: ['atlas', 'pickup-v2'] }] }));
    fireEvent.change(screen.getByLabelText('Find a folder'), { target: { value: 'zzz' } });
    expect(screen.getByText('No folder matches.')).toBeTruthy();
  });

  it('opening the page starts nothing; expanding the folders asks once', async () => {
    serve([reports()]);
    await show();
    const summary = await screen.findByText('Folders it may read · 2 of 3 folders, 30 files');
    await new Promise((r) => setTimeout(r, 100)); // a probe fired on mount would have reached the handler by now
    expect(probes).toBe(0);
    fireEvent.click(summary);
    await screen.findByRole('checkbox', { name: /atlas/ });
    expect(probes).toBe(1);
  });

  it('a row with no stored list shows the folder count only, and no folder ticked says none ticked', async () => {
    serve([reports({}, { folders: undefined }), reports({ id: 3, name: 'R2' }, { include: [] })]);
    renderWithClient(<AiToolsPage />); // at once: a probe of the shared root, once answered, lists the folders for both
    expect(await screen.findByText('Folders it may read · 2 folders ticked')).toBeTruthy();
    expect(screen.getByText('Folders it may read · none ticked')).toBeTruthy();
  });

  it('a failed probe shows the start failure with its tail, or a plain line without one', async () => {
    serve([reports()], true, { ok: false, ms: 10, tools: [], tail: 'boom', argv: [] });
    await show();
    fireEvent.click(await screen.findByText('Folders it may read · 2 of 3 folders, 30 files'));
    expect(await screen.findByText('boom')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('The tool did not start.');
  });

  it('a failed probe without a tail says Couldn\'t list the folders.', async () => {
    serve([reports()], true, { ok: false, ms: 10, tools: [], tail: '' });
    await show();
    fireEvent.click(await screen.findByText('Folders it may read · 2 of 3 folders, 30 files'));
    expect(await screen.findByText("Couldn't list the folders.")).toBeTruthy();
  });

  it('the add form shows a failed probe too', async () => {
    serve([], true, { ok: false, ms: 10, tools: [], tail: 'no such root', argv: [] });
    await show();
    await addTool('reports');
    expect(await screen.findByText('no such root')).toBeTruthy();
    expect(screen.queryByText('Loading folders…')).toBeNull();
  });

  it('custom servers off: switch, its grid cells, Test and Edit are disabled with the flag note; Remove works', async () => {
    serve([custom({ features: ['essay'] })], false);
    await show();
    expect(await screen.findByText('Turned off on this server. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow it.', { selector: 'p' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Use Notes search' }).getAttribute('aria-disabled')).toBe('true');
    const cell = sw('Essay drafts may use Notes search');
    expect(cell.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(cell);
    expect(on(cell)).toBe(true); // its tick is kept
    for (const n of ['Test', 'Edit']) expect(screen.getByRole('button', { name: n }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('button', { name: 'Remove' }).getAttribute('aria-disabled')).toBeNull();
  });

  it('a locked custom row reads Off, not Connected; unlocked, the same row reads Connected', async () => {
    serve([custom()], false);
    const { unmount } = await show();
    expect(await screen.findByText('Turned off on this server. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow it.', { selector: 'p' })).toBeTruthy();
    const chip = screen.getByRole('status');
    expect(chip.textContent).toBe('Off');
    expect(chip.className).toContain('bg-muted');
    expect(screen.queryByText(/Connected/)).toBeNull();
    unmount();
    serve([custom()], true);
    await show();
    expect(await screen.findByText('Connected · 2 tools')).toBeTruthy();
  });

  it('the folders header and the list format a file count the same way', async () => {
    const big = [{ name: 'atlas', files: 41938 }];
    serve([reports({}, { include: ['atlas'], folders: big })], true, { ok: true, ms: 300, tools: ['search'], folders: big, tail: '' });
    await show();
    fireEvent.click(await screen.findByText(/^Folders it may read/));
    expect(screen.getAllByText(/41,938 files/).length).toBe(3); // trigger, list row, count line
    expect(screen.queryByText(/41938/)).toBeNull();
  });

  it('a long folder name wraps and carries its full name as a title; its label and count stay', async () => {
    const long = 'uniuni_api_business_application';
    serve([reports({}, { include: [], folders: [{ name: long, files: 3 }] })], true, { ok: true, ms: 300, tools: ['search'], folders: [{ name: long, files: 3 }], tail: '' });
    await show();
    const name = await screen.findByText(long);
    expect(name.getAttribute('title')).toBe(long);
    expect(name.className).toContain('min-w-0');
    expect(name.className).toMatch(/break-all|overflow-wrap/);
    expect(screen.getByText('· work').className).toContain('flex-none');
    expect(screen.getByText('3 files').className).toContain('flex-none');
  });

  it('Edit quotes a token with a space so the text parses back; Cancel resets it', async () => {
    serve([custom({ argv: ['node', 'my script.js'] })]);
    await show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const input = screen.getByLabelText('Command that starts it') as HTMLInputElement;
    expect(input.value).toBe(`node 'my script.js'`);
    expect(within(screen.getByTestId('parsed')).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['node', 'my script.js']);
    fireEvent.change(input, { target: { value: 'changed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('Command that starts it') as HTMLInputElement).value).toBe(`node 'my script.js'`);
  });

  it('a server with no test yet reads Not tested', async () => {
    serve([reports({ test: null })]);
    await show();
    expect(await screen.findByText('Not tested')).toBeTruthy();
  });

  it('the count line says can search', async () => {
    serve([reports()]);
    await show();
    fireEvent.click(await screen.findByText('Folders it may read · 2 of 3 folders, 30 files'));
    expect(await screen.findByText(/files the AI can search\./)).toBeTruthy();
  });

  it('custom row: command, tool chips, the trust note, Edit; custom column starts unticked', async () => {
    serve([reports(), custom()]);
    await show();
    expect(await screen.findByText('npx -y notes-mcp')).toBeTruthy();
    expect(screen.getByText('find_note')).toBeTruthy();
    expect(screen.getByText('The app does not check what a custom server reads or sends. Leave it on only if you trust it.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy();
    expect(on(sw('Essay drafts may use Notes search'))).toBe(false);
  });

  it('empty text', async () => {
    serve([]);
    await show();
    expect((await screen.findByText(/^No tools yet\./)).textContent).toBe('No tools yet. Add your reports, and the chat can use your own work in its answers. Essay drafts can use it too.');
    expect(screen.getByRole('button', { name: 'Add a tool' }).getAttribute('data-variant')).toBe('default');
  });

  const applyOff = () => server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled: false })));
  it('Apply for me off: the Essay drafts row and the empty-state pointer are hidden, the Side chat row stays', async () => {
    applyOff();
    serve([]);
    renderWithClient(<AiToolsPage />, false);
    await waitFor(() => expect(screen.getByText(/^No tools yet\./).textContent).not.toContain('Essay drafts'));
    expect(screen.queryByText('Essay drafts')).toBeNull();
    expect(screen.getByText('Add a tool above to switch it on here.')).toBeTruthy();
  });
  it('Apply for me on: the Essay drafts row and the empty-state pointer show', async () => {
    serve([]);
    renderWithClient(<AiToolsPage />, false);
    expect(await screen.findByText(/Essay drafts can use it too\./)).toBeTruthy();
  });

  it('loading skeleton, then error text', async () => {
    server.use(http.get('*/api/ai-tools', () => new HttpResponse(null, { status: 500 })));
    const { container } = renderWithClient(<AiToolsPage />);
    expect(container.querySelector('[data-slot="skeleton"]')).toBeTruthy();
    expect(await screen.findByText("Couldn't load your AI tools.")).toBeTruthy();
  });

  it('add: choose Reports, form with the checklist and the redaction note, Test and add posts the ticked folders', async () => {
    serve([]);
    let body: unknown;
    server.use(http.post('*/api/ai-tools/servers', async ({ request }) => { body = await request.json(); return HttpResponse.json(reports(), { status: 201 }); }));
    await show();
    await addTool('reports');
    expect((screen.getByLabelText('Folder with your reports') as HTMLInputElement).value).toBe('/home/u/reports');
    await screen.findByRole('checkbox', { name: /atlas/ });
    expect(screen.getByText(/Before the AI sees any text/)).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: /pickup-v2/ }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole('checkbox', { name: /atlas/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Test and add' }));
    await waitFor(() => expect(body).toEqual({ kind: 'reports', name: 'Reports', root: '/home/u/reports', include: ['atlas'] }));
  });

  describe('R2: refused roots, boxes, names', () => {
    const refusedRoot = rootOf({ name: 'cents', root: '/home/u/cents', include: ['essays'], folders: [{ name: 'essays', files: 4 }], refused: '/home/u/cents: That folder does not exist.' });
    const withRefused = () => reports({ roots: [rootOf({ include: ['atlas'] }), refusedRoot], test: test({ ok: false, ms: 0, tools: [], tail: '/home/u/cents: That folder does not exist.', refused: true }) });
    it('R2-2: a refused root shows its refusal line and the trash, no folder picker, no probe; the healthy root keeps its picker', async () => {
      serve([withRefused()]);
      await show();
      const box = (await screen.findByRole('group', { name: 'cents' }));
      expect(within(box).getByText('/home/u/cents: That folder does not exist.')).toBeTruthy();
      expect(within(box).queryByRole('checkbox')).toBeNull();
      expect(within(box).queryByText(/Folders it may read/)).toBeNull();
      expect(within(box).getByRole('button', { name: 'Remove root cents' })).toBeTruthy();
      expect(probes).toBe(0); // opening the page starts nothing, and the refused root is never probed
      expect(within(screen.getByRole('group', { name: 'reports' })).getByText(/Folders it may read/)).toBeTruthy();
    });
    it('R3-4: each refused root reason shows once, in its own box; the top alert counts them without repeating', async () => {
      const second = rootOf({ name: 'notes', root: '/home/u/notes', include: [], folders: [], refused: '/home/u/notes: That folder has moved. Remove it and add it again.' });
      serve([reports({ roots: [rootOf({ include: ['atlas'] }), refusedRoot, second], test: test({ ok: false, ms: 0, tools: [], tail: '/home/u/cents: That folder does not exist.', refused: true }) })]);
      await show();
      await screen.findByRole('group', { name: 'cents' });
      expect(screen.getAllByText('/home/u/cents: That folder does not exist.')).toHaveLength(1);
      expect(within(screen.getByRole('group', { name: 'cents' })).getByText('/home/u/cents: That folder does not exist.')).toBeTruthy();
      expect(within(screen.getByRole('group', { name: 'notes' })).getByText(/That folder has moved/)).toBeTruthy();
      // With the folders closed one note says it, with the names: no second one.
      expect(screen.queryByText(/can't be used/)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Change folders' }));
      expect(screen.getByText('2 folders cannot be read: cents, notes.', { exact: false })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'See why' })).toBeTruthy();
      expect(screen.queryByText(/can't be used/)).toBeNull();
    });
    it('R2-6: each root sits in its own box (1px border, radius 10, padding 12)', async () => {
      serve([two()]);
      await show();
      for (const n of ['reports', 'cents']) {
        const c = (await screen.findByRole('group', { name: n })).className;
        expect(c).toContain('border');
        expect(c).toContain('rounded-[10px]');
        expect(c).toContain('p-3');
      }
    });
    it('R2-7: a root name stays on one line with an ellipsis and its full name as a title', async () => {
      serve([reports({ roots: [rootOf({ name: 'cents-reports-with-a-long-name', root: '/home/u/cents-reports-with-a-long-name' })] })]);
      await show();
      const b = await screen.findByText('cents-reports-with-a-long-name', { selector: 'b' });
      expect(b.getAttribute('title')).toBe('cents-reports-with-a-long-name');
      expect(b.className).toContain('truncate');
    });
    it('a root name and its path sit on one line: the name is inline, the path wraps beside it', async () => {
      serve([reports()]);
      await show();
      const b = await screen.findByText('reports', { selector: 'b' });
      const code = screen.getByText('/home/u/reports', { selector: 'code' });
      expect(b.parentElement).toBe(code.parentElement);
      expect(b.className).not.toMatch(/(^|\s)block(\s|$)/);
      expect(code.className).toContain('break-all');
    });
    it('R2-10 W13: Save on a command edit waits while another edit is in flight', async () => {
      serve([custom()]);
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      server.use(http.patch('*/api/ai-tools/servers/2', async () => { await gate; return HttpResponse.json(custom({ enabled: false })); }));
      await show();
      fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
      expect(screen.getByRole('button', { name: 'Save' }).getAttribute('aria-disabled')).toBeNull();
      fireEvent.click(screen.getByRole('switch', { name: 'Use Notes search' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save' }).getAttribute('aria-disabled')).toBe('true'));
      release();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save' }).getAttribute('aria-disabled')).toBeNull());
    });
  });
  describe('+ Add report folder', () => {
    let errorToast: ReturnType<typeof vi.spyOn>;
    beforeEach(() => { errorToast = vi.spyOn(toast, 'error'); });
    afterEach(() => errorToast.mockRestore());
    const open = async (path: string) => {
      fireEvent.click(await screen.findByRole('button', { name: '+ Add report folder' }));
      fireEvent.change(screen.getByLabelText('Report folder'), { target: { value: path } });
      fireEvent.click(screen.getByRole('button', { name: 'Find folders' }));
    };
    const CENTS = [{ name: 'atlas', files: 3 }, { name: 'pickup-v2', files: 2 }, { name: 'velrayo', files: 1 }, { name: 'notes', files: 4 }];
    it('probes the typed folder, picks default ticks, Add folder PATCHes the full list with the new root last', async () => {
      let probe: unknown; let body: unknown; serve([reports()]);
      server.use(http.post('*/api/ai-tools/probe', async ({ request }) => { const b = await request.json() as { root: string }; if (b.root === '/home/u/cents') { probe = b; return HttpResponse.json({ ok: true, ms: 1, tools: [], name: 'cents', folders: CENTS, tail: '' }); } return HttpResponse.json({ ok: true, ms: 1, tools: [], name: 'reports', folders: FOLDERS, tail: '' }); }),
        http.patch('*/api/ai-tools/servers/1', async ({ request }) => { body = await request.json(); return HttpResponse.json(reports()); }));
      await show();
      fireEvent.click(await screen.findByRole('button', { name: '+ Add report folder' }));
      expect(screen.getByText("Type the folder's full path, then Find folders. Its folders are listed here.")).toBeTruthy();
      fireEvent.change(screen.getByLabelText('Report folder'), { target: { value: '/home/u/cents' } });
      fireEvent.click(screen.getByRole('button', { name: 'Find folders' }));
      expect(screen.getByText('Loading folders…')).toBeTruthy();
      await screen.findByText('It will be listed as cents/… in what the AI sees.');
      expect(probe).toEqual({ kind: 'reports', root: '/home/u/cents' });
      expect((screen.getByRole('checkbox', { name: /pickup-v2/ }) as HTMLInputElement).checked).toBe(false);
      fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
      await waitFor(() => expect(body).toEqual({ roots: [{ root: '/home/u/reports', include: ['atlas', 'pickup-v2'] }, { root: '/home/u/cents', include: ['atlas', 'notes'] }], base: [{ root: '/home/u/reports', include: ['atlas', 'pickup-v2'] }] }));
      await waitFor(() => expect(screen.queryByLabelText('Report folder')).toBeNull()); // closed on success
    });
    it('R2-3: Find folders pressed again with the same text asks again', async () => {
      serve([reports()]);
      let n = 0;
      server.use(http.post('*/api/ai-tools/probe', () => (++n === 1 ? HttpResponse.json({ message: '/home/u/cents: That folder does not exist.' }, { status: 400 }) : HttpResponse.json({ ok: true, ms: 1, tools: [], name: 'cents', folders: CENTS, tail: '' }))));
      await show();
      await open('/home/u/cents');
      expect((await screen.findByRole('alert')).textContent).toContain('does not exist');
      fireEvent.click(screen.getByRole('button', { name: 'Find folders' })); // the folder was created meanwhile; same text
      await screen.findByText('It will be listed as cents/… in what the AI sees.');
      expect(n).toBe(2);
    });
    it('Find folders is disabled while its probe is in flight, so a second click sends nothing; it works again once settled', async () => {
      serve([reports()]);
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      server.use(http.post('*/api/ai-tools/probe', async () => { probes++; await gate; return HttpResponse.json({ ok: true, ms: 1, tools: [], name: 'cents', folders: CENTS, tail: '' }); }));
      await show();
      await open('/home/u/cents');
      const btn = screen.getByRole('button', { name: 'Find folders' });
      const off = () => btn.getAttribute('aria-disabled') === 'true';
      await waitFor(() => expect(off()).toBe(true));
      fireEvent.click(btn);
      await new Promise((r) => setTimeout(r, 50));
      expect(probes).toBe(1);
      release();
      await waitFor(() => expect(off()).toBe(false));
    });
    it('a probe 400 shows its message in an alert; Add folder is not offered', async () => {
      serve([reports()]);
      server.use(http.post('*/api/ai-tools/probe', () => HttpResponse.json({ message: 'That folder does not exist.' }, { status: 400 })));
      await show();
      await open('/home/u/nope');
      expect((await screen.findByRole('alert')).textContent).toBe('That folder does not exist.');
      expect(screen.queryByRole('button', { name: 'Add folder' })).toBeNull();
    });
    it('R3-2: Enter in the path field runs Find folders', async () => {
      let probes = 0; serve([reports()]);
      server.use(http.post('*/api/ai-tools/probe', () => { probes++; return HttpResponse.json({ ok: true, ms: 1, tools: [], name: 'cents', folders: CENTS, tail: '' }); }));
      await show();
      fireEvent.click(await screen.findByRole('button', { name: '+ Add report folder' }));
      const input = screen.getByLabelText('Report folder');
      fireEvent.change(input, { target: { value: '/home/u/cents' } });
      fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
      await screen.findByText(/It will be listed as/);
      expect(probes).toBe(1);
    });
    it('R3-3: the path field is aria-invalid, described by the error, after a refused probe; not before', async () => {
      serve([reports()]);
      server.use(http.post('*/api/ai-tools/probe', () => HttpResponse.json({ message: 'That folder does not exist.' }, { status: 400 })));
      await show();
      fireEvent.click(await screen.findByRole('button', { name: '+ Add report folder' }));
      expect(screen.getByLabelText('Report folder').getAttribute('aria-invalid')).not.toBe('true');
      fireEvent.change(screen.getByLabelText('Report folder'), { target: { value: '/home/u/nope' } });
      fireEvent.click(screen.getByRole('button', { name: 'Find folders' }));
      const alert = await screen.findByRole('alert');
      const input = screen.getByLabelText('Report folder');
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(alert.id).toBeTruthy();
      expect(input.getAttribute('aria-describedby')).toBe(alert.id);
    });
    describe('F6: the path field names its error text', () => {
      const field = () => screen.getByLabelText('Report folder');
      const described = (name: string, description: string | RegExp) => screen.getByRole('textbox', { name, description }); // the library computes the accessible description
      const find = (path: string) => { fireEvent.change(field(), { target: { value: path } }); fireEvent.click(screen.getByRole('button', { name: 'Find folders' })); };
      it('a server that did not start: described by the alert, with its tail', async () => {
        serve([reports()], true, { ok: false, ms: 1, tools: [], tail: 'boom: spawn failed' });
        await show();
        await open('/home/u/x');
        const alert = await screen.findByRole('alert');
        expect(field().getAttribute('aria-invalid')).toBe('true');
        expect(alert.textContent).toContain('boom: spawn failed');
        expect(described('Report folder', /boom: spawn failed$/)).toBeTruthy();
      });
      it('F7: a server that did not start: the description tells you to check the path and Find folders again, not the command or Test', async () => {
        serve([reports()], true, { ok: false, ms: 1, tools: [], tail: 'boom: spawn failed' });
        await show();
        await open('/home/u/x');
        await screen.findByText('boom: spawn failed');
        expect(described('Report folder', /^The tool did not start\. Check the folder path, then Find folders again\.\s*boom: spawn failed$/)).toBeTruthy();
      });
      it('a probe with neither folders nor tail: described by the plain line', async () => {
        serve([reports()], true, { ok: true, ms: 1, tools: [], tail: '' });
        await show();
        await open('/home/u/x');
        await screen.findByText("Couldn't list the folders.");
        expect(described('Report folder', "Couldn't list the folders.")).toBeTruthy();
      });
      it.each([
        [500, 'boom', "Couldn't list the folders.", null, 2], // a bare 500: the plain line, a machine problem (retried once)
        [503, 'reports-mcp is not installed (it was not found on the PATH).', 'reports-mcp is not installed (it was not found on the PATH).', null, 1], // its own reason, not retried
        [400, '/home/u/x: That folder does not exist.', '/home/u/x: That folder does not exist.', 'true', 1], // the path was refused
      ])('PR2: a probe call that errors (%s) shows the reason it has, is invalid only when the path was refused, and is retried only when it may differ', async (status, message, shown, invalid, calls) => {
        serve([reports()]);
        let n = 0;
        server.use(http.post('*/api/ai-tools/probe', () => { n++; return HttpResponse.json({ message }, { status }); }));
        await show();
        await open('/home/u/x');
        await screen.findByText(shown, undefined, { timeout: 5000 });
        expect(field().getAttribute('aria-invalid')).toBe(invalid);
        expect(described('Report folder', shown)).toBeTruthy();
        await new Promise((r) => setTimeout(r, 1500)); // a retry, if one is coming, lands within the backoff
        expect(n).toBe(calls);
      });
      it('PR2: a dropped connection (read as 503 "isn\'t answering") is tried once more', async () => {
        serve([reports()]);
        let n = 0;
        server.use(http.post('*/api/ai-tools/probe', () => { n++; return HttpResponse.error(); }));
        await show();
        await open('/home/u/x');
        await screen.findByText(/isn't answering/, undefined, { timeout: 5000 });
        expect(n).toBe(2);
        expect(field().hasAttribute('aria-invalid')).toBe(false); // the machine, not the path
      });
      it('a duplicate folder: described by its alert', async () => {
        serve([reports()], true, { ok: true, ms: 1, tools: [], name: 'reports', folders: CENTS, tail: '' });
        await show();
        await open('/home/u/x/reports');
        await screen.findByText('Another report folder is already named reports.');
        expect(field().getAttribute('aria-invalid')).toBe('true');
        expect(described('Report folder', 'Another report folder is already named reports.')).toBeTruthy();
      });
      it('a folder list, then Find folders on the same path is refused (400): the cached list stays, the field names the refusal', async () => {
        serve([reports()], true, { ok: true, ms: 1, tools: [], name: 'cents', folders: CENTS, tail: '' });
        await show();
        await open('/home/u/cents');
        await screen.findByText(/It will be listed as/);
        expect(field().hasAttribute('aria-describedby')).toBe(false);
        server.use(http.post('*/api/ai-tools/probe', () => HttpResponse.json({ message: 'That folder is gone.' }, { status: 400 })));
        fireEvent.click(screen.getByRole('button', { name: 'Find folders' }));
        await screen.findByText('That folder is gone.');
        expect(field().getAttribute('aria-invalid')).toBe('true');
        expect(described('Report folder', 'That folder is gone.')).toBeTruthy();
      });
      it('Find folders again on a failed path: while it re-checks, the field is invalid exactly while it names the alert still on screen', async () => {
        serve([reports()], true, { ok: false, ms: 1, tools: [], tail: 'boom' });
        await show();
        await open('/home/u/x');
        await screen.findByText('boom');
        let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
        server.use(http.post('*/api/ai-tools/probe', async () => { await gate; return HttpResponse.json({ ok: false, ms: 1, tools: [], tail: 'boom' }); }));
        fireEvent.click(screen.getByRole('button', { name: 'Find folders' }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Find folders' }).getAttribute('aria-disabled') === 'true').toBe(true)); // re-checking
        expect(screen.getByRole('alert').textContent).toContain('boom'); // the alert is still on screen
        expect(field().getAttribute('aria-invalid')).toBe('true');
        expect(described('Report folder', /boom$/)).toBeTruthy();
        release();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Find folders' }).getAttribute('aria-disabled') === 'true').toBe(false));
        expect(field().getAttribute('aria-invalid')).toBe('true');
      });
      it('no stale link: while loading, and once a good probe replaces the failure, the field describes nothing', async () => {
        serve([reports()], true, { ok: false, ms: 1, tools: [], tail: 'boom' });
        await show();
        await open('/home/u/x');
        await screen.findByText('boom');
        let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
        server.use(http.post('*/api/ai-tools/probe', async () => { await gate; return HttpResponse.json({ ok: true, ms: 1, tools: [], name: 'cents', folders: CENTS, tail: '' }); }));
        find('/home/u/cents');
        await screen.findByText('Loading folders…');
        expect(field().hasAttribute('aria-describedby')).toBe(false); // no dangling id while loading
        expect(field().hasAttribute('aria-invalid')).toBe(false);
        release();
        await screen.findByText(/It will be listed as/);
        expect(field().hasAttribute('aria-describedby')).toBe(false);
      });
    });
    it('a probe that started nothing shows the start failure', async () => {
      serve([reports()]);
      server.use(http.post('*/api/ai-tools/probe', () => HttpResponse.json({ ok: false, ms: 1, tools: [], tail: 'boom: spawn failed' })));
      await show();
      await open('/home/u/x');
      expect((await screen.findByRole('alert')).textContent).toContain('boom: spawn failed');
    });
    describe('R1: editing the path while Add folder is in flight', () => {
      it('the add still settles: the form closes, the busy state holds while it is out', async () => {
        serve([reports()]);
        let release!: () => void; const gate = new Promise<void>((r) => { release = r; }); let patches = 0;
        server.use(http.patch('*/api/ai-tools/servers/1', async () => { patches++; await gate; return HttpResponse.json(reports()); }));
        await show();
        await open('/home/u/cents');
        await screen.findByText(/It will be listed as/);
        fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
        await waitFor(() => expect(patches).toBe(1));
        const trash = () => screen.getByRole('button', { name: /^Remove root / });
        await waitFor(() => expect(trash().getAttribute('aria-disabled')).toBe('true'));
        fireEvent.change(screen.getByLabelText('Report folder'), { target: { value: '/home/u/centsX' } });
        await new Promise((r) => setTimeout(r, 50)); // the reset, if it were sent, lands on the next tick
        expect(trash().getAttribute('aria-disabled')).toBe('true'); // still busy: the edit did not drop the pending add
        release();
        await waitFor(() => expect(screen.queryByLabelText('Report folder')).toBeNull()); // onSuccess ran: the form closed
      });
    });
    describe('F8: a failed Add folder is named by the path field', () => {
      const field = () => screen.getByLabelText('Report folder');
      const described = (description: string | RegExp) => screen.getByRole('textbox', { name: 'Report folder', description });
      const bad = (body: object) => server.use(http.patch('*/api/ai-tools/servers/1', () => HttpResponse.json(body, { status: 400 })));
      const ready = async () => { await show(); await open('/home/u/cents'); await screen.findByText(/It will be listed as/); };
      it('with a start tail: described by the alert, invalid, and clear again once the path is edited', async () => {
        serve([reports()]); bad({ message: 'The server did not start.', tail: 'spawn ENOENT' });
        await ready();
        expect(field().hasAttribute('aria-describedby')).toBe(false); // nothing failed yet
        fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
        await screen.findByText('spawn ENOENT');
        expect(field().getAttribute('aria-invalid')).toBe('true');
        expect(described(/^The tool did not start\. Check the folder path, then Find folders and Add folder again\.\s*spawn ENOENT$/)).toBeTruthy();
        fireEvent.change(field(), { target: { value: '/home/u/cents2' } });
        await waitFor(() => expect(screen.queryByText('spawn ENOENT')).toBeNull()); // the reset reaches the screen on the next tick
        expect(field().hasAttribute('aria-describedby')).toBe(false);
        expect(field().hasAttribute('aria-invalid')).toBe(false);
      });
      it('a server error, not a refusal of the folder: described, not invalid', async () => {
        serve([reports()]);
        server.use(http.patch('*/api/ai-tools/servers/1', () => HttpResponse.json({ message: 'This server changed elsewhere. Reload and try again.' }, { status: 409 })));
        await ready();
        fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
        await screen.findByText('This server changed elsewhere. Reload and try again.');
        expect(described('This server changed elsewhere. Reload and try again.').hasAttribute('aria-invalid')).toBe(false);
      });
      it('a pick gone stale against the listing (409): described, not invalid', async () => {
        serve([reports()]);
        const message = '/home/u/cents: Not a folder in your reports: "gone"';
        server.use(http.patch('*/api/ai-tools/servers/1', () => HttpResponse.json({ message }, { status: 409 })));
        await ready();
        fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
        await screen.findByText(message);
        expect(described(message).hasAttribute('aria-invalid')).toBe(false);
      });
      it('with only a message: described by it', async () => {
        serve([reports()]); bad({ message: 'Another report folder has that name.' });
        await ready();
        fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
        await screen.findByText('Another report folder has that name.');
        expect(described('Another report folder has that name.').getAttribute('aria-invalid')).toBe('true');
      });
      it('a probe refusal and an add error at once: two ids, both texts, each id on screen', async () => {
        serve([reports()]); bad({ message: 'Another report folder has that name.' });
        await ready();
        fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
        await screen.findByText('Another report folder has that name.');
        server.use(http.post('*/api/ai-tools/probe', () => HttpResponse.json({ message: 'That folder is gone.' }, { status: 400 })));
        fireEvent.click(screen.getByRole('button', { name: 'Find folders' })); // same path: no edit, so the add error stays
        await screen.findByText('That folder is gone.');
        expect(described(/^That folder is gone\. Another report folder has that name\.$/)).toBeTruthy();
      });
    });
    it('a probe with neither folders nor tail says Couldn\'t list the folders.', async () => {
      serve([reports()], true, { ok: true, ms: 1, tools: [], tail: '' });
      await show();
      await open('/home/u/x');
      expect(await screen.findByText("Couldn't list the folders.")).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Add folder' })).toBeNull();
    });
    it('a folder whose name is already a root refuses with an alert and a disabled Add folder, trailing slash and all', async () => {
      serve([reports()]);
      await show();
      await open('/home/u/x/reports/');
      expect((await screen.findByRole('alert')).textContent).toBe('Another report folder is already named reports.');
      expect(screen.getByRole('button', { name: 'Add folder' }).getAttribute('aria-disabled')).toBe('true');
      expect(screen.queryByText(/It will be listed as/)).toBeNull();
    });
    it('the hint and the duplicate check use the name the probe returns (the real folder), not the typed path', async () => {
      serve([reports()]);
      await show();
      server.use(http.post('*/api/ai-tools/probe', () => HttpResponse.json({ ok: true, ms: 1, tools: [], name: 'real notes', folders: CENTS, tail: '' })));
      await open('/home/u/link-to-notes');
      await screen.findByText('It will be listed as real notes/… in what the AI sees.');
      server.use(http.post('*/api/ai-tools/probe', () => HttpResponse.json({ ok: true, ms: 1, tools: [], name: 'reports', folders: CENTS, tail: '' })));
      fireEvent.change(screen.getByLabelText('Report folder'), { target: { value: '/home/u/symlink' } });
      fireEvent.click(screen.getByRole('button', { name: 'Find folders' }));
      expect((await screen.findByRole('alert')).textContent).toBe('Another report folder is already named reports.');
      expect(screen.getByRole('button', { name: 'Add folder' }).getAttribute('aria-disabled')).toBe('true');
    });
    it('a folder path with a space and $ is named by its last segment, sent as typed, and not read as a pattern', async () => {
      let body: unknown; serve([reports()]);
      server.use(http.patch('*/api/ai-tools/servers/1', async ({ request }) => { body = await request.json(); return HttpResponse.json(reports()); }));
      await show();
      await open('/home/u/my $notes/');
      await screen.findByText('It will be listed as my $notes/… in what the AI sees.');
      fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
      await waitFor(() => expect(body).toMatchObject({ roots: [{ root: '/home/u/reports' }, { root: '/home/u/my $notes/' }], base: [{ root: '/home/u/reports', include: ['atlas', 'pickup-v2'] }] }));
    });
    it('Find folders on a new path starts from that folder\'s default picks, not the earlier ones', async () => {
      serve([reports()]);
      await show();
      await open('/home/u/cents');
      fireEvent.click(await screen.findByRole('checkbox', { name: /velrayo/ }));
      fireEvent.change(screen.getByLabelText('Report folder'), { target: { value: '/home/u/other' } });
      fireEvent.click(screen.getByRole('button', { name: 'Find folders' }));
      await waitFor(() => expect(screen.getByText(/listed as other/)).toBeTruthy());
      expect((await screen.findByRole('checkbox', { name: /velrayo/ }) as HTMLInputElement).checked).toBe(false);
    });
    it('a refused add keeps the form, the typed path and the picks, shows the start output once, and the roots stay as they were', async () => {
      serve([reports()]);
      server.use(http.patch('*/api/ai-tools/servers/1', () => HttpResponse.json({ message: 'The server did not start.', tail: 'spawn ENOENT' }, { status: 400 })));
      await show();
      await open('/home/u/cents');
      await screen.findByText(/It will be listed as/);
      fireEvent.click(screen.getByRole('checkbox', { name: /velrayo/ })); // an extra pick
      fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
      await waitFor(() => expect(screen.getAllByRole('alert').map((a) => a.textContent).join()).toContain('spawn ENOENT'));
      expect(screen.getAllByText(/spawn ENOENT/).length).toBe(1);
      expect(errorToast).not.toHaveBeenCalled(); // inline, not a toast
      expect((screen.getByLabelText('Report folder') as HTMLInputElement).value).toBe('/home/u/cents');
      expect((screen.getByRole('checkbox', { name: /velrayo/ }) as HTMLInputElement).checked).toBe(true);
      expect(screen.getAllByRole('button', { name: /^Remove root / }).length).toBe(1); // the entry still has its one root
    });
    const off = (b: HTMLElement) => (b as HTMLInputElement).disabled || b.getAttribute('aria-disabled') === 'true';
    const held = () => { let release!: () => void; const gate = new Promise<void>((r) => { release = r; }); return { gate, release }; };
    it('while an add PATCH is held open, ticks, the switch and trashes wait', async () => {
      const { gate, release } = held(); let patches = 0; serve([reports({}, { include: [] })]);
      server.use(http.patch('*/api/ai-tools/servers/1', async () => { patches++; await gate; return HttpResponse.json(reports()); }));
      await show();
      await open('/home/u/cents');
      await screen.findByText(/It will be listed as/);
      fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
      await waitFor(() => expect(patches).toBe(1));
      expect(off(screen.getAllByRole('checkbox', { name: /velrayo/ })[0])).toBe(true);
      expect(off(screen.getByRole('button', { name: 'Remove root reports' }))).toBe(true);
      expect(off(screen.getByRole('switch', { name: 'Use Reports' }))).toBe(true);
      expect(off(screen.getByRole('button', { name: 'Add folder' }))).toBe(true);
      fireEvent.click(screen.getByRole('switch', { name: 'Use Reports' }));
      expect(patches).toBe(1);
      release();
      await waitFor(() => expect(screen.queryByLabelText('Report folder')).toBeNull());
    });
    it('while a tick PATCH is held open, Add folder waits and sends nothing', async () => {
      const { gate, release } = held(); let patches = 0; serve([reports({}, { include: [] })]);
      server.use(http.patch('*/api/ai-tools/servers/1', async () => { patches++; await gate; return HttpResponse.json(reports()); }));
      await show();
      await open('/home/u/cents');
      await screen.findByText(/It will be listed as/);
      fireEvent.click(screen.getAllByRole('checkbox', { name: /velrayo/ })[0]); // the entry's own root, above the form
      await waitFor(() => expect(patches).toBe(1));
      expect(off(screen.getByRole('button', { name: 'Add folder' }))).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
      expect(patches).toBe(1);
      release();
      await waitFor(() => expect(off(screen.getByRole('button', { name: 'Add folder' }))).toBe(false));
    });
    it.each([['the enable switch', () => screen.getByRole('switch', { name: 'Use Reports' })], ['a tick', () => screen.getAllByRole('checkbox', { name: /velrayo/ })[0]]])('a failed edit by %s still toasts and shows no inline failure', async (_n, control) => {
      serve([reports({}, { include: [] })]);
      server.use(http.patch('*/api/ai-tools/servers/1', () => HttpResponse.json({ message: 'nope', tail: 'spawn ENOENT' }, { status: 400 })));
      await show();
      await screen.findByRole('switch', { name: 'Use Reports' });
      fireEvent.click(control());
      await waitFor(() => expect(errorToast).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText(/spawn ENOENT/)).toBeNull();
    });
    it('a 409 from another tab\'s write toasts the server message and shows no inline failure', async () => {
      serve([reports({}, { include: [] })]);
      server.use(http.patch('*/api/ai-tools/servers/1', () => HttpResponse.json({ message: 'This server changed elsewhere. Reload and try again.' }, { status: 409 })));
      await show();
      await screen.findByRole('switch', { name: 'Use Reports' });
      fireEvent.click(screen.getAllByRole('checkbox', { name: /velrayo/ })[0]);
      await waitFor(() => expect(errorToast).toHaveBeenCalledWith('This server changed elsewhere. Reload and try again.'));
      expect(screen.queryByRole('alert')).toBeNull();
    });
    it('a 409 refreshes the list, so the screen shows what the other tab saved', async () => {
      let gets = 0;
      server.use(http.get('*/api/ai-tools', () => { gets++; return list([gets === 1 ? two() : reports({}, { include: ['atlas'] })]); }),
        http.patch('*/api/ai-tools/servers/1', () => HttpResponse.json({ message: 'This server changed elsewhere. Reload and try again.' }, { status: 409 })),
        http.post('*/api/ai-tools/probe', () => HttpResponse.json({ ok: true, ms: 1, tools: [], folders: FOLDERS, tail: '' })));
      await show();
      const trash = await screen.findByRole('button', { name: 'Remove root cents' });
      fireEvent.click(trash); fireEvent.click(trash);
      await waitFor(() => expect(errorToast).toHaveBeenCalledWith('This server changed elsewhere. Reload and try again.'));
      await waitFor(() => expect(gets).toBe(2)); // refetched after the error, not only after a success
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove root cents' })).toBeNull());
    });
    it("D1: a 409 on the last root's trash toasts, refetches, and shows the root another tab added", async () => {
      let gets = 0;
      server.use(http.get('*/api/ai-tools', () => { gets++; return list([gets === 1 ? reports() : two()]); }),
        http.delete('*/api/ai-tools/servers/1', () => HttpResponse.json({ message: 'This server changed elsewhere. Reload and try again.' }, { status: 409 })));
      await show();
      const trash = await screen.findByRole('button', { name: 'Remove root reports' });
      fireEvent.click(trash); fireEvent.click(trash);
      await waitFor(() => expect(errorToast).toHaveBeenCalledWith('This server changed elsewhere. Reload and try again.'));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Remove root cents' })).toBeTruthy());
      expect(gets).toBe(2);
    });
    it('Cancel on the add form leaves another edit that is still saving alone (its controls stay locked)', async () => {
      const { gate, release } = held(); let patches = 0; serve([reports({}, { include: [] })]);
      server.use(http.patch('*/api/ai-tools/servers/1', async () => { patches++; await gate; return HttpResponse.json(reports()); }));
      await show();
      await open('/home/u/cents');
      await screen.findByText(/It will be listed as/);
      fireEvent.click(screen.getAllByRole('checkbox', { name: /velrayo/ })[0]); // another edit: a tick, held open
      await waitFor(() => expect(patches).toBe(1));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByLabelText('Report folder')).toBeNull();
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); }); // let a reset's re-render land (notifications are batched)
      expect(off(screen.getByRole('switch', { name: 'Use Reports' }))).toBe(true);
      release();
      await waitFor(() => expect(off(screen.getByRole('switch', { name: 'Use Reports' }))).toBe(false));
    });
    it('Cancel after a refused add clears the failure', async () => {
      serve([reports()]);
      server.use(http.patch('*/api/ai-tools/servers/1', () => HttpResponse.json({ message: 'nope' }, { status: 400 })));
      await show();
      await open('/home/u/cents');
      await screen.findByText(/It will be listed as/);
      fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
      await screen.findByText('nope');
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByText('nope')).toBeNull());
    });
    it('Cancel closes the form and forgets the typed path', async () => {
      serve([reports()]);
      await show();
      await open('/home/u/cents');
      await screen.findByText(/It will be listed as/);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByLabelText('Report folder')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '+ Add report folder' }));
      expect((screen.getByLabelText('Report folder') as HTMLInputElement).value).toBe('');
    });
    it('the chooser says Already added. Add more report folders from its entry.', async () => {
      serve([reports()]);
      await show();
      await addTool();
      expect(screen.getByText('Already added. Use Change folders to add more.')).toBeTruthy();
    });
  });

  it('Reports is greyed in the choice when already added', async () => {
    serve([reports()]);
    await show();
    await addTool();
      const pick = screen.getByRole('button', { name: /^Your reports/ });
      expect(pick.getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(pick);
      expect(screen.getByText('Add a tool: which kind?')).toBeTruthy(); // nothing was chosen
  });

  it('Custom is greyed with the exact flag text when customAllowed is false', async () => {
    serve([], false);
    await show();
    await addTool();
      const pick = screen.getByRole('button', { name: /^Another tool/ });
      expect(pick.getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(pick);
      expect(screen.getByText('Add a tool: which kind?')).toBeTruthy(); // nothing was chosen
    expect(screen.getByText('Turned off on this server. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow it.')).toBeTruthy();
  });

  it('custom form shows the parsed tokens, and a refusal reason for a shell command that blocks the add', async () => {
    serve([]);
    await show();
    await addTool('custom');
    const cmd = screen.getByLabelText('Command that starts it');
    fireEvent.change(cmd, { target: { value: 'npx -y "my notes"' } });
    const parsed = screen.getByTestId('parsed');
    expect(within(parsed).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['npx', '-y', 'my notes']);
    fireEvent.change(cmd, { target: { value: 'a; b' } });
    expect(screen.getByText('Shell syntax is not allowed: ";"')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Notes' } });
    expect(screen.getByRole('button', { name: 'Test and add' }).getAttribute('aria-disabled')).toBe('true');
  });

  it('F6: the command field is described by its parse error, and by nothing once it parses', async () => {
    serve([]);
    await show();
    await addTool('custom');
    const cmd = screen.getByLabelText('Command that starts it');
    expect(cmd.hasAttribute('aria-describedby')).toBe(false); // empty: nothing to say
    fireEvent.change(cmd, { target: { value: 'a; b' } });
    expect(cmd.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('textbox', { name: 'Command that starts it', description: 'Shell syntax is not allowed: ";"' })).toBe(cmd);
    expect(cmd.getAttribute('aria-describedby')!.split(' ')).toHaveLength(1); // no add error: the parse error's id only
    fireEvent.change(cmd, { target: { value: 'node x.js' } });
    expect(cmd.hasAttribute('aria-describedby')).toBe(false);
  });

  describe('F6: the Reports form root field names its probe failure', () => {
    const openForm = async () => {
      await addTool('reports');
    };
    it('a server that did not start: described by the alert, with its tail', async () => {
      serve([], true, { ok: false, ms: 10, tools: [], tail: 'no such root', argv: [] });
      await show();
      await openForm();
      await screen.findByText('no such root');
      const root = screen.getByLabelText('Folder with your reports');
      expect(root.getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByRole('alert').textContent).toContain('no such root');
      expect(screen.getByRole('textbox', { name: 'Folder with your reports', description: /no such root$/ })).toBe(root);
    });
    it('F7: a server that did not start: the description tells you to check the path, not the command or Test', async () => {
      serve([], true, { ok: false, ms: 10, tools: [], tail: 'no such root', argv: [] });
      await show();
      await openForm();
      await screen.findByText('no such root');
      expect(screen.getByRole('textbox', { name: 'Folder with your reports', description: /^The tool did not start\. Check the folder path, then leave the field to look again\.\s*no such root$/ })).toBeTruthy();
    });
    it('a probe with no tail: described by the plain line', async () => {
      serve([], true, { ok: true, ms: 10, tools: [], tail: '' });
      await show();
      await openForm();
      await screen.findByText("Couldn't list the folders.");
      expect(screen.getByRole('textbox', { name: 'Folder with your reports', description: "Couldn't list the folders." })).toBeTruthy();
    });
    it.each([
      [500, 'boom', "Couldn't list the folders.", null, 2],
      [503, 'reports-mcp is not installed (it was not found on the PATH).', 'reports-mcp is not installed (it was not found on the PATH).', null, 1],
      [400, '/home/u/reports: That folder does not exist.', '/home/u/reports: That folder does not exist.', 'true', 1],
    ])('PR2: a probe call that errors (%s) shows the reason it has, is invalid only when the path was refused, and is retried only when it may differ', async (status, message, shown, invalid, calls) => {
      serve([]);
      let n = 0;
      server.use(http.post('*/api/ai-tools/probe', () => { n++; return HttpResponse.json({ message }, { status }); }));
      await show();
      await openForm();
      await screen.findByText(shown, undefined, { timeout: 5000 });
      const root = screen.getByRole('textbox', { name: 'Folder with your reports', description: shown });
      expect(root.getAttribute('aria-invalid')).toBe(invalid);
      await new Promise((r) => setTimeout(r, 1500));
      expect(n).toBe(calls);
    });
    it('R1: editing the folder while Test and add is in flight: the add still settles and closes the form', async () => {
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; }); let posts = 0;
      serve([]); server.use(http.post('*/api/ai-tools/servers', async () => { posts++; await gate; return HttpResponse.json(reports()); }));
      await show();
      await openForm();
      await screen.findByRole('checkbox', { name: /atlas/ });
      fireEvent.click(screen.getByRole('button', { name: 'Test and add' }));
      await waitFor(() => expect(posts).toBe(1));
      fireEvent.change(screen.getByLabelText('Folder with your reports'), { target: { value: '/home/u/other' } });
      await new Promise((r) => setTimeout(r, 50));
      release();
      await waitFor(() => expect(screen.queryByLabelText('Folder with your reports')).toBeNull());
      expect(posts).toBe(1);
    });
    describe('R1: the folder hint is true', () => {
      const flaky = () => { const n = { probes: 0 }; serve([]); server.use(http.post('*/api/ai-tools/probe', () => { n.probes++; return n.probes === 1 ? HttpResponse.json({ ok: false, ms: 1, tools: [], tail: 'transient', name: 'reports' }) : HttpResponse.json({ ok: true, ms: 1, tools: [], tail: '', name: 'reports', folders: FOLDERS }); })); return n; };
      it('leaving the field with the path unchanged after a failed listing looks again', async () => {
        const n = flaky();
        await show();
        await openForm();
        await screen.findByText('transient');
        fireEvent.focus(screen.getByLabelText('Folder with your reports')); fireEvent.blur(screen.getByLabelText('Folder with your reports'));
        await screen.findByRole('checkbox', { name: /atlas/ });
        expect(n.probes).toBe(2);
      });
      it('leaving the field with the path unchanged, nothing failed: no extra look', async () => {
        serve([]); let probes = 0;
        server.use(http.post('*/api/ai-tools/probe', () => { probes++; return HttpResponse.json({ ok: true, ms: 1, tools: [], tail: '', name: 'reports', folders: FOLDERS }); }));
        await show();
        await openForm();
        await screen.findByRole('checkbox', { name: /atlas/ });
        fireEvent.blur(screen.getByLabelText('Folder with your reports'));
        await new Promise((r) => setTimeout(r, 100));
        expect(probes).toBe(1);
      });
      it('leaving the field again while a look is in flight does not start another', async () => {
        let probes = 0; let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
        serve([]);
        server.use(http.post('*/api/ai-tools/probe', async () => { probes++; if (probes === 1) return HttpResponse.json({ ok: false, ms: 1, tools: [], tail: 'transient', name: 'reports' }); await gate; return HttpResponse.json({ ok: true, ms: 1, tools: [], tail: '', name: 'reports', folders: FOLDERS }); }));
        await show();
        await openForm();
        await screen.findByText('transient');
        const f = screen.getByLabelText('Folder with your reports');
        fireEvent.blur(f); await waitFor(() => expect(probes).toBe(2));
        fireEvent.blur(f); fireEvent.blur(f);
        await new Promise((r) => setTimeout(r, 100));
        expect(probes).toBe(2);
        release();
        await screen.findByRole('checkbox', { name: /atlas/ });
      });
      it('leaving the field with a changed path looks at the new one', async () => {
        const n = flaky();
        await show();
        await openForm();
        await screen.findByText('transient');
        fireEvent.change(screen.getByLabelText('Folder with your reports'), { target: { value: '/home/u/other' } });
        fireEvent.blur(screen.getByLabelText('Folder with your reports'));
        await screen.findByRole('checkbox', { name: /atlas/ });
        expect(n.probes).toBe(2);
      });
    });
    describe('F8: a failed Test and add', () => {
      const root = () => screen.getByLabelText('Folder with your reports');
      const fail = async (body: object, status = 400) => {
        serve([]); server.use(http.post('*/api/ai-tools/servers', () => HttpResponse.json(body, { status })));
        await show();
        await openForm();
        await screen.findByRole('checkbox', { name: /atlas/ });
        expect(root().hasAttribute('aria-describedby')).toBe(false);
        fireEvent.click(screen.getByRole('button', { name: 'Test and add' }));
      };
      it('with a start tail: the folder field is described by the alert, then clear once the folder is edited', async () => {
        await fail({ message: 'The server did not start.', tail: 'Error: no such file' });
        await screen.findByText('Error: no such file');
        expect(root().getAttribute('aria-invalid')).toBe('true');
        expect(screen.getByRole('textbox', { name: 'Folder with your reports', description: /^The tool did not start\. Check the folder, then try again\.\s*Error: no such file$/ })).toBe(root());
        fireEvent.change(root(), { target: { value: '/home/u/other' } });
        await waitFor(() => expect(screen.queryByText('Error: no such file')).toBeNull()); // the reset reaches the screen on the next tick
        expect(root().hasAttribute('aria-describedby')).toBe(false);
        expect(root().hasAttribute('aria-invalid')).toBe(false);
      });
      it('with only a message: described by it', async () => {
        await fail({ message: 'The folder must be inside your home folder.' });
        await screen.findByText('The folder must be inside your home folder.');
        expect(screen.getByRole('textbox', { name: 'Folder with your reports', description: 'The folder must be inside your home folder.' })).toBe(root());
        expect(root().getAttribute('aria-invalid')).toBe('true'); // a 400: the folder was refused
      });
      it.each([[403, 'Custom MCP servers are turned off on this server.'], [503, 'reports-mcp is not installed (it was not found on the PATH).'], [409, '/home/u/reports: Not a folder in your reports: "gone"']])('PR1: a %s from the add (this server\'s setup, not the folder) is described, not invalid', async (status, message) => {
      await fail({ message }, status);
      await screen.findByText(message);
      expect(screen.getByRole('textbox', { name: 'Folder with your reports', description: message })).toBe(root());
      expect(root().hasAttribute('aria-invalid')).toBe(false);
    });
    it('a conflict, not a refusal of the folder: described, not invalid', async () => {
        await fail({ message: 'Reports is already added.' }, 409);
        await screen.findByText('Reports is already added.');
        expect(screen.getByRole('textbox', { name: 'Folder with your reports', description: 'Reports is already added.' })).toBe(root());
        expect(root().hasAttribute('aria-invalid')).toBe(false);
      });
    });
    it('no link while loading or when the folders listed', async () => {
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      serve([]);
      server.use(http.post('*/api/ai-tools/probe', async () => { await gate; return HttpResponse.json({ ok: true, ms: 1, tools: [], name: 'reports', folders: FOLDERS, tail: '' }); }));
      await show();
      await openForm();
      await screen.findByText('Loading folders…');
      const root = screen.getByLabelText('Folder with your reports');
      expect(root.hasAttribute('aria-describedby')).toBe(false);
      expect(root.hasAttribute('aria-invalid')).toBe(false);
      release();
      await screen.findByRole('checkbox', { name: /atlas/ });
      expect(root.hasAttribute('aria-describedby')).toBe(false);
    });
  });

  it('a failed add keeps the form, shows the message and the tail, and offers Test again', async () => {
    serve([]);
    server.use(http.post('*/api/ai-tools/servers', () => HttpResponse.json({ message: 'The server did not start.', tail: 'Error: no such file' }, { status: 400 })));
    await show();
    await addTool('custom');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Notes' } });
    fireEvent.change(screen.getByLabelText('Command that starts it'), { target: { value: 'node x.js' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test and add' }));
    expect((await screen.findByRole('alert')).textContent).toContain('The tool did not start. Check the command, then try again.');
    expect(screen.getByText('Error: no such file')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Test again' })).toBeTruthy();
    expect((screen.getByLabelText('Command that starts it') as HTMLInputElement).value).toBe('node x.js');
  });

  it('PR1: the custom Name box has no maxlength: the server counts characters, the browser counts UTF-16 units, so it would trim valid emoji', async () => {
    serve([]);
    await show();
    await addTool('custom');
    expect(screen.getByLabelText('Name').hasAttribute('maxlength')).toBe(false);
  });

  it('R1: editing the command while Test and add is in flight: no second POST, and the add still closes the form', async () => {
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; }); let posts = 0;
    serve([]); server.use(http.post('*/api/ai-tools/servers', async () => { posts++; await gate; return HttpResponse.json(custom()); }));
    await show();
    await addTool('custom');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Notes' } });
    fireEvent.change(screen.getByLabelText('Command that starts it'), { target: { value: 'node x.js' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test and add' }));
    await waitFor(() => expect(posts).toBe(1));
    fireEvent.change(screen.getByLabelText('Command that starts it'), { target: { value: 'node x.jsx' } });
    await new Promise((r) => setTimeout(r, 50));
    const btn = screen.getByRole('button', { name: 'Testing…' });
    expect(btn.getAttribute('aria-disabled')).toBe('true'); // still sending: a click here would POST twice
    fireEvent.click(btn);
    release();
    await waitFor(() => expect(screen.queryByLabelText('Command that starts it')).toBeNull());
    expect(posts).toBe(1);
  });

  describe('F8: a failed custom add is named by the command field', () => {
    const cmd = () => screen.getByLabelText('Command that starts it');
    const fail = async (body: object, status = 400) => {
      serve([]); server.use(http.post('*/api/ai-tools/servers', () => HttpResponse.json(body, { status })));
      await show();
      await addTool('custom');
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Notes' } });
      fireEvent.change(cmd(), { target: { value: 'node x.js' } });
      expect(cmd().hasAttribute('aria-describedby')).toBe(false);
      fireEvent.click(screen.getByRole('button', { name: 'Test and add' }));
    };
    it('with a start tail: described by the alert, invalid, clear once the command is edited', async () => {
      await fail({ message: 'The server did not start.', tail: 'Error: no such file' });
      await screen.findByText('Error: no such file');
      expect(cmd().getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByRole('textbox', { name: 'Command that starts it', description: /^The tool did not start\. Check the command, then try again\.\s*Error: no such file$/ })).toBe(cmd());
      fireEvent.change(cmd(), { target: { value: 'node y.js' } });
      await waitFor(() => expect(screen.queryByText('Error: no such file')).toBeNull()); // the reset reaches the screen on the next tick
      expect(cmd().hasAttribute('aria-describedby')).toBe(false);
      expect(cmd().hasAttribute('aria-invalid')).toBe(false);
    });
    it('a 400 that names the Name marks and describes the Name box, not the command', async () => {
      const msg = 'name: Too big: expected string to have <=80 characters';
      await fail({ message: msg });
      await screen.findByText(msg);
      const name = screen.getByLabelText('Name');
      expect(name.getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByRole('textbox', { name: 'Name', description: msg })).toBe(name);
      expect(cmd().hasAttribute('aria-invalid')).toBe(false);
      expect(cmd().hasAttribute('aria-describedby')).toBe(false);
    });
    it('a Name 400 stays on the Name box while the command is edited', async () => {
      const msg = 'name: Too big: expected string to have <=80 characters';
      await fail({ message: msg });
      await screen.findByText(msg);
      fireEvent.change(cmd(), { target: { value: 'node y.js' } });
      await Promise.resolve();
      expect(screen.getByText(msg)).toBeTruthy();
      expect(screen.getByLabelText('Name').getAttribute('aria-invalid')).toBe('true');
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Notes 2' } }); // editing the Name itself clears it
      await waitFor(() => expect(screen.queryByText(msg)).toBeNull());
    });
    it('with only a message: described by it; editing the Name leaves it on screen and still linked', async () => {
      await fail({ message: 'This server changed elsewhere. Reload and try again.' }, 409);
      await screen.findByText('This server changed elsewhere. Reload and try again.');
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Notes 2' } });
      expect(screen.getByRole('textbox', { name: 'Command that starts it', description: 'This server changed elsewhere. Reload and try again.' })).toBe(cmd());
      expect(cmd().hasAttribute('aria-invalid')).toBe(false); // a conflict is not the command's fault
    });
  });

  it('Test posts and shows Testing… with Test disabled meanwhile', async () => {
    serve([reports()]);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(http.post('*/api/ai-tools/servers/1/test', async () => { await gate; return HttpResponse.json(reports()); }));
    await show();
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
    expect(await screen.findByText('Testing…', { selector: '[role="status"]' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Testing…' }).getAttribute('aria-disabled')).toBe('true');
    release();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Testing…' })).toBeNull());
  });

  it('says 1 file and 1 folder, not 1 files or 1 folders', async () => {
    serve([reports({}, { include: ['atlas'], folders: [{ name: 'atlas', files: 1 }] })], true, { ok: true, ms: 300, tools: ['search'], folders: [{ name: 'atlas', files: 1 }], tail: '' });
    await show();
    fireEvent.click(await screen.findByText('Folders it may read · 1 of 1 folder, 1 file'));
    expect(await screen.findByText('1 file')).toBeTruthy();
    expect(screen.getByText(/^1 of 1 folder ticked · 1 file the AI can search/)).toBeTruthy();
  });

  it('the Command part shows the row\'s own argv', async () => {
    serve([reports()]);
    await show();
    fireEvent.click(await screen.findByText('Command'));
    expect(await screen.findByText('/bin/reports-mcp --dir=/home/u/reports --include=reports/atlas,reports/pickup-v2 --max-calls=8')).toBeTruthy();
  });

  it('Edit and Save are disabled while a Test runs', async () => {
    serve([custom()]);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(http.post('*/api/ai-tools/servers/2/test', async () => { await gate; return HttpResponse.json(custom()); }));
    await show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('button', { name: 'Save' }).getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    await screen.findByRole('button', { name: 'Testing…' });
    expect(screen.getByRole('button', { name: 'Save' }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('button', { name: 'Edit' }).getAttribute('aria-disabled')).toBe('true');
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' }).getAttribute('aria-disabled')).toBeNull());
  });

  it('a server that did not start: chip, red alert and the output tail', async () => {
    serve([reports({ test: test({ ok: false, tools: [], tail: 'Error: Cannot find module' }) })]);
    await show();
    expect(await screen.findByText('Not starting')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('The tool did not start. Check the report folders, then test.'); // a Reports server has no command, and Test is on its row
    expect(screen.getByText('Error: Cannot find module')).toBeTruthy();
  });

  it("F7: a stored root whose folder list will not load says to check the folder, not the command", async () => {
    serve([reports({}, { include: [], folders: undefined })], true, { ok: false, ms: 1, tools: [], tail: 'gone' });
    await show();
    await screen.findByText('gone');
    const t = screen.getAllByRole('alert').map((a) => a.textContent).join('|');
    expect(t).toContain('Check that the report folder still exists.');
    expect(t).not.toContain('Check the command');
  });

  it('PR2: a stored root whose listing is refused by the machine (503) says the server\'s reason in its folder list', async () => {
    serve([reports({}, { include: [], folders: undefined })]);
    server.use(http.post('*/api/ai-tools/probe', () => HttpResponse.json({ message: 'reports-mcp is not installed (it was not found on the PATH).' }, { status: 503 })));
    await show();
    expect(await screen.findByText('reports-mcp is not installed (it was not found on the PATH).', undefined, { timeout: 5000 })).toBeTruthy();
  });

  it('R1: a custom server whose Test fails keeps the command wording', async () => {
    serve([custom({ test: test({ ok: false, tools: [], tail: 'Error: Cannot find module' }) })]);
    await show();
    await screen.findByText('Not starting');
    expect(screen.getByRole('alert').textContent).toContain('The tool did not start. Check the command, then test again.');
  });

  it('a root refused at launch: chip says Not starting with the reason, never Connected', async () => {
    const tail = '/home/u/.cfg: A hidden folder or node_modules cannot be a report folder.';
    serve([reports({ test: test({ ok: false, ms: 0, tools: [], tail }) })]);
    await show();
    expect(await screen.findByText('Not starting')).toBeTruthy();
    expect(screen.queryByText(/Connected/)).toBeNull();
    expect(screen.getByText(tail)).toBeTruthy();
  });
  it("U1: a refused root's alert leads with the folder, not 'Check the command'", async () => {
    const tail = '/home/u/.cfg: A hidden folder or node_modules cannot be a report folder.';
    serve([reports({ test: test({ ok: false, ms: 0, tools: [], tail, refused: true }) })]);
    await show();
    expect(await screen.findByText("This report folder can't be used.", { exact: false })).toBeTruthy();
    expect(screen.getByText(tail)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).not.toContain('Check the command');
  });
  it('Test on a refused root shows the reason, with no error toast', async () => {
    const tail = '/home/u/.cfg: A hidden folder or node_modules cannot be a report folder.';
    const refused = reports({ test: test({ ok: false, ms: 0, tools: [], tail, refused: true }) });
    const errorToast = vi.spyOn(toast, 'error');
    serve([reports()]);
    server.use(http.post('*/api/ai-tools/servers/1/test', () => { server.use(http.get('*/api/ai-tools', () => list([refused]))); return HttpResponse.json(refused); }));
    await show();
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
    expect(await screen.findByText(tail)).toBeTruthy();
    expect(screen.getByText('Not starting')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain("This report folder can't be used.");
    expect(errorToast).not.toHaveBeenCalled();
    errorToast.mockRestore();
  });

  it('off: chip, note, and its grid column is disabled but keeps the tick', async () => {
    serve([reports({ enabled: false })]);
    await show();
    expect(await screen.findByText('Off', { selector: '[role="status"]' })).toBeTruthy();
    expect(screen.getByText('Off: not offered to any feature, nothing is started.')).toBeTruthy();
    const box = sw('Essay drafts may use Reports');
    expect(box.getAttribute('aria-disabled')).toBe('true');
    expect(on(box)).toBe(true);
    let patches = 0;
    server.use(http.patch('*/api/ai-tools/servers/1', () => { patches++; return HttpResponse.json(reports()); }));
    fireEvent.click(box);
    await new Promise((r) => setTimeout(r, 50));
    expect([on(box), patches]).toEqual([true, 0]);
  });

  it('no folder ticked: amber note, and the folders part opens by itself', async () => {
    serve([reports({}, { include: [] })]);
    await show();
    expect(await screen.findByText('No folder ticked: features that use Reports will find nothing.')).toBeTruthy();
    expect(await screen.findByRole('checkbox', { name: /atlas/ })).toBeTruthy();
  });

  it('grid: Essay drafts ticked for Reports, Side chat enabled, no unshipped note; ticking sends features', async () => {
    serve([reports({ features: [] })]);
    let body: unknown;
    server.use(http.patch('*/api/ai-tools/servers/1', async ({ request }) => { body = await request.json(); return HttpResponse.json(reports()); }));
    await show();
    expect(await screen.findByText('Which parts of the app may use it')).toBeTruthy();
    expect(screen.getByText('A part only sees the tools switched on for it.')).toBeTruthy();
    expect(screen.queryByText('· Not yet used by the side chat')).toBeNull();
    expect(screen.getByRole('switch', { name: 'Chat may use Reports' }).getAttribute('aria-disabled')).not.toBe('true');
    fireEvent.click(screen.getByRole('switch', { name: 'Essay drafts may use Reports' }));
    await waitFor(() => expect(body).toEqual({ features: ['essay'] }));
  });

  it('the switch patches enabled, and Remove deletes', async () => {
    serve([reports()]);
    let body: unknown; let removed = false; let sent: unknown = 'unset';
    server.use(
      http.patch('*/api/ai-tools/servers/1', async ({ request }) => { body = await request.json(); return HttpResponse.json(reports({ enabled: false })); }),
      http.delete('*/api/ai-tools/servers/1', async ({ request }) => { removed = true; sent = (await request.text()) || undefined; return new HttpResponse(null, { status: 204 }); }),
    );
    await show();
    fireEvent.click(await screen.findByRole('switch', { name: 'Use Reports' }));
    await waitFor(() => expect(body).toEqual({ enabled: false }));
    const rm = screen.getByRole('button', { name: 'Remove' });
    fireEvent.click(rm);
    expect(rm.textContent).toBe('Confirm?');
    expect(removed).toBe(false);
    fireEvent.click(rm);
    await waitFor(() => expect(removed).toBe(true));
    expect(sent).toBeUndefined(); // the server Remove sends no base: it removes by id
  });

  it('the Side chat box is enabled and sends features', async () => {
    serve([reports()]);
    let body: unknown;
    server.use(http.patch('*/api/ai-tools/servers/1', async ({ request }) => { body = await request.json(); return HttpResponse.json(reports({ features: ['essay', 'chat'] })); }));
    await show();
    fireEvent.click(await screen.findByRole('switch', { name: 'Chat may use Reports' }));
    await waitFor(() => expect(body).toEqual({ features: ['essay', 'chat'] }));
    await waitFor(() => expect(spoken.getHistory().some((t) => 'title' in t && t.title === 'Saved: Chat may use Reports')).toBe(true));
  });

  it('a tick refetches the chat', async () => {
    serve([reports()]);
    server.use(http.patch('*/api/ai-tools/servers/1', () => HttpResponse.json(reports({ features: ['essay', 'chat'] }))));
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><AiToolsPage /></QueryClientProvider>);
    qc.setQueryData(['chat', 1], { sources: [] });
    fireEvent.click(await screen.findByRole('switch', { name: 'Chat may use Reports' }));
    await waitFor(() => expect(qc.getQueryState(['chat', 1])?.isInvalidated).toBe(true));
  });

  it('an added server is marked new and is off for the chat until switched on', async () => {
    const added = custom({ id: 5, name: 'GitHub', features: [] });
    let servers = [reports()];
    server.use(
      http.get('*/api/ai-tools', () => list(servers)),
      http.post('*/api/ai-tools/servers', () => { servers = [...servers, added]; return HttpResponse.json(added, { status: 201 }); }),
      http.patch('*/api/ai-tools/servers/5', () => { added.features = ['chat']; return HttpResponse.json(added); }),
    );
    await show();
    await addTool('custom');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'GitHub' } });
    fireEvent.change(screen.getByLabelText('Command that starts it'), { target: { value: 'npx -y gh-mcp' } });
    fireEvent.click(screen.getByRole('button', { name: /Test and add/ }));
    expect(await screen.findByText('New. Off for the chat until you switch it on.')).toBeTruthy();
    expect(screen.getByText('New')).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'GitHub in the chat' }));
    expect(await screen.findByText('The chat uses it from now on.')).toBeTruthy();
    await waitFor(() => expect(spoken.getHistory().some((t) => 'title' in t && t.title === 'Saved: Chat may use GitHub')).toBe(true));
  });

  it('a server that is off disables its boxes and says so', async () => {
    serve([reports({ enabled: false })]);
    await show();
    expect(await screen.findByText('Reports is off, so its switches are kept but not used.')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Chat may use Reports' }).getAttribute('aria-disabled')).toBe('true');
  });

  it('a tick keeps focus on its box through the save, and a second click then sends nothing', async () => {
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    let patches = 0; serve([reports({ features: [] })]);
    server.use(http.patch('*/api/ai-tools/servers/1', async () => { patches++; await gate; return HttpResponse.json(reports()); }));
    await show();
    const box = await screen.findByRole('switch', { name: 'Chat may use Reports' }) as HTMLInputElement;
    box.focus(); fireEvent.click(box);
    await waitFor(() => expect(box.getAttribute('aria-disabled')).toBe('true'));
    expect([box.disabled, document.activeElement === box]).toEqual([false, true]); // native disabled would drop focus in Chromium
    const shown = on(box);
    fireEvent.click(box);
    await new Promise((r) => setTimeout(r, 50));
    expect([on(box), patches]).toEqual([shown, 1]);
    release();
    await waitFor(() => expect(box.getAttribute('aria-disabled')).not.toBe('true'));
    expect(document.activeElement).toBe(box);
  });

  it('a disabled folder picker refuses a click on its boxes without turning them natively disabled', () => {
    const onChange = vi.fn();
    render(<FolderPicker folders={FOLDERS} ticked={['atlas']} onChange={onChange} disabled />);
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    for (const b of boxes) fireEvent.click(b);
    expect(boxes.map((b) => [b.checked, b.disabled, b.getAttribute('aria-disabled')])).toEqual([[true, false, 'true'], [false, false, 'true'], [false, false, 'true']]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('with no servers the grid says to add one', async () => {
    serve([]);
    await show();
    expect(await screen.findByText('Add a tool above to switch it on here.')).toBeTruthy();
  });
});

describe('a tool being added, and the switches', () => {
  it('what was typed stays through Back, and leaving asks; Discard closes the form', async () => {
    serve([]);
    renderWithClient(<><AiToolsPage /><LeaveDialog /></>);
    await addTool('custom');
    fireEvent.change(screen.getByLabelText('Command that starts it'), { target: { value: 'node x.js' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: /^Another tool/ }));
    expect((screen.getByLabelText('Command that starts it') as HTMLInputElement).value).toBe('node x.js');
    const gone = vi.fn();
    act(() => leave(gone));
    expect(screen.getByRole('dialog').textContent).toContain('New tool changes are not saved.');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));
    expect(gone).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText('Command that starts it')).toBeNull();
  });

  it('switching a tool off has an Undo that switches it on again', async () => {
    const bodies: unknown[] = [];
    serve([reports()]);
    server.use(http.patch('*/api/ai-tools/servers/1', async ({ request }) => { bodies.push(await request.json()); return HttpResponse.json(reports()); }));
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Use Reports' }));
    await waitFor(() => expect(spoken.getHistory().some((t) => 'title' in t && t.title === 'Saved: Use Reports')).toBe(true));
    const t = spoken.getHistory().find((x) => 'title' in x && x.title === 'Saved: Use Reports') as unknown as { action: { onClick: () => void } };
    t.action.onClick();
    await waitFor(() => expect(bodies).toEqual([{ enabled: false }, { enabled: true }]));
  });
});

describe('what a tool row and its forms keep and say', () => {
  const titles = () => spoken.getHistory().map((t) => ('title' in t ? String(t.title) : ''));
  const action = (title: string) => (spoken.getHistory().find((x) => 'title' in x && x.title === title) as unknown as { action: { label: string; onClick: () => void } }).action;
  const leaveAndSave = () => {
    const gone = vi.fn();
    act(() => leave(gone));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    return gone;
  };
  const stayedOn = async (field: () => HTMLElement, gone: ReturnType<typeof vi.fn>) => {
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(field()));
    expect(gone).not.toHaveBeenCalled();
  };

  it('a custom tool that lands closes its form without taking focus from the box typed in meanwhile', async () => {
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    serve([]); server.use(http.post('*/api/ai-tools/servers', async () => { await gate; return HttpResponse.json(custom()); }));
    renderWithClient(<AiToolsPage />);
    await addTool('custom');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Notes' } });
    fireEvent.change(screen.getByLabelText('Command that starts it'), { target: { value: 'node x.js' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test and add' }));
    const limit = await screen.findByLabelText('Most look-ups for one answer');
    limit.focus();
    release();
    await waitFor(() => expect(screen.queryByLabelText('Command that starts it')).toBeNull());
    expect(document.activeElement).toBe(limit);
  });

  it("a feature switch's Undo changes that feature only, in the list as it is by then", async () => {
    let server1 = reports({ features: [] });
    const sent: unknown[] = [];
    server.use(
      http.get('*/api/ai-tools', () => list([server1])),
      http.patch('*/api/ai-tools/servers/1', async ({ request }) => { const b = await request.json() as { features: McpServerView['features'] }; sent.push(b); server1 = { ...server1, ...b }; return HttpResponse.json(server1); }),
    );
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Chat may use Reports' }));
    await waitFor(() => expect(titles()).toContain('Saved: Chat may use Reports'));
    const undo = action('Saved: Chat may use Reports');
    await waitFor(() => expect(sw('Essay drafts may use Reports').getAttribute('aria-disabled')).not.toBe('true'));
    fireEvent.click(sw('Essay drafts may use Reports'));
    await waitFor(() => expect(sent).toHaveLength(2));
    await waitFor(() => expect(on(sw('Essay drafts may use Reports'))).toBe(true));
    undo.onClick();
    await waitFor(() => expect(sent[2]).toEqual({ features: ['essay'] }));
  });

  it('a refused Undo of a tool switch is told once, with Undo to try again', async () => {
    const error = vi.spyOn(toast, 'error');
    let tries = 0;
    serve([reports()]);
    server.use(http.patch('*/api/ai-tools/servers/1', () => (++tries === 2 ? HttpResponse.json({ message: 'nope' }, { status: 500 }) : HttpResponse.json(reports()))));
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Use Reports' }));
    await waitFor(() => expect(titles()).toContain('Saved: Use Reports'));
    error.mockClear();
    action('Saved: Use Reports').onClick();
    await waitFor(() => expect(error).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(error.mock.calls.map((c) => c[0])).toEqual(["Couldn't change back: Use Reports. nope"]);
    expect(action("Couldn't change back: Use Reports. nope").label).toBe('Undo');
    action("Couldn't change back: Use Reports. nope").onClick();
    await waitFor(() => expect(tries).toBe(3));
    error.mockRestore();
  });

  it('Edit fills from the row as it is now; extra spaces are not unsaved text; "Runs" keeps quotes', async () => {
    let row = custom({ argv: ['node', 'old.js'] });
    server.use(http.get('*/api/ai-tools', () => list([row])));
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><AiToolsPage /></QueryClientProvider>);
    await screen.findByText('node old.js');
    row = custom({ argv: ['node', 'my notes dir'] }); // changed in another tab
    await act(() => qc.invalidateQueries({ queryKey: ['ai-tools'] }));
    expect(await screen.findByText("node 'my notes dir'")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByLabelText('Command that starts it') as HTMLInputElement;
    expect(box.value).toBe("node 'my notes dir'");
    const gone = vi.fn();
    fireEvent.change(box, { target: { value: "node    'my notes dir'  " } });
    act(() => leave(gone));
    expect(gone).toHaveBeenCalledOnce();
  });

  it('Save in the leave question: a custom tool without a command, or without a name, stays on the field that is wrong', async () => {
    serve([]);
    renderWithClient(<><AiToolsPage /><LeaveDialog /></>);
    await addTool('custom');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Notes' } });
    await stayedOn(() => screen.getByLabelText('Command that starts it'), leaveAndSave());
    expect(screen.getByText('Enter a command.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Command that starts it'), { target: { value: 'node x.js' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back' })); // the text is kept; Save finds it
    await stayedOn(() => screen.getByLabelText('Name'), leaveAndSave());
    expect(screen.getByRole('textbox', { name: 'Name', description: 'Give the tool a name.' })).toBeTruthy();
  });

  it('Save in the leave question: a report folder whose folders were never listed, or a command that cannot run, stays on its field', async () => {
    serve([reports(), custom()]);
    renderWithClient(<><AiToolsPage /><LeaveDialog /></>);
    fireEvent.click(await screen.findByRole('button', { name: 'Change folders' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Add report folder' }));
    fireEvent.change(screen.getByLabelText('Report folder'), { target: { value: '/home/u/more' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change folders' })); // closed again: Save opens it
    await stayedOn(() => screen.getByLabelText('Report folder'), leaveAndSave());
    expect(screen.getByRole('textbox', { name: 'Report folder', description: 'Press Find folders first.' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Report folder'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Command that starts it'), { target: { value: 'a | b' } });
    await stayedOn(() => screen.getByLabelText('Command that starts it'), leaveAndSave());
  });
});

describe('Most look-ups for one answer', () => {
  const field = async () => (await screen.findByLabelText('Most look-ups for one answer')) as HTMLInputElement;
  it('shows the saved value with its limits and help text', async () => {
    server.use(http.get('*/api/profile', () => HttpResponse.json({ ...PROFILE, toolCalls: 12 })));
    serve([]);
    await show();
    const f = await field();
    expect([f.value, f.min, f.max]).toEqual(['12', '1', '50']);
    expect(screen.getByText('More can find better material, but answers take longer and cost more.')).toBeTruthy();
  });
  it('typing 50 waits for Save, which sends only toolCalls', async () => {
    const puts: unknown[] = [];
    server.use(http.patch('*/api/profile', async ({ request }) => { puts.push(await request.json()); return HttpResponse.json({ ...PROFILE, toolCalls: 50, replaced: { toolCalls: 8 } }); }));
    serve([]);
    await show();
    const f = await field();
    fireEvent.change(f, { target: { value: '50' } });
    fireEvent.blur(f);
    expect(puts).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toEqual([{ toolCalls: 50 }]));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull());
  });
  it('saving 50 refreshes the Reports row command to --max-calls=50', async () => {
    let calls = 8;
    server.use(http.get('*/api/ai-tools', () => list([reports({ argv: ['/bin/reports-mcp', '--dir=/home/u/reports', '--include=reports/atlas,reports/pickup-v2', `--max-calls=${calls}`] })])),
      http.patch('*/api/profile', () => { calls = 50; return HttpResponse.json({ ...PROFILE, toolCalls: 50, replaced: { toolCalls: 8 } }); }));
    await show();
    fireEvent.click(await screen.findByText('Command'));
    expect(await screen.findByText('/bin/reports-mcp --dir=/home/u/reports --include=reports/atlas,reports/pickup-v2 --max-calls=8')).toBeTruthy();
    const f = await field();
    fireEvent.change(f, { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('/bin/reports-mcp --dir=/home/u/reports --include=reports/atlas,reports/pickup-v2 --max-calls=50')).toBeTruthy();
  });
  it("a 400 shows the server's message without its field prefix", async () => {
    server.use(http.patch('*/api/profile', () => HttpResponse.json({ message: 'toolCalls: Enter a whole number of calls from 1 to 50.' }, { status: 400 })));
    serve([]);
    await show();
    const f = await field();
    fireEvent.change(f, { target: { value: '99' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Enter a whole number of calls from 1 to 50.');
    expect(f.getAttribute('aria-invalid')).toBe('true');
  });
});
