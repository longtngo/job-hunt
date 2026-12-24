import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import { server } from '../../test/setup';
import { detail, testQueryClient } from '../../test/fixtures';
import { useFollowUp } from './FollowUp';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

/** Saves "No follow-up" for job 1 with `page` on screen and focus on its first button, then runs the Undo. */
const undoWith = async (page: string) => {
  vi.mocked(toast).mockClear();
  const d = detail(1, { followUpOn: '2099-01-02' });
  let now = d;
  server.use(
    http.get('*/api/jobs/1', () => HttpResponse.json(now)),
    http.patch('*/api/jobs/1', async ({ request }) => { now = { ...now, ...(await request.json() as object) }; return HttpResponse.json(now); }),
  );
  document.body.innerHTML = page;
  const qc = testQueryClient(false);
  const { result } = renderHook(() => useFollowUp(d), { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children) });
  await act(async () => { await result.current.save(null); });
  document.querySelector<HTMLElement>('#here')!.focus();
  await act(async () => { await vi.mocked(toast).mock.calls.at(-1)![1]!.undo!.run(); });
  await waitFor(() => expect(now.followUpOn).toBe('2099-01-02'));
  await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
  return document.activeElement?.id;
};

it('Undo of a follow-up while another job is on screen leaves focus where it is', async () => {
  expect(await undoWith('<button id="here">x</button><div data-job-view="2"><div role="toolbar"><button id="bell" data-act="bell">Follow up</button></div></div>')).toBe('here');
});

it('and with a row of that job on screen, focus goes to the row', async () => {
  expect(await undoWith('<button id="here">x</button><div data-job-view="2"><button data-act="bell">Follow up</button></div><div role="tabpanel" data-state="active"><article data-job-id="1" tabindex="-1" id="row">Co1</article></div>')).toBe('row');
});
