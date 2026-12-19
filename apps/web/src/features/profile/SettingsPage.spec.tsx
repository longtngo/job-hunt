import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/setup';
import { noLearning, renderWithClient } from '../../test/fixtures';
import { SettingsPage } from './SettingsPage';

const realMatchMedia = window.matchMedia;
afterEach(() => { window.matchMedia = realMatchMedia; });

const applyData = (enabled: boolean) => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled, needsYou: 0 });

beforeEach(() => server.use(
  http.get('*/api/apply', () => applyData(true)),
  http.get('*/api/profile', () => HttpResponse.json({ preferences: {}, resumeFile: null, resumeImportedAt: null, version: 1, staleCount: 0, unscoredCount: 0, autoDismiss: { enabled: false, below: 5 }, apply: {}, applyStop: 'unsure', applyReviewAt: 'page', applyKeepOpenMin: 10 })),
  http.get('*/api/apply/answers', () => HttpResponse.json([])),
  http.get('*/api/jobs', () => HttpResponse.json({ jobs: [], noProfile: false })),
  http.get('*/api/learning', () => HttpResponse.json(noLearning)),
  http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false, login: { state: 'none', at: null, readOkAt: null }, profile: null, task: null, view: 'none' } })),
));

describe('SettingsPage', () => {
  it('has a vertical tab list Profile, Apply for me, Integrations, AI tools, Chat and Labs; Profile has no LinkedIn card; each tab shows its page', async () => {
    renderWithClient(<SettingsPage />);
    const list = screen.getByRole('tablist');
    expect(list.getAttribute('aria-orientation')).toBe('vertical');
    await screen.findByRole('tab', { name: 'Apply for me' });
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Profile', 'Apply for me', 'Integrations', 'AI tools', 'Chat', 'Labs']);
    expect(screen.getByRole('tab', { name: 'Profile' }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByLabelText('Resume file')).toBeTruthy();
    expect(screen.queryByText('LinkedIn profile')).toBeNull();
    expect(screen.queryByLabelText('LinkedIn PDF')).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Apply for me' }), { button: 0 });
    expect(await screen.findByRole('heading', { name: 'Before Submit' })).toBeTruthy();
    expect(screen.queryByLabelText('Resume file')).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Integrations' }), { button: 0 });
    expect(await screen.findByText('No integrations yet')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Before Submit' })).toBeNull();
  });

  it('while Apply for me is off its tab is gone, Labs is last, and a deep link to apply shows Profile', async () => {
    server.use(http.get('*/api/apply', () => applyData(false)));
    renderWithClient(<SettingsPage tab="apply" />);
    await waitFor(() => expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Profile', 'Integrations', 'AI tools', 'Chat', 'Labs']));
    expect(screen.getByRole('tab', { name: 'Profile' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('heading', { name: 'Before Submit' })).toBeNull();
  });

  it('the Labs tab shows the switch', async () => {
    renderWithClient(<SettingsPage />);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Labs' }), { button: 0 });
    expect(await screen.findByRole('switch')).toBeTruthy();
  });

  it("the App's tab choice opens Apply for me, and a tab press reports it", async () => {
    const onTab = vi.fn();
    renderWithClient(<SettingsPage tab="apply" onTab={onTab} />);
    await screen.findByRole('tab', { name: 'Apply for me' });
    expect(screen.getByRole('tab', { name: 'Apply for me' }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByRole('heading', { name: 'Before Submit' })).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Profile' }), { button: 0 });
    expect(onTab).toHaveBeenCalledWith('profile');
  });

  it.each([[true, 'horizontal'], [false, 'vertical']])('under 640 px (%s) the tab list is %s for aria and arrow keys', (narrow, want) => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: narrow, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    renderWithClient(<SettingsPage />);
    expect(screen.getByRole('tablist').getAttribute('aria-orientation')).toBe(want);
    expect(window.matchMedia).toHaveBeenCalledWith('(max-width: 639px)');
  });
});
