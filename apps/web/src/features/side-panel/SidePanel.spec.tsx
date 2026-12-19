import { onTestFinished } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { useEffect, useRef } from 'react';
import type { ApplyData, ApplyRunView } from '@jh/shared';
import { server } from '../../test/setup';
import { job, testQueryClient } from '../../test/fixtures';
import { SidePanel } from './SidePanel';
import { initialPanel, useSidePanel, type PanelAction, type PanelState } from './useSidePanel';

const applied = vi.hoisted(() => ({ renders: [] as { runId: number; mode: string }[] }));
vi.mock('../applying/ApplyPanel', () => ({
  ApplyPanel: (p: { runId: number; mode: string }) => { applied.renders.push({ runId: p.runId, mode: p.mode }); return <div>apply {p.runId}</div>; },
}));

const jobs = [job(1, { company: 'Acme', title: 'Backend' }), job(2, { company: 'Globex', title: 'Frontend' }), job(3, { company: 'Gone', title: 'Old', archived: true })];
const run = (id: number, jobId: number, state: ApplyRunView['state'] = 'running'): ApplyRunView => ({ id, jobId, company: `Run${id}`, title: 't', score: 7, state, reason: null, turn: null, pos: null, filled: false, line: '', startedAt: null, endedAt: null, jobBack: true });
const serve = (apply: Partial<ApplyData> = {}) => server.use(
  http.get('*/api/jobs', () => HttpResponse.json({ jobs })),
  http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled: true, ...apply })),
);

/** The real hook, seeded with `seed`, with every dispatched action recorded. */
let seen: PanelAction[] = [];
function Harness({ seed, width }: { seed: PanelState; width?: number }) {
  const panel = useSidePanel();
  const { dispatch } = panel;
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current) return;
    seeded.current = true;
    if (width) panel.setWidth(width);
    for (const t of seed.tabs) dispatch(t.kind === 'chat' ? { type: 'openChat', jobId: t.jobId } : { type: 'openRun', runId: t.runId, jobId: t.jobId });
    if (seed.active != null) dispatch({ type: 'focus', index: seed.active });
  });
  const spy = { ...panel, dispatch: (a: PanelAction) => { seen.push(a); dispatch(a); } };
  return <SidePanel panel={spy} renderChat={(id, hidden) => <div data-testid={`chat-${id}`} hidden={hidden}>chat {id}</div>} applyProps={{ onOpenJob: vi.fn(), onSettings: vi.fn() }} />;
}
const mount = (seed: PanelState, width?: number) => render(<QueryClientProvider client={testQueryClient()}><Harness seed={seed} width={width} /></QueryClientProvider>);
const tabs = (...t: PanelState['tabs']): PanelState => ({ ...initialPanel, tabs: t });
const chat = (jobId: number) => ({ kind: 'chat', jobId }) as const;
const apply = (runId: number, jobId: number) => ({ kind: 'apply', runId, jobId, mode: 'side' }) as const;
const openMenu = async () => { fireEvent.pointerDown(await screen.findByRole('button', { name: 'New tab' }), { button: 0, ctrlKey: false }); return screen.findByRole('menu'); };

beforeEach(() => { seen = []; applied.renders.length = 0; localStorage.clear(); });

describe('SidePanel', () => {
  it('renders nothing when no tab is visible', () => {
    serve();
    const { container } = mount(initialPanel);
    expect(container.innerHTML).toBe('');
  });

  it('one tab per state tab, titled by company; the active one is selected', async () => {
    serve({ now: run(7, 2) });
    mount({ ...tabs(chat(1), apply(7, 2)), active: 1 });
    const list = await screen.findByRole('tablist', { name: 'Side panel' });
    const t = within(list).getAllByRole('tab');
    await vi.waitFor(() => expect(t.map((x) => x.textContent)).toEqual(['💬 Chat: Acme', '🌐 Apply: Globex']));
    expect(t.map((x) => x.getAttribute('aria-selected'))).toEqual(['false', 'true']);
    fireEvent.click(t[0]);
    expect(seen.at(-1)).toEqual({ type: 'focus', index: 0 });
  });

  it('✕ on a tab closes that tab; ✕ on the strip closes the panel', async () => {
    serve();
    mount(tabs(chat(1), chat(2)));
    fireEvent.click(await screen.findByRole('button', { name: 'Close 💬 Chat: Globex' }));
    expect(seen.at(-1)).toEqual({ type: 'close', index: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Close the side panel' }));
    expect(seen.at(-1)).toEqual({ type: 'closeAll' });
    expect(screen.queryByRole('complementary', { name: 'Side panel' })).toBeNull();
  });

  it('amber dot only for an apply tab whose run needs you', async () => {
    serve({ now: run(7, 1, 'waiting'), queue: [run(8, 2, 'running')] });
    mount(tabs(apply(7, 1), apply(8, 2)));
    const [a, b] = await screen.findAllByRole('tab');
    await screen.findByTitle('Needs you');
    expect(within(a).queryByTitle('Needs you')).not.toBeNull();
    expect(within(b).queryByTitle('Needs you')).toBeNull();
  });

  it('chat tabs all stay in the DOM, hidden unless active; only the active apply tab mounts ApplyPanel', async () => {
    serve({ now: run(7, 1), queue: [run(8, 2)] });
    mount({ ...tabs(chat(1), apply(7, 1), apply(8, 2)), active: 1 });
    await screen.findByText('apply 7');
    expect(screen.queryByText('apply 8')).toBeNull();
    expect(applied.renders.every((r) => r.runId === 7 && r.mode === 'tab')).toBe(true);
    const wrap = () => screen.getByTestId('chat-1').closest<HTMLElement>('[role=tabpanel]')!;
    expect(wrap().hidden).toBe(true);
    fireEvent.click(screen.getAllByRole('tab')[0]);
    expect(wrap().hidden).toBe(false);
    expect(screen.queryByText('apply 7')).toBeNull();
  });

  it('⤢ only for an active apply tab, and sets it expanded', async () => {
    serve({ now: run(7, 1) });
    mount({ ...tabs(chat(2), apply(7, 1)), active: 1 });
    fireEvent.click(await screen.findByRole('button', { name: 'Expand' }));
    expect(seen.at(-1)).toEqual({ type: 'setMode', runId: 7, mode: 'expanded' });
  });

  it('no ⤢ on a chat tab', async () => {
    serve();
    mount(tabs(chat(1)));
    await screen.findByRole('tab');
    expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull();
  });

  it('＋ menu: heads with the active job; Apply for me is disabled with "no run" when the job has none', async () => {
    serve();
    mount(tabs(chat(1)));
    const menu = await openMenu();
    expect(within(menu).getByText('For Acme · Backend')).toBeTruthy();
    const item = within(menu).getByRole('menuitem', { name: /Apply for me/ });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.textContent).toContain('no run');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Side chat' }));
    expect(seen.at(-1)).toEqual({ type: 'openChat', jobId: 1 });
  });

  it('＋ menu: a confirm run in finished is an open run', async () => {
    serve({ finished: [run(9, 1, 'confirm')] });
    mount(tabs(chat(1)));
    const menu = await openMenu();
    const item = await within(menu).findByRole('menuitem', { name: /Apply for me/ });
    await vi.waitFor(() => expect(item.getAttribute('aria-disabled')).toBeNull());
    fireEvent.click(item);
    expect(seen.at(-1)).toEqual({ type: 'openRun', runId: 9, jobId: 1 });
  });

  it('tabs point at their panels and back; wrappers are presentational', async () => {
    serve();
    mount(tabs(chat(1), chat(2)));
    const t = await screen.findAllByRole('tab');
    for (const tab of t) {
      const panel = document.getElementById(tab.getAttribute('aria-controls')!)!;
      expect(panel.getAttribute('role')).toBe('tabpanel');
      expect(panel.getAttribute('aria-labelledby')).toBe(tab.id);
      expect(tab.parentElement!.getAttribute('role')).toBe('presentation');
    }
  });

  it.each([0, 1])('with an apply and a chat tab, every tab\'s aria-controls resolves (active %i)', async (active) => {
    serve({ now: run(7, 1) });
    mount({ ...tabs(apply(7, 1), chat(2)), active });
    const t = await screen.findAllByRole('tab');
    for (const tab of t) {
      const panel = document.getElementById(tab.getAttribute('aria-controls')!)!;
      expect(panel.getAttribute('aria-labelledby')).toBe(tab.id);
      expect(panel.hidden).toBe(tab.getAttribute('aria-selected') !== 'true');
    }
    expect(screen.queryByText('apply 7') !== null).toBe(active === 0);
  });

  it('＋ menu: a closed run is not an open run', async () => {
    serve({ finished: [run(9, 1, 'closed')] });
    mount(tabs(chat(1)));
    const item = await within(await openMenu()).findByRole('menuitem', { name: /Apply for me/ });
    await vi.waitFor(() => expect(screen.getByText('For Acme · Backend')).toBeTruthy());
    expect(item.getAttribute('aria-disabled')).toBe('true');
  });

  it('＋ menu: Apply for me opens the job\'s open run', async () => {
    serve({ queue: [run(9, 1, 'queued')] });
    mount(tabs(chat(1)));
    await screen.findByRole('tab');
    const menu = await openMenu();
    const item = await within(menu).findByRole('menuitem', { name: 'Apply for me' });
    await vi.waitFor(() => expect(item.getAttribute('aria-disabled')).toBeNull());
    fireEvent.click(item);
    expect(seen.at(-1)).toEqual({ type: 'openRun', runId: 9, jobId: 1 });
  });

  it('picker filters live jobs, never archived ones, and Enter / click opens a chat', async () => {
    serve();
    mount(tabs(chat(1)));
    fireEvent.click(await within(await openMenu()).findByRole('menuitem', { name: 'Side chat about…' }));
    const dlg = await screen.findByRole('dialog', { name: 'Side chat about…' });
    expect(await within(dlg).findByText('Globex')).toBeTruthy();
    expect(within(dlg).queryByText('Gone')).toBeNull();
    fireEvent.change(within(dlg).getByRole('textbox'), { target: { value: ' glob ' } });
    expect(within(dlg).queryByText('Acme')).toBeNull();
    fireEvent.keyDown(within(dlg).getByRole('textbox'), { key: 'Enter' });
    expect(seen.at(-1)).toEqual({ type: 'openChat', jobId: 2 });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('picker click opens that job', async () => {
    serve();
    mount(tabs(chat(1)));
    fireEvent.click(await within(await openMenu()).findByRole('menuitem', { name: 'Side chat about…' }));
    fireEvent.click(await screen.findByRole('button', { name: /Globex/ }));
    expect(seen.at(-1)).toEqual({ type: 'openChat', jobId: 2 });
  });

  it('the active tab is scrolled into view in the strip (an overflowing strip on a phone)', async () => {
    serve();
    const into = vi.fn();
    const had = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = into;
    onTestFinished(() => { Element.prototype.scrollIntoView = had; });
    mount(tabs(chat(1), chat(2), chat(3)));
    await screen.findByRole('tab', { name: /Chat: .*/, selected: true });
    await waitFor(() => expect(into.mock.contexts.at(-1)).toBe(screen.getByRole('tab', { selected: true })));
    fireEvent.click(screen.getAllByRole('tab')[0]);
    await waitFor(() => expect(into.mock.contexts.at(-1)).toBe(screen.getAllByRole('tab')[0]));
    expect(into).toHaveBeenLastCalledWith({ block: 'nearest', inline: 'nearest' });
  });

  it('Back to app hides the panel', async () => {
    serve();
    mount(tabs(chat(1)));
    fireEvent.click(await screen.findByRole('button', { name: 'Back to app' }));
    expect(seen.at(-1)).toEqual({ type: 'hide' });
    // The active chat is told it is hidden too: it stops polling and scrolls on reopen.
    expect((screen.getByTestId('chat-1') as HTMLElement).hidden).toBe(true);
  });

  describe('divider', () => {
    beforeEach(() => { vi.stubGlobal('innerWidth', 1600); });
    afterEach(() => vi.unstubAllGlobals());
    const sep = () => screen.findByRole('separator', { name: 'Resize the side panel' });

    it('exposes its range and width; ArrowLeft grows by 40, ArrowRight shrinks by 40', async () => {
      serve();
      mount(tabs(chat(1)));
      const s = await sep();
      expect([s.getAttribute('aria-valuemin'), s.getAttribute('aria-valuemax'), s.getAttribute('aria-valuenow')]).toEqual(['320', '900', '520']);
      fireEvent.keyDown(s, { key: 'ArrowLeft' });
      expect(s.getAttribute('aria-valuenow')).toBe('560');
      fireEvent.keyDown(s, { key: 'ArrowRight' });
      fireEvent.keyDown(s, { key: 'ArrowRight' });
      expect(s.getAttribute('aria-valuenow')).toBe('480');
      expect(localStorage.getItem('jh.sidePanelWidth')).toBe('480');
    });

    it('stays inside 320..900', async () => {
      serve();
      mount(tabs(chat(1)), 900);
      const s = await sep();
      fireEvent.keyDown(s, { key: 'ArrowLeft' });
      expect(s.getAttribute('aria-valuenow')).toBe('900');
      for (let i = 0; i < 20; i++) fireEvent.keyDown(s, { key: 'ArrowRight' });
      expect(s.getAttribute('aria-valuenow')).toBe('320');
    });

    it('a drag sets --side-panel-w while moving and commits only on pointerup', async () => {
      serve();
      mount(tabs(chat(1)));
      const s = await sep();
      const aside = screen.getByRole('complementary', { name: 'Side panel' });
      fireEvent.pointerDown(s, { clientX: 1000, pointerId: 1 });
      fireEvent.pointerMove(s, { clientX: 900, pointerId: 1, buttons: 1 });
      expect(aside.style.getPropertyValue('--side-panel-w')).toBe('620px');
      expect(s.getAttribute('aria-valuenow')).toBe('520');
      expect(localStorage.getItem('jh.sidePanelWidth')).toBeNull();
      fireEvent.pointerUp(s, { clientX: 900, pointerId: 1 });
      expect(s.getAttribute('aria-valuenow')).toBe('620');
      expect(localStorage.getItem('jh.sidePanelWidth')).toBe('620');
    });

    it('a right-button press does not start a drag', async () => {
      serve();
      mount(tabs(chat(1)));
      const s = await sep();
      fireEvent.pointerDown(s, { clientX: 1000, pointerId: 1, button: 2 });
      fireEvent.pointerMove(s, { clientX: 900, pointerId: 1, buttons: 2 });
      expect(screen.getByRole('complementary', { name: 'Side panel' }).style.getPropertyValue('--side-panel-w')).toBe('520px');
    });

    it('a move with no button held ends the drag (its pointerup was lost)', async () => {
      serve();
      mount(tabs(chat(1)));
      const s = await sep();
      const aside = screen.getByRole('complementary', { name: 'Side panel' });
      fireEvent.pointerDown(s, { clientX: 1000, pointerId: 1 });
      fireEvent.pointerMove(s, { clientX: 900, pointerId: 1, buttons: 1 });
      fireEvent.pointerMove(s, { clientX: 800, pointerId: 1, buttons: 0 });
      expect(aside.style.getPropertyValue('--side-panel-w')).toBe('620px');
      expect(localStorage.getItem('jh.sidePanelWidth')).toBe('620');
      fireEvent.pointerMove(s, { clientX: 700, pointerId: 1, buttons: 0 });
      expect(aside.style.getPropertyValue('--side-panel-w')).toBe('620px');
    });

    it('a pointermove without a pointerdown changes nothing', async () => {
      serve();
      mount(tabs(chat(1)));
      const s = await sep();
      fireEvent.pointerMove(s, { clientX: 100, pointerId: 1 });
      expect(screen.getByRole('complementary', { name: 'Side panel' }).style.getPropertyValue('--side-panel-w')).toBe('520px');
      fireEvent.pointerUp(s, { clientX: 100, pointerId: 1 });
      expect(s.getAttribute('aria-valuenow')).toBe('520');
      expect(localStorage.getItem('jh.sidePanelWidth')).toBeNull();
    });

    it('a click on the divider without a move writes nothing', async () => {
      serve();
      mount(tabs(chat(1)));
      const s = await sep();
      fireEvent.pointerDown(s, { clientX: 500, pointerId: 1 });
      fireEvent.pointerUp(s, { clientX: 500, pointerId: 1 });
      expect(localStorage.getItem('jh.sidePanelWidth')).toBeNull();
    });

    it('other keys are left alone', async () => {
      serve();
      mount(tabs(chat(1)));
      const s = await sep();
      expect(fireEvent.keyDown(s, { key: 'Tab' })).toBe(true);
      expect(fireEvent.keyDown(s, { key: 'ArrowLeft' })).toBe(false);
    });
  });

  describe('while Apply for me is off', () => {
    it('on, the ＋ menu offers Apply for me and every apply tab is drawn', async () => {
      serve({ now: run(7, 2), finished: [run(9, 1, 'confirm')] });
      mount({ ...tabs(chat(1), apply(7, 2), apply(9, 1)), active: 1 });
      await vi.waitFor(() => expect(screen.getAllByRole('tab').map((x) => x.textContent)).toEqual(['💬 Chat: Acme', '🌐 Apply: Globex', '🌐 Apply: Acme']));
      expect(await screen.findByText('apply 7')).toBeTruthy();
      const menu = await openMenu();
      expect(within(menu).getByRole('menuitem', { name: /Apply for me/ })).toBeTruthy();
    });

    it('the ＋ menu has no Apply for me', async () => {
      serve({ enabled: false });
      mount(tabs(chat(1)));
      await vi.waitFor(async () => {
        const menu = await openMenu();
        expect(within(menu).queryByRole('menuitem', { name: /Apply for me/ })).toBeNull();
        expect(within(menu).getByRole('menuitem', { name: 'Side chat' })).toBeTruthy();
      });
    });

    it('a hidden apply run active beside a chat: the chat tab is selected and its body shows before any click', async () => {
      serve({ enabled: false });
      mount({ ...tabs(chat(1), apply(7, 2)), active: 1 });
      const t = await screen.findByRole('tab', { name: '💬 Chat: Acme' });
      await vi.waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(1));
      expect(t.getAttribute('aria-selected')).toBe('true');
      expect((screen.getByTestId('chat-1') as HTMLElement).closest('[role="tabpanel"]')?.hasAttribute('hidden')).toBe(false);
    });

    it('a hidden apply run active beside two chats: the last shown chat is the one selected', async () => {
      serve({ enabled: false });
      mount({ ...tabs(chat(1), apply(7, 2), chat(3)), active: 1 });
      await vi.waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(2));
      expect(screen.getByRole('tab', { name: /Chat: .*/, selected: true }).textContent).toBe(screen.getAllByRole('tab')[1].textContent);
      expect((screen.getByTestId('chat-3') as HTMLElement).hidden).toBe(false);
      expect((screen.getByTestId('chat-1') as HTMLElement).hidden).toBe(true);
    });

    it('an apply tab is drawn only for a run at "Did it go through?": no tab, no panel for the others, one Expand', async () => {
      serve({ enabled: false, finished: [run(9, 1, 'confirm')] });
      mount({ ...tabs(chat(1), apply(7, 2), apply(9, 1)), active: 1 });
      await vi.waitFor(() => expect(screen.getAllByRole('tab').map((x) => x.textContent)).toEqual(['💬 Chat: Acme', '🌐 Apply: Acme']));
      expect(screen.queryByText('apply 7')).toBeNull();
      // The hidden run was active: the last shown tab (the confirm run) stands in, as the address names it.
      expect(await screen.findByText('apply 9')).toBeTruthy();
      expect(screen.getByRole('tab', { name: '🌐 Apply: Acme', selected: true })).toBeTruthy();
      expect(screen.getAllByRole('button', { name: 'Expand' })).toHaveLength(1); // the confirm run's only
    });
  });
});
