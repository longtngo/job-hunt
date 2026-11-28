import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/setup';
import { noLearning, renderWithClient } from '../../test/fixtures';
import { SettingsPage } from './SettingsPage';

const realMatchMedia = window.matchMedia;
afterEach(() => { window.matchMedia = realMatchMedia; });

beforeEach(() => server.use(
  http.get('*/api/profile', () => HttpResponse.json({ preferences: {}, resumeFile: null, resumeImportedAt: null, version: 1, staleCount: 0, unscoredCount: 0, autoDismiss: { enabled: false, below: 5 } })),
  http.get('*/api/jobs', () => HttpResponse.json({ jobs: [], noProfile: false })),
  http.get('*/api/learning', () => HttpResponse.json(noLearning)),
  http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false, login: { state: 'none', at: null, readOkAt: null }, profile: null, task: null, view: 'none' } })),
));

describe('SettingsPage', () => {
  it('has a vertical tab list Profile and Integrations; Profile has no LinkedIn card; Integrations shows the page', async () => {
    renderWithClient(<SettingsPage />);
    const list = screen.getByRole('tablist');
    expect(list.getAttribute('aria-orientation')).toBe('vertical');
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Profile', 'Integrations']);
    expect(screen.getByRole('tab', { name: 'Profile' }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByLabelText('Resume file')).toBeTruthy();
    expect(screen.queryByText('LinkedIn profile')).toBeNull();
    expect(screen.queryByLabelText('LinkedIn PDF')).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Integrations' }), { button: 0 });
    expect(await screen.findByText('No integrations yet')).toBeTruthy();
    expect(screen.queryByLabelText('Resume file')).toBeNull();
  });

  it.each([[true, 'horizontal'], [false, 'vertical']])('under 640 px (%s) the tab list is %s for aria and arrow keys', (narrow, want) => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: narrow, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    renderWithClient(<SettingsPage />);
    expect(screen.getByRole('tablist').getAttribute('aria-orientation')).toBe(want);
    expect(window.matchMedia).toHaveBeenCalledWith('(max-width: 639px)');
  });
});
