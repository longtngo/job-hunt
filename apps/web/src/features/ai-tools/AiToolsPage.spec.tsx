import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { McpServerView } from '@jh/shared';
import { server } from '../../test/setup';
import { renderWithClient, testQueryClient } from '../../test/fixtures';
import { AiToolsPage } from './AiToolsPage';
import { defaultTicked, folderLabel } from './FolderPicker';

const FOLDERS = [{ name: 'atlas', files: 20 }, { name: 'pickup-v2', files: 10 }, { name: 'velrayo', files: 5 }];
const test = (o = {}) => ({ at: Date.now() - 120_000, ok: true, ms: 400, tools: ['search', 'read', 'list'], tail: '', ...o });
const reports = (o: Partial<McpServerView> = {}): McpServerView => ({ id: 1, name: 'Reports', kind: 'reports', enabled: true, features: ['essay'], root: '/home/u/reports', include: ['atlas', 'pickup-v2'], argv: ['/bin/reports-mcp', '--root=/home/u/reports', '--include=atlas,pickup-v2', '--max-calls=8'], folders: FOLDERS, test: test(), ...o });
const custom = (o: Partial<McpServerView> = {}): McpServerView => ({ id: 2, name: 'Notes search', kind: 'custom', enabled: true, features: [], argv: ['npx', '-y', 'notes-mcp'], test: test({ tools: ['find_note', 'get_note'] }), ...o });
const list = (servers: McpServerView[], customAllowed = true) => HttpResponse.json({ servers, customAllowed, reportsRoot: '/home/u/reports' });
let probes = 0;
beforeEach(() => { probes = 0; });
const serve = (servers: McpServerView[], customAllowed = true, probeBody: object = { ok: true, ms: 300, tools: ['search'], folders: FOLDERS, tail: '' }) => server.use(
  http.get('*/api/ai-tools', () => list(servers, customAllowed)),
  http.post('*/api/ai-tools/probe', () => { probes++; return HttpResponse.json(probeBody); }),
);

describe('defaultTicked / folderLabel', () => {
  it.each([['uniexpress-x', 'work'], ['uniuni_app', 'work'], ['unimap_front', 'work'], ['pickup-v2', 'work'], ['bundle', 'work'], ['dcr-5200', 'work'], ['dispatch-security', 'work'], ['prm', 'work'], ['warehouse', 'work'], ['netsuite-sync-defects', 'work'], ['delivery-api', 'work'],
    ['velrayo', 'not sure'], ['data-download', 'not sure'], ['routing-TSP-algo', 'not sure'], ['cost-optimization', 'not sure'], ['atlas', null], ['my-bundle', null], ['warehouse2', null]])('%s is %s', (n, l) => {
    expect(folderLabel(n)).toBe(l);
    expect(defaultTicked(n)).toBe(l === null);
  });
});

describe('AiToolsPage', () => {
  it('populated: switch, chip, tool chips, folders summary, Test, Remove, and the tested line', async () => {
    serve([reports()]);
    renderWithClient(<AiToolsPage />);
    expect(await screen.findByRole('heading', { name: 'AI tools' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Reports' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Connected · 3 tools')).toBeTruthy();
    for (const t of ['search', 'read', 'list']) expect(screen.getByText(t)).toBeTruthy();
    expect(screen.getByText('Folders it may read · 2 folders, 30 files')).toBeTruthy();
    expect(screen.getByText('Started and answered in 0.4 s. Tested 2 minutes ago.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Test' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('the folders part lists folders with labels and counts, and ticking one patches include', async () => {
    serve([reports()]);
    let body: unknown;
    server.use(http.patch('*/api/ai-tools/servers/1', async ({ request }) => { body = await request.json(); return HttpResponse.json(reports()); }));
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByText('Folders it may read · 2 folders, 30 files'));
    expect(await screen.findByText('· not sure')).toBeTruthy();
    expect(screen.getByText('· work')).toBeTruthy();
    expect(screen.getByText('Before the AI sees any text, emails, phone numbers, ticket ids (like DCR-1234), IP addresses, tokens and passwords are replaced with [hidden].')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: /velrayo/ }));
    await waitFor(() => expect(body).toEqual({ include: ['atlas', 'pickup-v2', 'velrayo'] }));
    fireEvent.change(screen.getByLabelText('Filter folders'), { target: { value: 'zzz' } });
    expect(screen.getByText('No folder matches.')).toBeTruthy();
  });

  it('opening the page starts nothing; expanding the folders asks once', async () => {
    serve([reports()]);
    renderWithClient(<AiToolsPage />);
    const summary = await screen.findByText('Folders it may read · 2 folders, 30 files');
    await new Promise((r) => setTimeout(r, 100)); // a probe fired on mount would have reached the handler by now
    expect(probes).toBe(0);
    fireEvent.click(summary);
    await screen.findByRole('checkbox', { name: /atlas/ });
    expect(probes).toBe(1);
  });

  it('a row with no stored list shows the folder count only, and no folder ticked says none ticked', async () => {
    serve([reports({ folders: undefined }), reports({ id: 3, name: 'R2', include: [], folders: FOLDERS })]);
    renderWithClient(<AiToolsPage />);
    expect(await screen.findByText('Folders it may read · 2 folders')).toBeTruthy();
    expect(screen.getByText('Folders it may read · none ticked')).toBeTruthy();
  });

  it('a failed probe shows the start failure with its tail, or a plain line without one', async () => {
    serve([reports()], true, { ok: false, ms: 10, tools: [], tail: 'boom', argv: [] });
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByText('Folders it may read · 2 folders, 30 files'));
    expect(await screen.findByText('boom')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('The server did not start.');
  });

  it('a failed probe without a tail says Couldn\'t list the folders.', async () => {
    serve([reports()], true, { ok: false, ms: 10, tools: [], tail: '' });
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByText('Folders it may read · 2 folders, 30 files'));
    expect(await screen.findByText("Couldn't list the folders.")).toBeTruthy();
  });

  it('the add form shows a failed probe too', async () => {
    serve([], true, { ok: false, ms: 10, tools: [], tail: 'no such root', argv: [] });
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add server' }));
    fireEvent.click(screen.getByRole('radio', { name: /Reports/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('no such root')).toBeTruthy();
    expect(screen.queryByText('Loading folders…')).toBeNull();
  });

  it('custom servers off: switch, its grid cells, Test and Edit are disabled with the flag note; Remove works', async () => {
    serve([custom({ features: ['essay'] })], false);
    renderWithClient(<AiToolsPage />);
    expect(await screen.findByText('Turned off on this server. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow it.', { selector: 'p' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Notes search' }).getAttribute('aria-disabled')).toBe('true');
    expect((screen.getByRole('checkbox', { name: 'Essay drafts may use Notes search' }) as HTMLInputElement).disabled).toBe(true);
    for (const n of ['Test', 'Edit']) expect(screen.getByRole('button', { name: n }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('button', { name: 'Remove' }).getAttribute('aria-disabled')).toBeNull();
  });

  it('a locked custom row reads Off, not Connected; unlocked, the same row reads Connected', async () => {
    serve([custom()], false);
    const { unmount } = renderWithClient(<AiToolsPage />);
    expect(await screen.findByText('Turned off on this server. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow it.', { selector: 'p' })).toBeTruthy();
    const chip = screen.getByRole('status');
    expect(chip.textContent).toBe('Off');
    expect(chip.className).toContain('bg-muted');
    expect(screen.queryByText(/Connected/)).toBeNull();
    unmount();
    serve([custom()], true);
    renderWithClient(<AiToolsPage />);
    expect(await screen.findByText('Connected · 2 tools')).toBeTruthy();
  });

  it('the folders header and the list format a file count the same way', async () => {
    const big = [{ name: 'atlas', files: 41938 }];
    serve([reports({ include: ['atlas'], folders: big })], true, { ok: true, ms: 300, tools: ['search'], folders: big, tail: '' });
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByText(/^Folders it may read/));
    expect(screen.getAllByText(/41,938 files/).length).toBe(3); // trigger, list row, count line
    expect(screen.queryByText(/41938/)).toBeNull();
  });

  it('a long folder name wraps and carries its full name as a title; its label and count stay', async () => {
    const long = 'uniuni_api_business_application';
    serve([reports({ include: [], folders: [{ name: long, files: 3 }] })], true, { ok: true, ms: 300, tools: ['search'], folders: [{ name: long, files: 3 }], tail: '' });
    renderWithClient(<AiToolsPage />);
    const name = await screen.findByText(long);
    expect(name.getAttribute('title')).toBe(long);
    expect(name.className).toContain('min-w-0');
    expect(name.className).toMatch(/break-all|overflow-wrap/);
    expect(screen.getByText('· work').className).toContain('flex-none');
    expect(screen.getByText('3 files').className).toContain('flex-none');
  });

  it('Edit quotes a token with a space so the text parses back; Cancel resets it', async () => {
    serve([custom({ argv: ['node', 'my script.js'] })]);
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const input = screen.getByLabelText('Command to start it') as HTMLInputElement;
    expect(input.value).toBe(`node 'my script.js'`);
    expect(within(screen.getByTestId('parsed')).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['node', 'my script.js']);
    fireEvent.change(input, { target: { value: 'changed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('Command to start it') as HTMLInputElement).value).toBe(`node 'my script.js'`);
  });

  it('a server with no test yet reads Not tested', async () => {
    serve([reports({ test: null })]);
    renderWithClient(<AiToolsPage />);
    expect(await screen.findByText('Not tested')).toBeTruthy();
  });

  it('the count line says can search', async () => {
    serve([reports()]);
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByText('Folders it may read · 2 folders, 30 files'));
    expect(await screen.findByText(/files the AI can search\./)).toBeTruthy();
  });

  it('custom row: command, tool chips, the trust note, Edit; custom column starts unticked', async () => {
    serve([reports(), custom()]);
    renderWithClient(<AiToolsPage />);
    expect(await screen.findByText('npx -y notes-mcp')).toBeTruthy();
    expect(screen.getByText('find_note')).toBeTruthy();
    expect(screen.getByText('The app does not check what a custom server reads or sends. Tick it below only if you trust it.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Essay drafts may use Notes search' }) as HTMLInputElement).checked).toBe(false);
  });

  it('empty text', async () => {
    serve([]);
    renderWithClient(<AiToolsPage />);
    expect(await screen.findByText('No MCP servers yet')).toBeTruthy();
    expect(screen.getByText('Add Reports so essay drafts can draw on your own engineering reports.')).toBeTruthy();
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
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add server' }));
    fireEvent.click(screen.getByRole('radio', { name: /Reports/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect((screen.getByLabelText('Reports folder') as HTMLInputElement).value).toBe('/home/u/reports');
    await screen.findByRole('checkbox', { name: /atlas/ });
    expect(screen.getByText(/Before the AI sees any text/)).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: /pickup-v2/ }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole('checkbox', { name: /atlas/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Test and add' }));
    await waitFor(() => expect(body).toEqual({ kind: 'reports', name: 'Reports', root: '/home/u/reports', include: ['atlas'] }));
  });

  it('Reports is greyed in the choice when already added', async () => {
    serve([reports()]);
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add server' }));
    expect((screen.getByRole('radio', { name: /^Reports/ }) as HTMLInputElement).disabled).toBe(true);
  });

  it('Custom is greyed with the exact flag text when customAllowed is false', async () => {
    serve([], false);
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add server' }));
    expect((screen.getByRole('radio', { name: /Custom MCP server/ }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText('Turned off on this server. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow it.')).toBeTruthy();
  });

  it('custom form shows the parsed tokens, and a refusal reason for a shell command that blocks the add', async () => {
    serve([]);
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add server' }));
    fireEvent.click(screen.getByRole('radio', { name: /Custom MCP server/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    const cmd = screen.getByLabelText('Command to start it');
    fireEvent.change(cmd, { target: { value: 'npx -y "my notes"' } });
    const parsed = screen.getByTestId('parsed');
    expect(within(parsed).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['npx', '-y', 'my notes']);
    fireEvent.change(cmd, { target: { value: 'a; b' } });
    expect(screen.getByText('Shell syntax is not allowed: ";"')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Notes' } });
    expect(screen.getByRole('button', { name: 'Test and add' }).getAttribute('aria-disabled')).toBe('true');
  });

  it('a failed add keeps the form, shows the message and the tail, and offers Test again', async () => {
    serve([]);
    server.use(http.post('*/api/ai-tools/servers', () => HttpResponse.json({ message: 'The server did not start.', tail: 'Error: no such file' }, { status: 400 })));
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add server' }));
    fireEvent.click(screen.getByRole('radio', { name: /Custom MCP server/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Notes' } });
    fireEvent.change(screen.getByLabelText('Command to start it'), { target: { value: 'node x.js' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test and add' }));
    expect(await screen.findByText(/The server did not start\. Check the command, then Test again\./)).toBeTruthy();
    expect(screen.getByText('Error: no such file')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Test again' })).toBeTruthy();
    expect((screen.getByLabelText('Command to start it') as HTMLInputElement).value).toBe('node x.js');
  });

  it('Test posts and shows Testing… with Test disabled meanwhile', async () => {
    serve([reports()]);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(http.post('*/api/ai-tools/servers/1/test', async () => { await gate; return HttpResponse.json(reports()); }));
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
    expect(await screen.findByText('Testing…', { selector: '[role="status"]' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Testing…' }).getAttribute('aria-disabled')).toBe('true');
    release();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Testing…' })).toBeNull());
  });

  it('says 1 file and 1 folder, not 1 files or 1 folders', async () => {
    serve([reports({ include: ['atlas'], folders: [{ name: 'atlas', files: 1 }] })], true, { ok: true, ms: 300, tools: ['search'], folders: [{ name: 'atlas', files: 1 }], tail: '' });
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByText('Folders it may read · 1 folder, 1 file'));
    expect(await screen.findByText('1 file')).toBeTruthy();
    expect(screen.getByText(/^1 of 1 folder ticked · 1 file the AI can search/)).toBeTruthy();
  });

  it('the Command part shows the row\'s own argv', async () => {
    serve([reports()]);
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByText('Command'));
    expect(await screen.findByText('/bin/reports-mcp --root=/home/u/reports --include=atlas,pickup-v2 --max-calls=8')).toBeTruthy();
  });

  it('Edit and Save are disabled while a Test runs', async () => {
    serve([custom()]);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(http.post('*/api/ai-tools/servers/2/test', async () => { await gate; return HttpResponse.json(custom()); }));
    renderWithClient(<AiToolsPage />);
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
    renderWithClient(<AiToolsPage />);
    expect(await screen.findByText('Not starting')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('The server did not start. Check the command, then Test again.');
    expect(screen.getByText('Error: Cannot find module')).toBeTruthy();
  });

  it('off: chip, note, and its grid column is disabled but keeps the tick', async () => {
    serve([reports({ enabled: false })]);
    renderWithClient(<AiToolsPage />);
    expect(await screen.findByText('Off', { selector: '[role="status"]' })).toBeTruthy();
    expect(screen.getByText('Off: not offered to any feature, nothing is started.')).toBeTruthy();
    const box = screen.getByRole('checkbox', { name: 'Essay drafts may use Reports' }) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(true);
  });

  it('no folder ticked: amber note, and the folders part opens by itself', async () => {
    serve([reports({ include: [] })]);
    renderWithClient(<AiToolsPage />);
    expect(await screen.findByText('No folder ticked: features that use Reports will find nothing.')).toBeTruthy();
    expect(await screen.findByRole('checkbox', { name: /atlas/ })).toBeTruthy();
  });

  it('grid: Essay drafts ticked for Reports, Side chat enabled, no unshipped note; ticking sends features', async () => {
    serve([reports({ features: [] })]);
    let body: unknown;
    server.use(http.patch('*/api/ai-tools/servers/1', async ({ request }) => { body = await request.json(); return HttpResponse.json(reports()); }));
    renderWithClient(<AiToolsPage />);
    expect(await screen.findByText('Which features may use which server')).toBeTruthy();
    expect(screen.getByText('A feature only sees the servers ticked here.')).toBeTruthy();
    expect(screen.queryByText('· Not yet used by the side chat')).toBeNull();
    expect((screen.getByRole('checkbox', { name: 'Side chat may use Reports' }) as HTMLInputElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Essay drafts may use Reports' }));
    await waitFor(() => expect(body).toEqual({ features: ['essay'] }));
  });

  it('the switch patches enabled, and Remove deletes', async () => {
    serve([reports()]);
    let body: unknown; let removed = false;
    server.use(
      http.patch('*/api/ai-tools/servers/1', async ({ request }) => { body = await request.json(); return HttpResponse.json(reports({ enabled: false })); }),
      http.delete('*/api/ai-tools/servers/1', () => { removed = true; return new HttpResponse(null, { status: 204 }); }),
    );
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Reports' }));
    await waitFor(() => expect(body).toEqual({ enabled: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(removed).toBe(true));
  });

  it('the Side chat box is enabled and sends features', async () => {
    serve([reports()]);
    let body: unknown;
    server.use(http.patch('*/api/ai-tools/servers/1', async ({ request }) => { body = await request.json(); return HttpResponse.json(reports({ features: ['essay', 'chat'] })); }));
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Side chat may use Reports' }));
    await waitFor(() => expect(body).toEqual({ features: ['essay', 'chat'] }));
    expect(await screen.findByText('Saved')).toBeTruthy();
  });

  it('a tick refetches the chat', async () => {
    serve([reports()]);
    server.use(http.patch('*/api/ai-tools/servers/1', () => HttpResponse.json(reports({ features: ['essay', 'chat'] }))));
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><AiToolsPage /></QueryClientProvider>);
    qc.setQueryData(['chat', 1], { sources: [] });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Side chat may use Reports' }));
    await waitFor(() => expect(qc.getQueryState(['chat', 1])?.isInvalidated).toBe(true));
  });

  it('an added server shows the hint until ticked', async () => {
    const added = custom({ id: 5, name: 'GitHub', features: [] });
    let servers = [reports()];
    server.use(
      http.get('*/api/ai-tools', () => list(servers)),
      http.post('*/api/ai-tools/servers', () => { servers = [...servers, added]; return HttpResponse.json(added, { status: 201 }); }),
      http.patch('*/api/ai-tools/servers/5', () => { added.features = ['chat']; return HttpResponse.json(added); }),
    );
    renderWithClient(<AiToolsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add server' }));
    fireEvent.click(screen.getByRole('radio', { name: /Custom/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'GitHub' } });
    fireEvent.change(screen.getByLabelText('Command to start it'), { target: { value: 'npx -y gh-mcp' } });
    fireEvent.click(screen.getByRole('button', { name: /Test and add/ }));
    expect(await screen.findByText('GitHub was added. Tick Side chat to let the side chat use it.')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Side chat may use GitHub' }));
    await waitFor(() => expect(screen.queryByText('GitHub was added. Tick Side chat to let the side chat use it.')).toBeNull());
  });

  it('a server that is off disables its boxes and says so', async () => {
    serve([reports({ enabled: false })]);
    renderWithClient(<AiToolsPage />);
    expect(await screen.findByText('Reports is off, so its ticks are kept but not used.')).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Side chat may use Reports' }) as HTMLInputElement).disabled).toBe(true);
  });

  it('with no servers the grid says to add one', async () => {
    serve([]);
    renderWithClient(<AiToolsPage />);
    expect(await screen.findByText('Add a server above to tick it here.')).toBeTruthy();
  });
});
