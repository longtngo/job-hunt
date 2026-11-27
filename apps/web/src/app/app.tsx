import { useEffect, useState } from 'react';
import { isSystemStatus, type JobSummary } from '@jh/shared';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Toaster } from '@/components/ui/sonner';
import { useJobs, useProfile } from '@/api/hooks';
import { AiPausedBanner, NoMatchBanner, NoProfileBanner } from '@/features/shell/Banners';
import { EmptyScreen, ErrorScreen, LoadingScreen } from '@/features/shell/StateScreens';
import { AddJobsDialog } from '@/features/add-jobs/AddJobsDialog';
import { EMPTY_DRAFT } from '@/features/add-jobs/HandForm';
import { SettingsPage } from '@/features/profile/SettingsPage';
import { Board } from '@/features/board/Board';
import { DetailSheet } from '@/features/detail/DetailSheet';
import { Inbox } from '@/features/inbox/Inbox';
import { TopBar } from '@/features/shell/TopBar';

type Tab = 'inbox' | 'board' | 'profile';

const matches = (j: JobSummary, q: string) => [j.company, j.title, j.url, j.location, j.workMode, j.salary, j.salaryShort, ...j.techs, ...j.via].some((s) => s?.toLowerCase().includes(q));

export function App() {
  const [tab, setTab] = useState<Tab>('inbox');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [filter, setFilter] = useState('');
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [savedId, setSavedId] = useState<number | null>(null);
  const { data, isError, refetch } = useJobs();
  const homeCity = useProfile().data?.homeCity ?? null;

  // A job saved by hand sorts last, often below the fold, and the Inbox row renders a frame after the switch from the Board: look
  // for it frame by frame, then bring it into view and focus it (focus only, so it stays new).
  useEffect(() => {
    if (savedId == null) return;
    // ponytail: a frame cap, not a timer; the row needs a frame or two once the list holds it (it is refetched before the save
    // reports), so 60 frames only runs out when a filter hides the row, and a row shown later must not take focus.
    let frame = 0, left = 60;
    const look = () => {
      const row = document.querySelector<HTMLElement>(`[role="tabpanel"][data-state="active"] article[data-job-id="${savedId}"]`);
      if (row) { row.scrollIntoView({ block: 'center' }); row.focus(); }
      if (row || !--left) return setSavedId(null);
      frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  }, [savedId]);

  const live = (data?.jobs ?? []).filter((j) => !j.archived);
  const q = filter.trim().toLowerCase();
  const shown = q ? live.filter((j) => matches(j, q)) : live;
  const isInbox = (j: JobSummary) => isSystemStatus(j.status);
  const inboxCount = live.filter(isInbox).length;
  const inboxNew = live.filter((j) => isInbox(j) && j.isNew).length;
  // As on the Board, a filter applies to the refresh notes too: only those whose job it matches. The Inbox shows its own
  // "No jobs match" when nothing in it matches.
  const notes = q ? data?.refreshDismissed?.filter((n) => shown.some((j) => j.id === n.jobId)) : data?.refreshDismissed;
  const toProfile = () => setTab('profile');

  let body: React.ReactNode;
  if (isError && !data) body = <ErrorScreen onRetry={() => refetch()} />;
  else if (!data) body = <LoadingScreen />;
  else body = (
    <>
      {data.aiPaused && <AiPausedBanner paused={data.aiPaused} />}
      {data.noProfile && <NoProfileBanner onProfile={toProfile} />}
      {!live.length ? (tab !== 'profile' && <EmptyScreen onAdd={() => setAdding(true)} onProfile={toProfile} />) : (
        <>
          {tab !== 'inbox' && !shown.length && <NoMatchBanner filter={filter.trim()} onClear={() => setFilter('')} />}
          <TabsContent value="inbox" className="min-h-0 overflow-auto"><Inbox jobs={shown} refreshDismissed={notes} filter={filter.trim()} onClearFilter={() => setFilter('')} selectedId={selectedId} onOpen={setSelectedId} onAdd={() => setAdding(true)} onBoard={() => setTab('board')} noProfile={data.noProfile} /></TabsContent>
          <TabsContent value="board" className="min-h-0 overflow-auto"><Board jobs={shown} onOpen={setSelectedId} noProfile={data.noProfile} /></TabsContent>
        </>
      )}
      <TabsContent value="profile" className="min-h-0 overflow-auto"><SettingsPage /></TabsContent>
    </>
  );

  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="h-screen gap-0">
      <TopBar inboxCount={inboxCount} inboxNew={inboxNew} filter={filter} onFilter={setFilter} onProfile={toProfile} profileOpen={tab === 'profile'} onAdd={() => setAdding(true)} />
      {body}
      {adding && (
        <AddJobsDialog draft={draft} onDraft={setDraft} homeCity={homeCity} onClose={() => setAdding(false)} onOpen={(id) => { setSelectedId(id); setAdding(false); }}
          onAdded={(id) => { setAdding(false); setTab('inbox'); if (id != null) { setDraft(EMPTY_DRAFT); setSavedId(id); } }} />
      )}
      <DetailSheet id={selectedId} onClose={() => setSelectedId(null)} onOpen={setSelectedId} />
      <Toaster />
    </Tabs>
  );
}

export default App;
