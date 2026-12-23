import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { localDay } from '@jh/shared';
import { ThemeProvider } from 'next-themes';
import { toast } from 'sonner';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Toaster } from '@/components/ui/sonner';
import { cn } from '@/lib/utils';
import { notFound } from '@/api/client';
import { useAiAuth, useApply, useApplyEnabled, useApplyRun, useRunShown, useBrowser, useFinishSetup, useFollowJobs, useHealth, useJobs, useWakeRefetch, useProfile, useSearches, useSetup } from '@/api/hooks';
import { AiPausedBanner, BrowserBanner, NoProfileBanner, SetupDoneBanner, SignedOutBanner } from '@/features/shell/Banners';
import { FirstRun } from '@/features/firstrun/FirstRun';
import { EmptyScreen, ErrorScreen, LoadingScreen } from '@/features/shell/StateScreens';
import { AddJobsDialog } from '@/features/add-jobs/AddJobsDialog';
import { EMPTY_DRAFT } from '@/features/add-jobs/HandForm';
import { SettingsPage, type SettingsTab } from '@/features/profile/SettingsPage';
import { useWakeToasts } from './useWakeToasts';
import { anchorList, formatPlace, parsePlace, replaces, type Place, type Tab } from './place';
import { ApplyingPage } from '@/features/applying/ApplyingPage';
import { matches } from '@/lib/match';
import { afterGone, focusLost, focusRest } from '@/lib/return-focus';
import { ApplyPanel } from '@/features/applying/ApplyPanel';
import { SidePanel } from '@/features/side-panel/SidePanel';
import { sidePanelReducer, useSidePanel, visible, type PanelAction, type PanelState, type PanelTab } from '@/features/side-panel/useSidePanel';
import { SideChat } from '@/features/chat/SideChat';
import { Board } from '@/features/board/Board';
import { DetailSheet } from '@/features/detail/DetailSheet';
import { Inbox } from '@/features/inbox/Inbox';
import { ActivityPage } from '@/features/activity/ActivityPage';
import { DEFAULT_FILTERS } from '@/features/activity/logic';
import { SearchesPage } from '@/features/searches/SearchesPage';
import { TopBar } from '@/features/shell/TopBar';
import { BottomNav, PAGE_NAMES } from '@/features/shell/BottomNav';
import { matchCount, SearchResults } from '@/features/shell/SearchResults';
import { inboxLists, type ListId, type PlaceContext } from '@/lib/lists';
import { useCompact } from '@/lib/use-compact';

const ABOVE_NAV = { bottom: '4rem' };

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
  // The place the page was opened at (the URL's query string), read once: the first render already shows it.
  const [linked] = useState(() => parsePlace(window.location.search, window.location.hash));
  const [tab, setTab] = useState<Tab>(linked.tab);
  const [selectedId, setSelectedId] = useState<number | null>(linked.job);
  // The Inbox list, named in the URL while the Inbox shows.
  const [list, setList] = useState<ListId>(linked.list ?? anchorList(window.location.hash) ?? 'decide');
  // The search text, and (phone layout) whether its box was opened. Neither is in the URL.
  const [filter, setFilter] = useState('');
  const [finding, setFinding] = useState(false);
  const closeSearch = () => { setFilter(''); setFinding(false); };
  // The user going to a page: its content shows, so the search closes.
  const go = (t: Tab) => { closeSearch(); setTab(t); };
  const compact = useCompact();
  // Held here so the filters survive switching tabs and go on reload.
  const [activity, setActivity] = useState(DEFAULT_FILTERS);
  const [adding, setAdding] = useState(false);
  // A ref: typing in the hand form must not render the App and its list (AddJobsDialog holds the draft it shows).
  const draft = useRef(EMPTY_DRAFT);
  const [savedId, setSavedId] = useState<number | null>(null);
  const { data, dataUpdatedAt, isError, refetch } = useJobs();
  useWakeToasts(data?.jobs); // once here: useJobs has other callers
  useFollowJobs(data?.jobs); // likewise
  useWakeRefetch(data?.jobs, dataUpdatedAt, data?.now); // likewise
  // Nothing of a hidden place is judged until the read has data: a slow or failed read keeps the link as it is.
  const apply = useApply().data;
  const applyOn = useApplyEnabled();
  const runShown = useRunShown();
  // While off, a run at "Did it go through?" keeps the Applying tab until answered.
  const confirms = apply?.finished.filter((r) => r.state === 'confirm').length ?? 0;
  // Unknown (loading, or the first read failed) is not off for a link to the tab: it keeps its button and address until the read says off.
  const showApplying = applyOn || confirms > 0 || (!apply && tab === 'applying');
  // Off, the page lists only the runs at "Did it go through?": the badge counts those, and answering the last one leaves the tab.
  useEffect(() => { if (apply && !showApplying && tab === 'applying') setTab('inbox'); }, [apply, showApplying, tab]);
  // While off, the Applying tab (unless a run is at "Did it go through?") and a run that is not shown fall back in the URL (by replace);
  // judged once the read has data. The Apply section is cleaned in state, just below.
  const fallback = (p: Place): Place => (!apply ? p : { ...p, tab: p.tab === 'applying' && !showApplying ? 'inbox' : p.tab, run: p.run !== null && runShown(p.run) ? p.run : null });
  // The side panel's tabs (Apply runs and side chats); an expanded or floating run is a tab that is out of the strip.
  const panel = useSidePanel(linked.chat);
  const { state, dispatch } = panel;
  // A run link still loading (from the URL, where a chat link already won over it, or a Back/Forward): the panel is hidden meanwhile and the URL names the run. `wasOpen`: the panel
  // was open before the link hid it, so a failed link shows it again.
  const [linkRun, setLinkRun] = useState<{ id: number; wasOpen: boolean } | null>(() => (linked.run === null ? null : { id: linked.run, wasOpen: false }));
  // Every panel action the user takes cancels a pending run link (last intent wins); only the link loader and its failure use the raw dispatch.
  const userDispatch = (a: PanelAction) => { setLinkRun(null); dispatch(a); };
  // What opened the side panel, for when it closes.
  const sideOpener = useRef<HTMLElement | null>(null);
  const openSide = (a: PanelAction) => { sideOpener.current = document.activeElement as HTMLElement | null; userDispatch(a); };
  const openRun = (runId: number, jobId: number) => openSide({ type: 'openRun', runId, jobId });
  const openChat = (jobId: number) => openSide({ type: 'openChat', jobId });
  const expanded = state.tabs.some((t) => t.kind === 'apply' && t.mode === 'expanded' && runShown(t.runId));
  const shownSide = state.open && visible(state).some((i) => { const t = state.tabs[i]; return t.kind === 'chat' || runShown(t.runId); });
  // The side panel going (closed, or hidden by Back to app) takes the focus inside it: back to what opened it, else the resting place.
  const wasSide = useRef(shownSide);
  useEffect(() => {
    const was = wasSide.current;
    wasSide.current = shownSide;
    if (!was || shownSide) return;
    const gone = () => { const a = document.activeElement; return focusLost(null) || !!a?.closest('aside[hidden]'); };
    afterGone(() => true, () => {
      (document.activeElement as HTMLElement | null)?.blur();
      sideOpener.current?.focus();
      if (focusLost(null)) focusRest();
    }, () => false, gone);
  }, [shownSide]);
  const profile = useProfile().data;
  const homeCity = profile?.homeCity ?? null;
  const profileName = profile?.name ?? null; // older answers carry no name
  const searching = !!useSearches().data?.searches?.some((s) => s.running);

  // A job saved by hand sorts last, often below the fold, and the Inbox row renders a frame after the switch from the Board: look
  // for it frame by frame, then bring it into view and focus it (focus only, so it stays new).
  useEffect(() => {
    if (savedId == null) return;
    // ponytail: a frame cap, not a timer; the row needs a frame or two once the list holds it (it is refetched before the save
    // reports), so 60 frames only runs out when the list leaves the row out, and a row shown later must not take focus.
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
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(linked.section ?? 'profile');
  const [addSource, setAddSource] = useState(false);
  useEffect(() => { if (tab !== 'profile') setSettingsTab('profile'); }, [tab]);
  useEffect(() => { if (apply && !applyOn && settingsTab === 'apply') setSettingsTab('profile'); }, [apply, applyOn, settingsTab]);
  // Off, every run tab the switch hid (side, floating or expanded) is closed, not kept for when it comes back on. Closing it moves the
  // active tab on and hides a panel left with none, as for any closed tab.
  useEffect(() => {
    const i = !apply ? -1 : state.tabs.findIndex((t) => t.kind === 'apply' && !runShown(t.runId));
    if (i >= 0) dispatch({ type: 'close', index: i });
  });
  // Where the user is, as the URL names it. A hidden panel names nothing; an open panel's active tab (the reducer keeps it a visible one) is the chat or run shown.
  // A pending run link wins (the panel is hidden meanwhile), so the URL and the screen name the same panel item.
  // While off, a hidden run tab the panel is still on is stood in for by the last shown tab (as the reducer's close moves on to) (it is closed next render), so the address goes
  // from the run straight to what the screen shows: one replace.
  const standIn = (s: PanelState) => { const i = s.active; const ok = (j: number) => { const t = s.tabs[j]; return t.kind === 'chat' || runShown(t.runId); }; return i === null || ok(i) || !apply ? i : (visible(s).filter(ok).at(-1) ?? null); };
  const rawOf = (s: PanelState, link: { id: number } | null): Place => {
    const at = s.open ? standIn(s) : null;
    const item = at !== null ? s.tabs[at] : undefined;
    return { tab, section: settingsTab, ...(tab === 'inbox' && list !== 'decide' && { list }), job: selectedId, chat: link ? null : item?.kind === 'chat' ? item.jobId : null, run: link?.id ?? (item?.kind === 'apply' ? item.runId : null) };
  };
  const placeOf = (s: PanelState, link: { id: number } | null) => fallback(rawOf(s, link));
  const search = formatPlace(placeOf(state, linkRun));
  // Bumped by every Back/Forward: one onto a hidden place changes no state the address shows, and the address still has to be cleaned.
  const [popped, setPopped] = useState(0);
  // An old section anchor is used once, on whatever page it shows up: left in the address, a later reload would jump back to its list.
  useEffect(() => {
    const take = () => {
      const named = anchorList(window.location.hash);
      if (!named) return;
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      setList(named);
    };
    // The one the page was opened with already chose its list (an address that names a list wins over it).
    if (anchorList(window.location.hash)) window.history.replaceState(null, '', window.location.pathname + window.location.search);
    window.addEventListener('hashchange', take);
    return () => window.removeEventListener('hashchange', take);
  }, []);
  // State -> URL, the only history writer. Equal to what the address already shows (Back/Forward, a load, a #hash entry): nothing to write.
  useEffect(() => {
    // (A lone `?` already reads as '' in window.location.search, so there is nothing to normalise.)
    if (search === window.location.search) return;
    // The canonical form of `place` is `search`, so parsing it gives `place` back.
    // An address that falls back (a hidden tab or run while off) is replaced: it was never a place to go Back to.
    const now = parsePlace(window.location.search);
    const write = formatPlace(fallback(now)) !== formatPlace(now) || replaces(now, parsePlace(search)) ? 'replaceState' : 'pushState';
    try { window.history[write](null, '', `${search || window.location.origin + window.location.pathname}${window.location.hash}`); } catch { /* Safari's push limit: the screen is right, the next change retries */ }
  }, [search, popped]);
  // URL -> state, for Back/Forward. It sets what the URL names, so the effect above finds nothing to write.
  // Every panel branch sets linkRun, so a link left over from an earlier place cannot come back.
  const applyPlace = (p: Place) => {
    // Back to another page shows that page; Back closing a job opened from the results leaves them up.
    if (p.tab !== tab) closeSearch();
    setTab(p.tab); setSettingsTab(p.section ?? 'profile'); if (p.tab === 'inbox') setList(p.list ?? 'decide'); setSelectedId(p.job); setPopped((n) => n + 1);
    const inPanel = state.tabs.find((t): t is Extract<PanelTab, { kind: 'apply' }> => t.kind === 'apply' && t.runId === p.run);
    if (p.chat !== null) { setLinkRun(null); dispatch({ type: 'openChat', jobId: p.chat }); }
    // Off, a run that is not shown is no place to go: the panel stays as it is and the address is replaced by the one shown (no link to wait for).
    else if (p.run !== null && apply && !runShown(p.run)) setLinkRun(null);
    else if (inPanel) { setLinkRun(null); dispatch({ type: 'openRun', runId: inPanel.runId, jobId: inPanel.jobId }); }
    else if (p.run !== null) { setLinkRun({ id: p.run, wasOpen: linkRun ? linkRun.wasOpen : state.open }); dispatch({ type: 'hide' }); }
    else { setLinkRun(null); dispatch({ type: 'hide' }); }
  };
  // Re-added every render, so it always calls the latest applyPlace.
  useEffect(() => {
    const onPop = () => applyPlace(parsePlace(window.location.search));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  });
  // The pending run link: open the run once it loads (unless Back/Forward has moved the URL off it); on any failure drop the link, show the
  // panel again if it was open, and replace the URL with the place now shown (a push would add an entry for a link that never opened).
  const linkQ = useApplyRun(linkRun?.id ?? null);
  useEffect(() => {
    if (!linkRun || !apply) return;
    if (!runShown(linkRun.id)) {
      // Off: a link to a run that is not shown opens nothing (no hidden tab); the address already reads the fallback, by replace.
      setLinkRun(null);
      if (linkRun.wasOpen) dispatch({ type: 'show' });
    } else if (linkQ.data) {
      if (parsePlace(window.location.search).run !== linkRun.id) return;
      dispatch({ type: 'openRun', runId: linkRun.id, jobId: linkQ.data.jobId });
      setLinkRun(null);
    } else if (linkQ.isError) {
      setLinkRun(null);
      if (linkRun.wasOpen) dispatch({ type: 'show' });
      const next = linkRun.wasOpen ? sidePanelReducer(state, { type: 'show' }) : state;
      try { window.history.replaceState(null, '', `${formatPlace(placeOf(next, null)) || window.location.origin + window.location.pathname}${window.location.hash}`); } catch { /* the screen is right, the next change retries */ }
      toast.error(notFound(linkQ.error) ? "The apply run in this link isn't here any more" : "Couldn't load the apply run");
    }
  });
  // A pending "Add a source…" dies with the visit: leaving AI tools (or Settings) before it opened must not reopen the form later.
  useEffect(() => { if (tab !== 'profile' || settingsTab !== 'ai-tools') setAddSource(false); }, [tab, settingsTab]);
  // See what the scorer learned: the Profile's learning section, once the panel has gone (its focus trap would take focus back, and
  // its close hands focus out) and the section is drawn. Measured: the panel goes 230-260 ms after the press; past 2 s the user has
  // moved on, and focus must not jump later.
  const [toLearning, setToLearning] = useState<string | null>(null);
  useEffect(() => {
    if (!toLearning) return;
    let frame = 0;
    const until = performance.now() + 2000;
    const look = () => {
      const h = document.querySelector('[role="dialog"]') ? null : document.querySelector<HTMLElement>(toLearning);
      if (h) {
        const row = toLearning.startsWith('#rule-');
        h.scrollIntoView({ block: row ? 'center' : 'start' });
        h.focus({ preventScroll: true });
        if (row) { h.setAttribute('data-flash', ''); setTimeout(() => h.removeAttribute('data-flash'), 1600); }
      }
      if (h || performance.now() > until) return setToLearning(null);
      frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  }, [toLearning]);

  const live = useMemo(() => (data?.jobs ?? []).filter((j) => !j.archived), [data]);
  // Kept while the list is: the Inbox's own memos and rows hang on them.
  const rejected = useMemo(() => (data?.rejected ?? []).filter((e) => live.some((j) => j.id === e.jobId)), [data, live]);
  const duplicates = useMemo(() => (data?.duplicates ?? []).filter((e) => live.some((j) => j.id === e.jobId)), [data, live]);
  const q = filter.trim();
  const hits = q ? live.filter((j) => matches(j, q.toLowerCase())) : [];
  const placeCtx: PlaceContext = { today: localDay(), rejected: data?.rejected ?? [], duplicates: data?.duplicates };
  // The Inbox counts what waits on the user: To decide plus Follow up, a job in both counted once. From the lists themselves.
  const { decide: toDecide, follow } = inboxLists(live, placeCtx);
  const inboxCount = new Set([...toDecide, ...follow]).size;
  const inboxNew = toDecide.filter((j) => j.isNew).length;
  // The box (on a phone it closes, and its icon) takes the focus the results had.
  const clearFromResults = () => { flushSync(closeSearch); document.querySelector<HTMLElement>('[data-search]')?.focus(); };
  const toProfile = () => go('profile');
  // Below 900 px the panel replaces the app, so a link that navigates it floats the panel to show the destination.
  const floatBelow900 = () => {
    if (!window.matchMedia('(max-width: 900px)').matches) return;
    // The expanded run fills the phone and is no visible tab: it floats first; else the active apply tab; else the panel hides.
    const a = state.tabs.find((t) => t.kind === 'apply' && t.mode === 'expanded') ?? (state.active != null ? state.tabs[state.active] : undefined);
    if (a?.kind === 'apply') userDispatch({ type: 'setMode', runId: a.runId, mode: 'floating' });
    // A chat tab left visible by the float would keep the panel open over the page just chosen: hide it too (the dock reopens it).
    userDispatch({ type: 'hide' });
  };
  const openAiTools = () => { go('profile'); setSettingsTab('ai-tools'); floatBelow900(); };
  const applyProps = { onOpenJob: setSelectedId, onSettings: () => { go('profile'); setSettingsTab('apply'); floatBelow900(); }, onProfile: () => { go('profile'); setSettingsTab('profile'); floatBelow900(); }, onApplying: () => { go('applying'); floatBelow900(); } };

  const applyingCount = !apply ? null : applyOn ? (apply.now ? 1 : 0) + apply.queue.length : confirms;
  const needsYou = applyOn ? apply?.needsYou ?? 0 : confirms;
  // The phone layout draws no tabs, so a panel is named by its page, not by its tab.
  const named = (t: Tab) => (compact ? { 'aria-labelledby': undefined, 'aria-label': PAGE_NAMES[t] } : {});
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
      {/* The results stand in for the page, which stays mounted but hidden: clearing returns to it as it was left (a half-filled form included). */}
      {q && (
        <div data-search-results className="min-h-0 flex-1 overflow-auto" onKeyDown={(e) => { if (e.key === 'Escape') clearFromResults(); }}>
          <SearchResults jobs={hits} query={q} ctx={placeCtx} onOpen={setSelectedId} onClear={clearFromResults} />
        </div>
      )}
      <div hidden={!!q} className={q ? undefined : 'contents'}>
      {!live.length ? ((tab === 'inbox' || tab === 'board') && <EmptyScreen onAdd={() => setAdding(true)} onProfile={toProfile} />) : (
        <>
          <TabsContent value="inbox" {...named('inbox')} className="min-h-0 overflow-auto"><Inbox jobs={live} all={data.jobs} list={list} onList={setList} rejected={rejected} duplicates={duplicates} dup={profile?.dupAuto} line={data.line} selectedId={selectedId} onOpen={setSelectedId} onAdd={() => setAdding(true)} onBoard={() => setTab('board')} noProfile={data.noProfile} onOpenRun={openRun} onChat={openChat} /></TabsContent>
          <TabsContent value="board" {...named('board')} className="min-h-0 overflow-auto"><Board jobs={live} onOpen={setSelectedId} onChat={openChat} noProfile={data.noProfile} /></TabsContent>
        </>
      )}
      <TabsContent value="searches" {...named('searches')} className="min-h-0 overflow-auto"><SearchesPage onOpen={setSelectedId} /></TabsContent>
      {/* The Applying tab keeps its own page (finished runs, its empty state) with no live jobs left, as Profile does. */}
      <TabsContent value="applying" {...named('applying')} className="min-h-0 overflow-auto"><ApplyingPage onOpenRun={openRun} onOpenJob={setSelectedId} onInbox={() => setTab('inbox')} /></TabsContent>
      <TabsContent value="activity" {...named('activity')} className="min-h-0 overflow-auto"><ActivityPage filters={activity} onFilters={setActivity} onOpen={setSelectedId} onAdd={() => setAdding(true)} /></TabsContent>
      <TabsContent value="profile" {...named('profile')} className="min-h-0 overflow-auto"><SettingsPage tab={settingsTab} onTab={setSettingsTab} addSource={addSource} onAddSourceDone={() => setAddSource(false)} /></TabsContent>
      </div>
    </>
  );

  // scriptProps type=application/json: React 19 warns about a script element it will not run, and next-themes' never runs on the client.
  return (
    <ThemeProvider attribute="class" scriptProps={{ type: 'application/json' }} defaultTheme="system" enableSystem disableTransitionOnChange>
      {settingUp ? <LoadingScreen /> : firstRun ? <FirstRun onDone={() => { finishSetup(); setWelcome(true); }} /> : (
      <Tabs value={tab} onValueChange={(v) => go(v as Tab)} className="h-dvh gap-0">
        {/* The bar spans the window; the side panel sits beside the page under it. The panel replaces the app (bar included) below
            900 px, so See the Applying tab floats it there; the expanded run screen replaces it at any width. */}
        <div className={expanded ? 'hidden' : cn('contents', shownSide && 'max-[900px]:hidden')}>
          <TopBar inboxCount={inboxCount} inboxNew={inboxNew} applying={applyingCount} needsYou={needsYou} filter={filter} onFilter={setFilter} finding={finding} onFinding={setFinding} title={PAGE_NAMES[tab]} onNav={closeSearch} onProfile={() => { go('profile'); setSettingsTab('profile'); }} onIntegrations={() => { go('profile'); setSettingsTab('integrations'); }} name={profileName} profileOpen={tab === 'profile'} onAdd={() => setAdding(true)} searching={searching} applyingShown={showApplying} />
        </div>
        <div className="flex min-h-0 flex-1">
          <div className={cn('flex min-w-0 flex-1 flex-col', expanded ? 'hidden' : shownSide && 'max-[900px]:hidden')}>
            {/* Always mounted: a live region is only announced once it is on the page. */}
            <p role="status" className="sr-only">{q && data ? `${matchCount(hits.length)} found` : ''}</p>
            {body}
            {compact && <BottomNav tab={tab} onTab={go} applyingShown={showApplying} inboxNew={inboxNew} needsYou={needsYou} searching={searching} />}
          </div>
          {state.tabs.map((t, i) => t.kind === 'apply' && t.mode !== 'side' && runShown(t.runId) && <ApplyPanel key={t.runId} {...applyProps} runId={t.runId} mode={t.mode} onMode={(m) => m !== 'tab' && userDispatch({ type: 'setMode', runId: t.runId, mode: m })} onClose={() => userDispatch({ type: 'close', index: i })} />)}
          <SidePanel panel={{ ...panel, dispatch: userDispatch }} expanded={expanded} applyProps={applyProps} renderChat={(jobId, hidden) => <SideChat jobId={jobId} hidden={hidden} onClose={() => userDispatch({ type: 'close', index: state.tabs.findIndex((t) => t.kind === 'chat' && t.jobId === jobId) })} onAddSource={() => { openAiTools(); setAddSource(true); }} onManageSources={openAiTools} />} />
        </div>
        {adding && (
          <AddJobsDialog draft={draft.current} onDraft={(d) => { draft.current = d; }} homeCity={homeCity} onClose={() => setAdding(false)} onOpen={(id) => { setSelectedId(id); setAdding(false); }}
            onAdded={(id) => { setAdding(false); go('inbox'); setList('decide'); if (id != null) { draft.current = EMPTY_DRAFT; setSavedId(id); } }} />
        )}
        <DetailSheet id={selectedId} lists={data} onClose={() => setSelectedId(null)} onOpen={setSelectedId} onOpenRun={openRun} onChat={openChat} onInbox={() => { setSelectedId(null); go('inbox'); }} onLearned={() => { setSelectedId(null); go('profile'); setSettingsTab('profile'); setToLearning('#learning h2'); }} onRule={(target) => { setSelectedId(null); go('profile'); setSettingsTab('profile'); setToLearning(target); }} />
        {/* The phone layout's bottom bar stays clear of messages (`mobileOffset` is sonner's own narrow-screen one). */}
        <Toaster {...(compact && { offset: ABOVE_NAV, mobileOffset: ABOVE_NAV })} />
      </Tabs>
      )}
    </ThemeProvider>
  );
}

export default App;
