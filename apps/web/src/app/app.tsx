import { useEffect, useRef, useState } from 'react';
import { awayApplying, isSystemStatus, type JobSummary } from '@jh/shared';
import { ThemeProvider } from 'next-themes';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Toaster } from '@/components/ui/sonner';
import { cn } from '@/lib/utils';
import { useAiAuth, useApply, useBrowser, useFinishSetup, useHealth, useJobs, useProfile, useSearches, useSetup } from '@/api/hooks';
import { AiPausedBanner, BrowserBanner, NoMatchBanner, NoProfileBanner, SetupDoneBanner, SignedOutBanner } from '@/features/shell/Banners';
import { FirstRun } from '@/features/firstrun/FirstRun';
import { EmptyScreen, ErrorScreen, LoadingScreen } from '@/features/shell/StateScreens';
import { AddJobsDialog } from '@/features/add-jobs/AddJobsDialog';
import { EMPTY_DRAFT } from '@/features/add-jobs/HandForm';
import { SettingsPage, type SettingsTab } from '@/features/profile/SettingsPage';
import { ApplyingPage } from '@/features/applying/ApplyingPage';
import { matches } from '@/lib/match';
import { ApplyPanel } from '@/features/applying/ApplyPanel';
import { SidePanel } from '@/features/side-panel/SidePanel';
import { useSidePanel, visible } from '@/features/side-panel/useSidePanel';
import { SideChat } from '@/features/chat/SideChat';
import { Board } from '@/features/board/Board';
import { DetailSheet } from '@/features/detail/DetailSheet';
import { Inbox } from '@/features/inbox/Inbox';
import { ActivityPage } from '@/features/activity/ActivityPage';
import { DEFAULT_FILTERS } from '@/features/activity/logic';
import { SearchesPage } from '@/features/searches/SearchesPage';
import { TopBar } from '@/features/shell/TopBar';

type Tab = 'inbox' | 'applying' | 'board' | 'searches' | 'activity' | 'profile';

export function App() {
  // Desktop app (the health answer has a `shell` key): the setup page, and the sign-in and browser banners. Off it none of this shows.
  // Until health has answered (or failed, which reads as not the desktop app, as before the shell existed) nothing of the app is drawn.
  const health = useHealth();
  const shell = !!health.data?.shell;
  const signedOut = useAiAuth(shell).data?.loggedIn === false;
  const browser = useBrowser(shell).data;
  // Desktop app: set once the setup page's Go to Inbox is pressed. From then on a missing sign-in or browser is a banner, not the setup page.
  // The API keeps it; until it has answered neither the setup page nor the app is drawn. A failed ask shows the setup page.
  const setup = useSetup(shell);
  const finishSetup = useFinishSetup();
  const [welcome, setWelcome] = useState(false);
  const firstRun = shell && !setup.isPending && setup.data?.done !== true;
  const settingUp = health.isPending || (shell && setup.isPending);
  const [tab, setTab] = useState<Tab>('inbox');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [filter, setFilter] = useState('');
  // Held here so the filters survive switching tabs and go on reload.
  const [activity, setActivity] = useState(DEFAULT_FILTERS);
  const [adding, setAdding] = useState(false);
  // A ref: typing in the hand form must not render the App and its list (AddJobsDialog holds the draft it shows).
  const draft = useRef(EMPTY_DRAFT);
  const [savedId, setSavedId] = useState<number | null>(null);
  const { data, isError, refetch } = useJobs();
  const apply = useApply().data;
  // The side panel's tabs (Apply runs and side chats); an expanded or floating run is a tab that is out of the strip.
  const panel = useSidePanel();
  const { state, dispatch } = panel;
  const openRun = (runId: number, jobId: number) => dispatch({ type: 'openRun', runId, jobId });
  const openChat = (jobId: number) => dispatch({ type: 'openChat', jobId });
  const expanded = state.tabs.some((t) => t.kind === 'apply' && t.mode === 'expanded');
  const shownSide = state.open && visible(state).length > 0;
  const profile = useProfile().data;
  const homeCity = profile?.homeCity ?? null;
  const profileName = profile?.name ?? null; // older answers carry no name
  const searching = !!useSearches().data?.searches?.some((s) => s.running);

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

  // Settings opens on Profile each time you come to it, as when it was remounted per visit.
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('profile');
  const [addSource, setAddSource] = useState(false);
  useEffect(() => { if (tab !== 'profile') setSettingsTab('profile'); }, [tab]);
  // A pending "Add a source…" dies with the visit: leaving AI tools (or Settings) before it opened must not reopen the form later.
  useEffect(() => { if (tab !== 'profile' || settingsTab !== 'ai-tools') setAddSource(false); }, [tab, settingsTab]);
  // See what the scorer learned: the Profile's learning section, once the panel has gone (its focus trap would take focus back, and
  // its close hands focus out) and the section is drawn. Measured: the panel goes 230-260 ms after the press; past 2 s the user has
  // moved on, and focus must not jump later.
  const [toLearning, setToLearning] = useState(false);
  useEffect(() => {
    if (!toLearning) return;
    let frame = 0;
    const until = performance.now() + 2000;
    const look = () => {
      const h = document.querySelector('[role="dialog"]') ? null : document.querySelector<HTMLElement>('#learning h2');
      if (h) { h.scrollIntoView({ block: 'start' }); h.focus({ preventScroll: true }); }
      if (h || performance.now() > until) return setToLearning(false);
      frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  }, [toLearning]);

  const live = (data?.jobs ?? []).filter((j) => !j.archived);
  const q = filter.trim().toLowerCase();
  const shown = q ? live.filter((j) => matches(j, q)) : live;
  // A job the agent holds (queued through confirm, not stopped) has left the Inbox for the Applying tab.
  const isInbox = (j: JobSummary) => isSystemStatus(j.status) && !awayApplying(j);
  const inboxCount = live.filter(isInbox).length;
  const inboxNew = live.filter((j) => isInbox(j) && j.isNew).length;
  const toProfile = () => setTab('profile');
  // Below 900 px the panel replaces the app, so a link that navigates it floats the panel to show the destination.
  const floatBelow900 = () => {
    if (!window.matchMedia('(max-width: 900px)').matches) return;
    // The expanded run fills the phone and is no visible tab: it floats first; else the active apply tab; else the panel hides.
    const a = state.tabs.find((t) => t.kind === 'apply' && t.mode === 'expanded') ?? (state.active != null ? state.tabs[state.active] : undefined);
    if (a?.kind === 'apply') dispatch({ type: 'setMode', runId: a.runId, mode: 'floating' });
    // A chat tab left visible by the float would keep the panel open over the page just chosen: hide it too (the dock reopens it).
    dispatch({ type: 'hide' });
  };
  const openAiTools = () => { setTab('profile'); setSettingsTab('ai-tools'); floatBelow900(); };
  const applyProps = { onOpenJob: setSelectedId, onSettings: () => { setTab('profile'); setSettingsTab('apply'); floatBelow900(); }, onProfile: () => { setTab('profile'); setSettingsTab('profile'); floatBelow900(); }, onApplying: () => { setTab('applying'); floatBelow900(); } };

  let body: React.ReactNode;
  if (isError && !data) body = <ErrorScreen onRetry={() => refetch()} />;
  else if (!data) body = <LoadingScreen />;
  else body = (
    <>
      {shell && welcome && <SetupDoneBanner />}
      {signedOut && <SignedOutBanner />}
      {browser && !browser.installed && <BrowserBanner b={browser} />}
      {data.aiPaused && !(signedOut && data.aiPaused.kind === 'ai_auth') && <AiPausedBanner paused={data.aiPaused} />}
      {data.noProfile && <NoProfileBanner onProfile={toProfile} />}
      {!live.length ? ((tab === 'inbox' || tab === 'board') && <EmptyScreen onAdd={() => setAdding(true)} onProfile={toProfile} />) : (
        <>
          {(tab === 'board' || tab === 'profile') && !shown.length && <NoMatchBanner filter={filter.trim()} onClear={() => setFilter('')} />}
          <TabsContent value="inbox" className="min-h-0 overflow-auto"><Inbox jobs={shown} rejected={data.rejected.filter((e) => shown.some((j) => j.id === e.jobId))} line={data.line} filter={filter.trim()} onClearFilter={() => setFilter('')} selectedId={selectedId} onOpen={setSelectedId} onAdd={() => setAdding(true)} onBoard={() => setTab('board')} noProfile={data.noProfile} onOpenRun={openRun} onChat={openChat} /></TabsContent>
          <TabsContent value="board" className="min-h-0 overflow-auto"><Board jobs={shown} onOpen={setSelectedId} onChat={openChat} noProfile={data.noProfile} /></TabsContent>
        </>
      )}
      <TabsContent value="searches" className="min-h-0 overflow-auto"><SearchesPage onOpen={setSelectedId} /></TabsContent>
      {/* The Applying tab keeps its own page (finished runs, its empty state) with no live jobs left, as Profile does. */}
      <TabsContent value="applying" className="min-h-0 overflow-auto"><ApplyingPage onOpenRun={openRun} onOpenJob={setSelectedId} onInbox={() => setTab('inbox')} /></TabsContent>
      <TabsContent value="activity" className="min-h-0 overflow-auto"><ActivityPage filters={activity} onFilters={setActivity} onOpen={setSelectedId} onAdd={() => setAdding(true)} /></TabsContent>
      <TabsContent value="profile" className="min-h-0 overflow-auto"><SettingsPage tab={settingsTab} onTab={setSettingsTab} addSource={addSource} onAddSourceDone={() => setAddSource(false)} /></TabsContent>
    </>
  );

  // scriptProps type=application/json: React 19 warns about a script element it will not run, and next-themes' never runs on the client.
  return (
    <ThemeProvider attribute="class" scriptProps={{ type: 'application/json' }} defaultTheme="system" enableSystem disableTransitionOnChange>
      {settingUp ? <LoadingScreen /> : firstRun ? <FirstRun onDone={() => { finishSetup(); setWelcome(true); }} /> : (
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="h-screen gap-0">
        {/* As v3: the side panel sits beside the app (which it replaces below 900 px, so See the Applying tab floats it there), the
            expanded run screen replaces it. */}
        <div className="flex min-h-0 flex-1">
          <div className={cn('flex min-w-0 flex-1 flex-col', expanded ? 'hidden' : shownSide && 'max-[900px]:hidden')}>
            <TopBar inboxCount={inboxCount} inboxNew={inboxNew} applying={(apply?.now ? 1 : 0) + (apply?.queue.length ?? 0)} needsYou={apply?.needsYou ?? 0} filter={filter} onFilter={setFilter} onProfile={() => { setTab('profile'); setSettingsTab('profile'); }} onIntegrations={() => { setTab('profile'); setSettingsTab('integrations'); }} name={profileName} profileOpen={tab === 'profile'} onAdd={() => setAdding(true)} searching={searching} filterShown={tab !== 'searches' && tab !== 'activity'} />
            {body}
          </div>
          {state.tabs.map((t, i) => t.kind === 'apply' && t.mode !== 'side' && <ApplyPanel key={t.runId} {...applyProps} runId={t.runId} mode={t.mode} onMode={(m) => m !== 'tab' && dispatch({ type: 'setMode', runId: t.runId, mode: m })} onClose={() => dispatch({ type: 'close', index: i })} />)}
          <SidePanel panel={panel} expanded={expanded} applyProps={applyProps} renderChat={(jobId, hidden) => <SideChat jobId={jobId} hidden={hidden} onAddSource={() => { openAiTools(); setAddSource(true); }} onManageSources={openAiTools} />} />
        </div>
        {adding && (
          <AddJobsDialog draft={draft.current} onDraft={(d) => { draft.current = d; }} homeCity={homeCity} onClose={() => setAdding(false)} onOpen={(id) => { setSelectedId(id); setAdding(false); }}
            onAdded={(id) => { setAdding(false); setTab('inbox'); if (id != null) { draft.current = EMPTY_DRAFT; setSavedId(id); } }} />
        )}
        <DetailSheet id={selectedId} onClose={() => setSelectedId(null)} onOpen={setSelectedId} onOpenRun={openRun} onChat={openChat} onLearned={() => { setSelectedId(null); setTab('profile'); setSettingsTab('profile'); setToLearning(true); }} />
        <Toaster />
      </Tabs>
      )}
    </ThemeProvider>
  );
}

export default App;
