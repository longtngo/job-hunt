import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import type { JobResumeView } from '@jh/shared';
import { server } from '../test/setup';
import { testQueryClient } from '../test/fixtures';
import { useJobUndo } from '@/features/resumes/job-source';
import { useCanUndo, useMessage } from '@/lib/messages';
import { jobResumeKey, useApproveJobResume, useCareerEdit, useCareerRead, useDeleteJobResume, useJobResume, useJobResumeAct, useJobResumes, usePatchProfile, usePutJobResume, usePutProfile, useRemoveLinkedin, useUploadLinkedin } from './hooks';

const view = (o: Partial<JobResumeView> = {}) => ({ jobId: 1, state: 'draft', review: null, ...o }) as JobResumeView;
const wrap = (qc: QueryClient) => ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
const hold = () => { let go!: () => void; const wait = new Promise<void>((r) => { go = r; }); return { wait, go: () => go() }; };

describe('job resume hooks', () => {
  it('the view and the list are read every 2 s while a resume is being made, and no longer once it is', async () => {
    let views = 0, lists = 0;
    server.use(
      http.get('*/api/resumes/jobs/1', () => HttpResponse.json(view({ state: ++views < 2 ? 'making' : 'draft' }))),
      http.get('*/api/resumes/jobs', () => HttpResponse.json([{ jobId: 1, state: ++lists < 2 ? 'making' : 'draft' }])),
    );
    renderHook(() => [useJobResume(1), useJobResumes(true)], { wrapper: wrap(testQueryClient()) });
    await waitFor(() => expect([views, lists]).toEqual([2, 2]), { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 2500));
    expect([views, lists]).toEqual([2, 2]);
  }, 10000);

  it('one write at a time per job, each body from the view as it then is; another job does not wait', async () => {
    const sent: string[] = [];
    const held = hold();
    server.use(http.put('*/api/resumes/jobs/:id', async ({ params, request }) => {
      const { updatedAt } = (await request.json()) as { updatedAt: number };
      sent.push(`${params.id as string}@${updatedAt}`);
      if (sent.length === 1) await held.wait;
      return HttpResponse.json(view({ jobId: Number(params.id), review: { updatedAt: updatedAt + 1 } as never }));
    }));
    const qc = testQueryClient();
    qc.setQueryData(jobResumeKey(1), view({ review: { updatedAt: 1 } as never }));
    qc.setQueryData(jobResumeKey(2), view({ jobId: 2, review: { updatedAt: 9 } as never }));
    const { result } = renderHook(() => [usePutJobResume(1), usePutJobResume(2)], { wrapper: wrap(qc) });
    const body = (v: JobResumeView) => ({ updatedAt: v.review!.updatedAt!, changes: [], answer: null, yes: null });
    act(() => { result.current[0].mutate(body); result.current[0].mutate(body); result.current[1].mutate(body); });
    await waitFor(() => expect(sent).toEqual(['1@1', '2@9']));
    await act(async () => held.go());
    await waitFor(() => expect(sent).toEqual(['1@1', '2@9', '1@2']));
  });

  it('a write cancels the read in flight, keeps its own answer, and has the list read again', async () => {
    const held = hold();
    let lists = 0, reads = 0;
    server.use(
      http.get('*/api/resumes/jobs/1', async () => { if (++reads === 2) await held.wait; return HttpResponse.json(view({ title: 'old' })); }),
      http.get('*/api/resumes/jobs', () => { lists++; return HttpResponse.json([]); }),
      http.post('*/api/resumes/jobs/1/keep', () => HttpResponse.json(view({ state: 'approved', title: 'new' }))),
    );
    const qc = testQueryClient();
    const { result } = renderHook(() => ({ read: useJobResume(1), list: useJobResumes(true), keep: useJobResumeAct(1, 'keep') }), { wrapper: wrap(qc) });
    await waitFor(() => expect([reads, lists]).toEqual([1, 1]));
    act(() => { void result.current.read.refetch(); });
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => { await result.current.keep.mutateAsync(); });
    await act(async () => { held.go(); await new Promise((r) => setTimeout(r, 20)); });
    expect(result.current.read.data?.title).toBe('new');
    await waitFor(() => expect(lists).toBe(2));
  });

  it('a + or a Yes writes the record and My skills, so what reads them is read again; another save does not', async () => {
    server.use(http.put('*/api/resumes/jobs/1', () => HttpResponse.json(view())));
    const qc = testQueryClient();
    const stale = () => ['career', 'skills'].map((k) => !!qc.getQueryState([k])?.isInvalidated);
    qc.setQueryData(['career'], {});
    qc.setQueryData(['skills'], {});
    const { result } = renderHook(() => usePutJobResume(1), { wrapper: wrap(qc) });
    const save = (o: object) => act(async () => { await result.current.mutateAsync(() => ({ updatedAt: 1, changes: [], answer: null, yes: null, ...o })); });
    await save({});
    expect(stale()).toEqual([false, false]);
    await save({ yes: { id: 'a', also: [] } });
    expect(stale()).toEqual([true, true]);
    qc.setQueryData(['career'], {});
    qc.setQueryData(['skills'], {});
    await save({ answer: { term: 'Go', was: null, now: { used: false } } });
    expect(stale()).toEqual([true, true]);
  });

  it('delete sends DELETE and takes the answer as the job’s view', async () => {
    server.use(http.delete('*/api/resumes/jobs/1', () => HttpResponse.json(view({ state: 'none' }))));
    const qc = testQueryClient();
    const { result } = renderHook(() => useDeleteJobResume(1), { wrapper: wrap(qc) });
    await act(async () => { await result.current.mutateAsync(undefined); });
    expect(qc.getQueryData<JobResumeView>(jobResumeKey(1))?.state).toBe('none');
  });

  it('what changes the record or the contact has the resumes read again', async () => {
    server.use(
      http.post('*/api/career/edit', () => HttpResponse.json({ view: {}, undo: [] })),
      http.post('*/api/career/read', () => HttpResponse.json({})),
      http.put('*/api/profile', () => HttpResponse.json({})),
      http.patch('*/api/profile', () => HttpResponse.json({ replaced: {} })),
      http.post('*/api/profile/linkedin', () => HttpResponse.json({})),
      http.delete('*/api/integrations/linkedin', () => HttpResponse.json({})),
    );
    const qc = testQueryClient();
    const { result } = renderHook(() => [useCareerEdit(), useCareerRead(), usePutProfile(), usePatchProfile(), useUploadLinkedin(), useRemoveLinkedin()] as const, { wrapper: wrap(qc) });
    const sends = [{}, undefined, {}, {}, new File([''], 'a.pdf'), undefined];
    const stale: boolean[] = [];
    for (const [i, write] of result.current.entries()) {
      qc.setQueryData(jobResumeKey(1), view());
      await act(async () => { await (write.mutateAsync as (v: unknown) => Promise<unknown>)(sends[i]); });
      stale.push(!!qc.getQueryState(jobResumeKey(1))?.isInvalidated);
    }
    expect(stale).toEqual([true, true, true, true, true, true]);
  });

  it.each(['reopen', 'delete', 'approve'] as const)('the Undo of "Approved." goes once the resume is %sd', async (act_) => {
    server.use(http.post('*/api/resumes/jobs/1/:act', () => HttpResponse.json(view())), http.delete('*/api/resumes/jobs/1', () => HttpResponse.json(view())));
    const qc = testQueryClient();
    qc.setQueryData(jobResumeKey(1), view({ undo: { was: 'approve', at: 1 } }));
    const { result } = renderHook(() => ({ say: useJobUndo(1), message: useMessage(), reopen: useJobResumeAct(1, 'reopen'), delete: useDeleteJobResume(1), approve: useApproveJobResume(1) }), { wrapper: wrap(qc) });
    act(() => result.current.say('Approved.', 'Approve undone.', 'No.'));
    const undo = result.current.message!.undo!;
    const can = renderHook(() => useCanUndo(undo));
    await act(async () => { await result.current[act_].mutateAsync(undefined as never); });
    expect([result.current.message, can.result.current]).toEqual([null, false]);
  });
});
