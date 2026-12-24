import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { localDay } from '@jh/shared';
import { ThemeProvider } from 'next-themes';
import { toast } from '@/lib/messages';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Announcer, JobBar, MessageBar } from '@/features/shell/MessageBar';
import { Shortcuts } from '@/features/shell/Shortcuts';
import { cn } from '@/lib/utils';
import { notFound } from '@/api/client';
import type { JobsData } from '@jh/shared';
import { useAiAuth, useApply, useApplyEnabled, useApplyRun, useRunShown, useBrowser, useFinishSetup, useFollowJobs, useHealth, useJobs, useWakeRefetch, useProfile, useSearches, useSetup } from '@/api/hooks';
import { AiPausedBanner, BrowserBanner, NoProfileBanner, SetupDoneBanner, SignedOutBanner } from '@/features/shell/Banners';
import { FirstRun } from '@/features/firstrun/FirstRun';
import { EmptyScreen, ErrorScreen, LoadingScreen } from '@/features/shell/StateScreens';
import { AddJobsDialog } from '@/features/add-jobs/AddJobsDialog';
import { EMPTY_DRAFT } from '@/features/add-jobs/HandForm';
import { SettingsPage, type SettingsTab } from '@/features/profile/SettingsPage';
import { useWakeToasts } from './useWakeToasts';
import { anchorList, formatPlace, locate, parsePlace, replaces, type Place, type Tab } from './place';
import { ApplyingPage } from '@/features/applying/ApplyingPage';
import { matches } from '@/lib/match';
import { afterGone, focusFallback, focusLost, focusRest, focusShown, undoOwnsFocus } from '@/lib/return-focus';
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
import { BOARD_STAGES, boardLists, inboxLists, isBoardStage, rowIds, stageOf, type ListId, type PlaceContext, type Stage } from '@/lib/lists';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { afterMove } from '@/features/detail/afterMove';
import { UnreadSide } from '@/features/inbox/UnreadLinks';
import { useSplit } from '@/lib/resize';
import { useCompact, usePanelCovers } from '@/lib/use-compact';


// What this app adds to a history entry. `back`: the entry under it is where it was opened from, so the phone's Back button can go there;
// `from`: the words for it. `q`: the search that was up when a result was opened. `n`: its place among the entries, to tell Back from Forward.
// `chat`: pushed for a phone's chat. `add`: stood under the Add jobs box.
type Entry = { jh?: { from: string; back: boolean }; q?: string; n?: number; chat?: boolean; add?: boolean } | null;
const entry = () => window.history.state as Entry;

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
  // The Board's: Finished, or the list a phone shows. Kept while you look elsewhere; named in the URL while the Board shows.
  const [stage, setStage] = useState<Stage>(linked.stage ?? 'applied');
  // The search text, and (phone layout) whether its box was opened. Neither is in the URL.
  const [filter, setFilter] = useState('');
  const [finding, setFinding] = useState(false);
  const closeSearch = () => { setFilter(''); setFinding(false); };
  // The person closed the job beside this list: the first one does not take its place.
  const [shut, setShut] = useState(false);
  // The job shown beside the list before any was opened, and where it stands in the list.
  const first = useRef<{ id: number; list: ListId | 'finished'; held?: boolean } | null>(null);
  const at = useRef(0);
  // A job the user opened, or the address names: its heading takes focus once it is on screen.
  const focusJob = useRef<number | null>(linked.job);
  // The user going to a page: its content shows, so the search closes, and no job comes along.
  const go = (t: Tab) => { closeSearch(); if (t !== tab) { setSelectedId(null); setShut(false); } setTab(t); };
  // How the next address is written: a followed link is a new place, a move between lists or jobs otherwise is not.
  const push = useRef(false);
  const swap = useRef(false);
  const compact = useCompact();
  const panelCovers = usePanelCovers();
  // Held here so the filters survive switching tabs and go on reload.
  const [activity, setActivity] = useState(DEFAULT_FILTERS);
  const [adding, setAdding] = useState(false);
  // A ref: typing in the hand form must not render the App and its list (AddJobsDialog holds the draft it shows).
  const draft = useRef(EMPTY_DRAFT);
  const [savedId, setSavedId] = useState<number | null>(null);
  const qc = useQueryClient();
  const { data, dataUpdatedAt, isError, refetch } = useJobs();
  useWakeToasts(data?.jobs, (id) => openJob(id)); // once here: useJobs has other callers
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
    // Where the panel replaces the app, focus left in it would be on nothing: it goes to the panel's tab.
    if (!was && shownSide && window.matchMedia('(max-width: 900px)').matches) {
      requestAnimationFrame(() => { if (!document.activeElement?.closest('aside, [role="dialog"]')) document.querySelector<HTMLElement>('aside [role="tab"][aria-selected="true"]')?.focus(); });
    }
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
    return { tab, section: settingsTab, ...(tab === 'inbox' && list !== 'decide' && { list }), ...(tab === 'board' && stage !== 'applied' && { stage }), job: selectedId, chat: link ? null : item?.kind === 'chat' ? item.jobId : null, run: link?.id ?? (item?.kind === 'apply' ? item.runId : null) };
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
      window.history.replaceState(entry(), '', window.location.pathname + window.location.search);
      setList(named);
    };
    // The one the page was opened with already chose its list (an address that names a list wins over it).
    if (anchorList(window.location.hash)) window.history.replaceState(null, '', window.location.pathname + window.location.search);
    window.addEventListener('hashchange', take);
    return () => window.removeEventListener('hashchange', take);
  }, []);
  const from = useRef<{ from: string } | undefined>(undefined);
  // Where the entry on show stands among those written, to tell Back from Forward.
  const pos = useRef(entry()?.n ?? 0);
  // The words for the phone's Back: where this entry's job was opened from. State, since the entry is written after the render.
  const [came, setCame] = useState(() => entry()?.jh?.from);
  // State -> URL, the only history writer. Equal to what the address already shows (Back/Forward, a load, a #hash entry): nothing to write.
  useEffect(() => {
    // (A lone `?` already reads as '' in window.location.search, so there is nothing to normalise.)
    const [link, over] = [push.current, swap.current];
    push.current = swap.current = false;
    if (search === window.location.search) return setCame(entry()?.jh?.from);
    // The canonical form of `place` is `search`, so parsing it gives `place` back.
    // An address that falls back (a hidden tab or run while off) is replaced: it was never a place to go Back to.
    const now = parsePlace(window.location.search);
    const next = parsePlace(search);
    const under = entry();
    // A chat closed by its button: its entry goes, so it is not in the way of Back.
    if (under?.chat && now.chat !== null && next.chat === null && formatPlace({ ...now, chat: null }) === formatPlace(next)) return window.history.back();
    const added = !!under?.add; // the Add jobs box's own entry is taken over
    const write = over || added || formatPlace(fallback(now)) !== formatPlace(now) ? 'replaceState' : link || !replaces(now, next) ? 'pushState' : 'replaceState';
    // A job or the unread page appearing sits on the place it was opened from; a followed link says where that was.
    const appears = link || (now.job === null && next.job !== null) || (now.list !== 'unread' && next.list === 'unread' && next.job === null);
    let state: Entry = write === 'replaceState' && !added ? under : appears ? { jh: { from: now.tab === 'inbox' ? 'Inbox' : PAGE_NAMES[now.tab], back: true, ...from.current } } : null;
    // A phone's chat keeps what is under it, so Back from the job still knows the way.
    if (write === 'pushState' && compact && now.chat === null && next.chat !== null) state = { ...under, chat: true };
    pos.current = (under?.n ?? 0) + (write === 'pushState' ? 1 : 0);
    state = { ...state, n: pos.current };
    from.current = undefined;
    try { window.history[write](state, '', `${search || window.location.origin + window.location.pathname}${window.location.hash}`); } catch { /* Safari's push limit: the screen is right, the next change retries */ }
    setCame(entry()?.jh?.from);
  }, [search, popped]);
  // URL -> state, for Back/Forward. It sets what the URL names, so the effect above finds nothing to write.
  // Every panel branch sets linkRun, so a link left over from an earlier place cannot come back.
  const applyPlace = (p: Place) => {
    // Back to another page shows that page; Back closing a job opened from the results leaves them up.
    if (p.tab !== tab || p.job !== null) closeSearch(); // an address that names a job shows it
    const searched = entry()?.q;
    if (searched) { setFilter(searched); setFinding(true); }
    // Back closing a job leaves it closed beside the same list; arriving anywhere else starts as usual.
    setShut(p.job === null && selectedId !== null && p.tab === tab && (p.list ?? 'decide') === list && (p.stage ?? 'applied') === stage);
    if (p.job !== null && p.job !== selectedId) focusJob.current = p.job;
    setTab(p.tab); setSettingsTab(p.section ?? 'profile'); if (p.tab === 'inbox') setList(p.list ?? 'decide'); if (p.tab === 'board') setStage(p.stage ?? 'applied'); setSelectedId(p.job); setPopped((n) => n + 1);
    const inPanel = state.tabs.find((t): t is Extract<PanelTab, { kind: 'apply' }> => t.kind === 'apply' && t.runId === p.run);
    if (p.chat !== null) { setLinkRun(null); dispatch({ type: 'openChat', jobId: p.chat }); }
    // Off, a run that is not shown is no place to go: the panel stays as it is and the address is replaced by the one shown (no link to wait for).
    else if (p.run !== null && apply && !runShown(p.run)) setLinkRun(null);
    else if (inPanel) { setLinkRun(null); dispatch({ type: 'openRun', runId: inPanel.runId, jobId: inPanel.jobId }); }
    else if (p.run !== null) { setLinkRun({ id: p.run, wasOpen: linkRun ? linkRun.wasOpen : state.open }); dispatch({ type: 'hide' }); }
    else { setLinkRun(null); dispatch({ type: 'hide' }); }
  };
  const restoring = useRef(false);
  // The Add jobs box stands on an entry of its own, at every width (the screen may turn under it); closed by its button, with nothing
  // written over it, that entry goes.
  useEffect(() => {
    if (adding) {
      if (entry()?.add) return;
      pos.current = (entry()?.n ?? 0) + 1;
      window.history.pushState({ ...entry(), add: true, n: pos.current }, '');
    } else if (entry()?.add) window.history.back();
  }, [adding]);
  // Re-added every render, so it always calls the latest applyPlace.
  useEffect(() => {
    const onPop = () => {
      // On a phone, Back closes an open sheet first: the entry is put back and the sheet hears Escape.
      const n = entry()?.n ?? 0, forward = n > pos.current;
      if (restoring.current) { restoring.current = false; pos.current = n; return; }
      // Back with the Add jobs box open closes it: it has an entry of its own.
      if (adding && !entry()?.add) { pos.current = n; return setAdding(false); }
      const open = compact && document.querySelector('[role="menu"][data-state="open"], [role="alertdialog"][data-state="open"], [role="dialog"][data-state="open"]');
      // Forward goes where it says, and takes nothing open with it. Back closes what is open and stays.
      if (open && forward) (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      const over = open && !forward;
      if (over) {
        restoring.current = true;
        window.history.forward();
        (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return;
      }
      pos.current = n;
      applyPlace(parsePlace(window.location.search));
    };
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
      try { window.history.replaceState(entry(), '', `${formatPlace(placeOf(next, null)) || window.location.origin + window.location.pathname}${window.location.hash}`); } catch { /* the screen is right, the next change retries */ }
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
  const lists = inboxLists(live, placeCtx);
  const { decide: toDecide, follow } = lists;
  const inboxCount = new Set([...toDecide, ...follow]).size;
  const inboxNew = toDecide.filter((j) => j.isNew).length;
  // The job sits beside what is on screen, or is the phone's page. Beside a list (the Inbox's, Finished) the list has the width and one job
  // is always there; beside the Board (or any other page) the job has the width, shows once opened and can be closed.
  const inbox = tab === 'inbox' && (!data || !!live.length);
  const finished = tab === 'board' && stage === 'finished';
  const listPage = inbox || (finished && !compact && !!live.length);
  const mode = compact ? 'page' : 'pane';
  const split = useSplit(listPage ? 'list' : 'job');
  const board = boardLists(live, placeCtx);
  const column = tab === 'board' && !finished ? BOARD_STAGES.find((s) => board[s].some((j) => j.id === selectedId)) : undefined;
  // The jobs "After you decide", previous and next step through: the shown list's rows (one being read is a line, not a row), or the
  // open job's column on the Board.
  const rows = tab !== 'board' ? rowIds(lists, list) : (finished ? board.finished : column ? board[column] : []).map((j) => j.id);
  const shownList = finished ? 'finished' : list;
  // On arrival the first job shows beside the list, without a word to the address or the job, until the user acts in it. It holds
  // while its job is in the list, so a poll that brings a better one does not swap what is being read.
  let auto: number | null = null;
  // With the chat open in a small window there is room for one of the two: the job takes the list's place, but only one the user opened.
  const squeeze = mode === 'pane' && shownSide && split.tight;
  const aside = squeeze && !q && !!data && selectedId !== null;
  // Held only for this look at it: leaving the Inbox, or opening another job, lets the first one go.
  if (first.current?.held && (!listPage || (selectedId !== null && selectedId !== first.current.id))) first.current.held = false;
  if (mode === 'pane' && listPage && data && !q && selectedId === null && !shut && !squeeze && shownList !== 'unread') {
    const kept = first.current?.list === shownList ? first.current : null;
    // Once the person is over it (pointer, scroll, focus), it stays though it left the list: what they would press is what they see.
    const held = !!kept?.held && live.some((j) => j.id === kept.id);
    auto = kept && (held || rows.includes(kept.id)) ? kept.id : (rows[Math.min(kept ? at.current : 0, rows.length - 1)] ?? null);
    first.current = auto === null ? null : { id: auto, list: shownList, held: kept?.id === auto && kept.held };
  }
  const hold = () => { if (auto !== null && first.current) first.current.held = true; };
  const shownId = selectedId ?? auto;
  const place = shownId === null ? -1 : rows.indexOf(shownId);
  if (place >= 0) at.current = place;
  const unreadSide = inbox && list === 'unread' && shownId === null;
  // Search results stand in for the job too: nothing under them may stay out of reach.
  const pageUp = mode === 'page' && !q && (shownId !== null || unreadSide);
  // Which place the person is at. An answer that comes after they moved (another job, list, page or search) moves them nowhere.
  const nav = useRef({ key: '', n: 0 });
  const here = `${tab} ${list} ${stage} ${shownId} ${q}`;
  if (nav.current.key !== here) nav.current = { key: here, n: nav.current.n + 1 };
  const still = () => { const n = nav.current.n; return () => nav.current.n === n; };
  // A held first job that left its list was answered elsewhere: read it again, so the pane says so. (A job the user opened is left
  // alone: a move of theirs takes it out of the list too, and its answer brings the detail.)
  const left = auto !== null && place < 0;
  useEffect(() => { if (left) void qc.invalidateQueries({ queryKey: ['job', shownId] }); }, [left, shownId]);

  // One rule when what is on screen changes under the person (the screen turned, Back or Forward, a job, page or search coming or
  // going, a box or menu closed): focus left on nothing goes to the heading of what is shown. After the app's own hand-backs, which
  // come first, and never on arrival, when nothing has had focus yet.
  const had = useRef(false);
  const [escaped, setEscaped] = useState(0);
  useEffect(() => {
    const focus = () => { had.current = true; };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setEscaped((n) => n + 1); };
    document.addEventListener('focusin', focus, true);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('focusin', focus, true); document.removeEventListener('keydown', key, true); };
  }, []);
  useEffect(() => {
    if (!had.current) return;
    let tries = 10, timer: ReturnType<typeof setTimeout>;
    const look = () => {
      if (document.querySelector('[role="menu"], [role="dialog"]')) { if (--tries) timer = setTimeout(look, 100); return; }
      // A pending Undo places focus itself, on what it brings back.
      if (undoOwnsFocus()) { timer = setTimeout(look, 100); return; }
      const a = document.activeElement;
      if (!a || a === document.body || a.closest('[inert], [hidden]') || a.checkVisibility?.() === false) focusShown();
    };
    timer = setTimeout(look, 150);
    return () => clearTimeout(timer);
  }, [compact, popped, adding, shownSide, shownId, tab, stage, !!q, escaped]);
  // A search typed wide keeps its box when the screen turns to a phone, so clearing it does not take the box from under the fingers.
  useEffect(() => { if (compact && filter && !finding) setFinding(true); }, [compact]);
  /** The user opening a job from its row, or from where the list has it. */
  // Armed only when something will render: left armed on the open job, a later render would take focus from what is being typed.
  const openRow = (id: number) => { if (id !== selectedId || q) focusJob.current = id; setShut(false); setSelectedId(id); };
  /** A link to a job from anywhere else: the Inbox list it is in, else the Board. A job in neither (archived) opens beside this page. */
  const openJob = (id: number) => {
    const found = live.some((j) => j.id === id) ? locate(live, id, placeCtx, list) : null;
    if (id !== selectedId) push.current = true;
    if (q) {
      from.current = { from: 'Results' };
      try { window.history.replaceState({ ...entry(), q: filter }, ''); } catch { /* Back then shows the page without the search */ }
      closeSearch();
    }
    if (found) show(found);
    openRow(id);
  };
  const show = (found: NonNullable<ReturnType<typeof locate>>) => { setTab(found.tab); if (found.tab === 'inbox') setList(found.list); else setStage(found.stage); };
  // The address the page was opened with names a job that is not in the list it shows: go to where it is, once. A job the Board no longer
  // shows (undecided, snoozed, filtered) is in its Inbox list.
  const placed = useRef(linked.job === null);
  useLayoutEffect(() => {
    if (placed.current || !data) return;
    placed.current = true;
    const job = live.find((j) => j.id === selectedId);
    if ((tab !== 'inbox' && tab !== 'board') || selectedId !== linked.job || !job) return;
    const on = tab === 'board' && stageOf(job, placeCtx);
    const found = on ? { tab: 'board' as const, stage: on } : locate(live, job.id, placeCtx, list);
    if (!found || (found.tab === tab && (found.tab === 'inbox' ? found.list === list : found.stage === stage))) return;
    swap.current = true;
    show(found);
  });
  // The first job becomes the user's at their first press or key in it.
  const adopt = () => { if (auto !== null) setSelectedId(auto); };
  // Out of the job or the unread page on a phone: the browser's own Back, when the entry under this one is where it was opened from.
  const goBack = (otherwise: () => void) => {
    if (compact && entry()?.jh?.back) return window.history.back();
    if (compact) swap.current = true;
    otherwise();
  };
  // Where focus goes once the job is gone: the row that was next (after a decision), else the job's own.
  const closedTo = useRef<number | null | undefined>(undefined);
  const closeJob = (next?: unknown) => {
    // A number: the row beside the one decided on. null: it was the only one. Anything else (a button's press): the job's own row.
    closedTo.current = typeof next === 'number' || next === null ? next : undefined;
    goBack(() => { setShut(true); setSelectedId(null); });
  };
  const wasShown = useRef(shownId);
  useEffect(() => {
    const was = wasShown.current;
    wasShown.current = shownId;
    if (was !== null && shownId === null) {
      const target = closedTo.current === undefined ? was : closedTo.current;
      closedTo.current = undefined;
      afterGone(() => true, () => focusFallback(target === null ? null : String(target)), () => false, () => focusLost(null));
    } else if (shownId !== null && shownId !== was && mode === 'pane') {
      // The open job's row is in sight; a list scrolled elsewhere moves no more than that takes.
      document.querySelector(`[role="tabpanel"][data-state="active"] article[data-job-id="${shownId}"]`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [shownId, mode]);
  // Where an Undo takes the person: the job in its own list. From another page it is restored and they stay there.
  const returnTo = useRef<(id: number, focus: boolean) => void>(() => undefined);
  returnTo.current = (id, focus) => {
    if (tab !== 'inbox' && tab !== 'board') return;
    const now = qc.getQueryData<JobsData>(['jobs']);
    const jobs = (now?.jobs ?? []).filter((j) => !j.archived);
    const job = jobs.find((j) => j.id === id);
    if (job) {
      const ctx = { today: localDay(), rejected: now?.rejected ?? [], duplicates: now?.duplicates };
      // On the Board a job it shows stays there: a due one is in Follow up too, and that is not where the person was.
      const on = tab === 'board' && stageOf(job, ctx);
      const found = on ? { tab: 'board' as const, stage: on } : locate(jobs, id, ctx, list);
      // Wide, every column shows at once: which one the job is in is no place of its own, so none is written to the address.
      if (found) show(!compact && found.tab === 'board' && found.stage !== 'finished' && stage !== 'finished' ? { tab: 'board', stage } : found);
    }
    if (focus && id !== selectedId) focusJob.current = id;
    setShut(false);
    setSelectedId(id);
  };
  const undoneFromBar = (id: number) => returnTo.current(id, true);
  // A job passed from its own row while it is open: the same rule as from the job, and focus stays in the list.
  const passedOpen = (id: number) => {
    if (selectedId === null) setSelectedId(id); // the pass makes the first job theirs, and a refused one stays on it
    return afterMove({ ids: rows, id, still, open: setSelectedId, close: closeJob, back: (j) => returnTo.current(j, false) });
  };
  // Previous, "<i> of <n>", next. A job that has left the list (kept open after a decision) offers the next one instead.
  const stepTo = (id: number) => { focusJob.current = id; setSelectedId(id); };
  const icon = compact ? 'size-11' : 'size-9';
  const step = !(inbox ? list !== 'unread' : finished) || shownId === null || !rows.length ? undefined
    : place < 0 ? <Button variant="ghost" className={compact ? 'h-11' : 'h-9'} onClick={() => stepTo(rows[Math.min(at.current, rows.length - 1)])}>Next job<ChevronRightIcon /></Button>
    : rows.length > 1 ? (
      <div data-step className={cn('flex shrink-0 items-center whitespace-nowrap', !compact && !aside && '@max-[560px]:hidden')}>
        <Button variant="ghost" className={icon} aria-label="Previous job" title="Previous job" disabled={place === 0} onClick={() => stepTo(rows[place - 1])}><ChevronLeftIcon /></Button>
        <span className={cn('px-1 text-muted-foreground tabular-nums', compact ? '@max-[21.25rem]:sr-only' : '@max-[40rem]:sr-only' )}>{place + 1} of {rows.length}</span>
        <Button variant="ghost" className={icon} aria-label="Next job" title="Next job" disabled={place === rows.length - 1} onClick={() => stepTo(rows[place + 1])}><ChevronRightIcon /></Button>
      </div>
    ) : undefined;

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
  const applyProps = { onOpenJob: (id: number) => openJob(id), onSettings: () => { go('profile'); setSettingsTab('apply'); floatBelow900(); }, onProfile: () => { go('profile'); setSettingsTab('profile'); floatBelow900(); }, onApplying: () => { go('applying'); floatBelow900(); } };

  const applyingCount = !apply ? null : applyOn ? (apply.now ? 1 : 0) + apply.queue.length : confirms;
  const needsYou = applyOn ? apply?.needsYou ?? 0 : confirms;
  // The phone layout draws no tabs, so a panel is named by its page, not by its tab.
  const named = (t: Tab) => (compact ? { 'aria-labelledby': undefined, 'aria-label': PAGE_NAMES[t] } : {});
  const banners = data && (
    <>
      {shell && welcome && <SetupDoneBanner />}
      {signedOut && <SignedOutBanner />}
      {browser && !browser.installed && <BrowserBanner b={browser} />}
      {data.aiPaused && !(signedOut && data.aiPaused.kind === 'ai_auth') && <AiPausedBanner paused={data.aiPaused} />}
      {data.noProfile && <NoProfileBanner onProfile={toProfile} />}
    </>
  );
  let body: React.ReactNode;
  // The list takes its own width beside the job (and keeps it, laid out, while the job takes its place); anything else takes the row.
  const beside = mode === 'pane' && !!data && !q && !(squeeze && selectedId === null) && (listPage || selectedId !== null);
  if (isError && !data) body = <ErrorScreen onRetry={() => refetch()} />;
  else if (!data) body = <LoadingScreen />;
  else body = (
    <>
      {/* The results stand in for the page, which stays mounted but hidden: clearing returns to it as it was left (a half-filled form included). */}
      {q && (
        <div data-search-results className="min-h-0 flex-1 overflow-auto" onKeyDown={(e) => { if (e.key === 'Escape') clearFromResults(); }}>
          <SearchResults jobs={hits} query={q} ctx={placeCtx} onOpen={openJob} onClear={clearFromResults} />
        </div>
      )}
      <div hidden={!!q} className={q ? undefined : 'contents'}>
      {!live.length ? ((tab === 'inbox' || tab === 'board') && <EmptyScreen onAdd={() => setAdding(true)} onProfile={toProfile} />) : (
        <>
          <TabsContent value="inbox" {...named('inbox')} className="min-h-0 overflow-auto"><Inbox jobs={live} all={data.jobs} list={list} onList={(l) => { if (l !== list) { setSelectedId(null); setShut(false); } setList(l); }} rejected={rejected} duplicates={duplicates} dup={profile?.dupAuto} line={data.line} selectedId={shownId} onOpen={openRow} onPassedOpen={passedOpen} unreadAside onAdd={() => setAdding(true)} onBoard={() => go('board')} noProfile={data.noProfile} onOpenRun={openRun} onChat={openChat} /></TabsContent>
          <TabsContent value="board" {...named('board')} className="min-h-0 overflow-auto"><Board lists={board} all={data.jobs} stage={stage} onStage={(s) => { if (s !== stage) { setSelectedId(null); setShut(false); } setStage(s); }} selectedId={shownId} onOpen={openRow} onChat={openChat} onDecide={(id) => (id === selectedId ? passedOpen(id) : undefined)} noProfile={data.noProfile} /></TabsContent>
        </>
      )}
      <TabsContent value="searches" {...named('searches')} className="min-h-0 overflow-auto"><SearchesPage onOpen={openJob} /></TabsContent>
      {/* The Applying tab keeps its own page (finished runs, its empty state) with no live jobs left, as Profile does. */}
      <TabsContent value="applying" {...named('applying')} className="min-h-0 overflow-auto"><ApplyingPage onOpenRun={openRun} onOpenJob={openJob} onInbox={() => setTab('inbox')} /></TabsContent>
      <TabsContent value="activity" {...named('activity')} className="min-h-0 overflow-auto"><ActivityPage filters={activity} onFilters={setActivity} onOpen={openJob} onAdd={() => setAdding(true)} /></TabsContent>
      <TabsContent value="profile" {...named('profile')} className="min-h-0 overflow-auto"><SettingsPage tab={settingsTab} onTab={setSettingsTab} addSource={addSource} onAddSourceDone={() => setAddSource(false)} /></TabsContent>
      </div>
    </>
  );

  // Where the message's own row is: under the job where the job covers or stands apart from the list (a phone's page, the job in the list's
  // place, the job beside the Board or another page), else under the list, the Board or the page.
  // Out of sight behind the side panel or a run's own screen, the app draws none: those have their own.
  const away = expanded || (shownSide && panelCovers);
  const unreadBar = unreadSide && pageUp && !away;
  const jobBar = !away && !unreadSide && !q && (pageUp || aside || (mode === 'pane' && !listPage && shownId !== null));

  // scriptProps type=application/json: React 19 warns about a script element it will not run, and next-themes' never runs on the client.
  return (
    <ThemeProvider attribute="class" scriptProps={{ type: 'application/json' }} defaultTheme="system" enableSystem disableTransitionOnChange>
      <Announcer />
      {settingUp ? <LoadingScreen /> : firstRun ? <><FirstRun onDone={() => { finishSetup(); setWelcome(true); }} /><div className="sticky bottom-0"><MessageBar /></div></> : (
      <Tabs value={tab} onValueChange={(v) => go(v as Tab)} className="h-dvh gap-0">
        {/* The bar spans the window; the side panel sits beside the page under it. The panel replaces the app (bar included) below
            900 px, so See the Applying tab floats it there; the expanded run screen replaces it at any width. */}
        <div inert={pageUp} className={expanded ? 'hidden' : cn('contents', shownSide && 'max-[900px]:hidden')}>
          <TopBar inboxCount={inboxCount} inboxNew={inboxNew} applying={applyingCount} needsYou={needsYou} filter={filter} onFilter={setFilter} finding={finding} onFinding={setFinding} title={PAGE_NAMES[tab]} onNav={closeSearch} onProfile={() => { go('profile'); setSettingsTab('profile'); }} onIntegrations={() => { go('profile'); setSettingsTab('integrations'); }} name={profileName} profileOpen={tab === 'profile'} onAdd={() => setAdding(true)} searching={searching} applyingShown={showApplying} />
        </div>
        <div className="flex min-h-0 flex-1">
          <div className={cn('flex min-w-0 flex-1 flex-col', expanded ? 'hidden' : shownSide && 'max-[900px]:hidden')}>
            {/* Always mounted: a live region is only announced once it is on the page. */}
            <p role="status" className="sr-only">{q && data ? `${matchCount(hits.length)} found` : ''}</p>
            {/* A phone's page covers what is here, which stays laid out (the list keeps its scroll) and out of reach. */}
            <div inert={pageUp} className="contents">{banners}</div>
            <div ref={split.row} className="flex min-h-0 flex-1">
              <div inert={pageUp} className={cn('flex min-h-0 min-w-0 flex-col', beside && listPage ? 'shrink-0 border-r' : 'flex-1', beside && !listPage && 'border-r', aside && 'invisible absolute max-w-full')} style={beside && listPage ? { width: split.width } : undefined}>{body}{!jobBar && !unreadBar && !away && <MessageBar />}</div>
              {beside && !aside && !!live.length && <div {...split.handle} className="relative z-20 -mx-1.5 w-3 shrink-0 cursor-col-resize touch-none bg-clip-content px-[5px] outline-none after:absolute after:top-1/2 after:left-[3px] after:h-9 after:w-1.5 after:-translate-y-1/2 after:rounded-full after:border after:bg-card hover:bg-primary hover:after:bg-primary focus-visible:bg-primary focus-visible:after:bg-primary" />}
              {unreadSide && !q ? (
                <section aria-label="Links that could not be read" className={cn('flex min-h-0 flex-col bg-card [&>:first-child]:flex-1', mode === 'page' ? 'fixed inset-0 z-30' : 'min-w-0 flex-1')}>
                  <UnreadSide jobs={live} unread={lists.unread} onOpen={openRow} onBack={mode === 'page' ? () => goBack(() => setList('decide')) : undefined} />
                  {unreadBar && <MessageBar />}
                </section>
              ) : null}
              <JobBar.Provider value={jobBar}>
              <DetailSheet mode={mode} closable={!listPage} width={beside && !listPage && !aside ? split.width : undefined} stays={tab === 'board' && !finished ? isBoardStage : undefined} id={shownId} lists={data} onClose={closeJob} onOpen={stepTo} rows={rows} still={still} onReturn={undoneFromBar} onHold={hold} onLink={openJob} onOpenRun={openRun} onChat={openChat}
                back={came ?? (tab === 'inbox' ? 'Inbox' : PAGE_NAMES[tab])} step={step} quiet={auto !== null} onAct={adopt} focus={focusJob} hidden={!!q || unreadSide || (squeeze && selectedId === null) || (!listPage && shownId === null)}
                empty={mode === 'pane' && rows.length > 0 && (
                  <div className="m-auto max-w-md px-6 text-center">
                    <h2 className="text-xl font-semibold">Pick a job</h2>
                    <p className="mt-2 text-sm text-muted-foreground">It opens here. Settings has other choices for what happens after you decide.</p>
                  </div>
                )}
                onInbox={() => { setSelectedId(null); go('inbox'); }} onLearned={() => { setSelectedId(null); go('profile'); setSettingsTab('profile'); setToLearning('#learning h2'); }} onRule={(target) => { setSelectedId(null); go('profile'); setSettingsTab('profile'); setToLearning(target); }} />
              </JobBar.Provider>
            </div>
            {compact && <div inert={pageUp} className="contents"><BottomNav tab={tab} onTab={go} applyingShown={showApplying} inboxNew={inboxNew} needsYou={needsYou} searching={searching} /></div>}
          </div>
          {state.tabs.map((t, i) => t.kind === 'apply' && t.mode !== 'side' && runShown(t.runId) && <ApplyPanel key={t.runId} {...applyProps} runId={t.runId} mode={t.mode} onMode={(m) => m !== 'tab' && userDispatch({ type: 'setMode', runId: t.runId, mode: m })} onClose={() => userDispatch({ type: 'close', index: i })} />)}
          <SidePanel panel={{ ...panel, dispatch: userDispatch }} expanded={expanded} applyProps={applyProps} renderChat={(jobId, hidden, bar) => <SideChat jobId={jobId} hidden={hidden} bar={bar} onClose={() => userDispatch({ type: 'close', index: state.tabs.findIndex((t) => t.kind === 'chat' && t.jobId === jobId) })} onAddSource={() => { openAiTools(); setAddSource(true); }} onManageSources={openAiTools} />} />
        </div>
        {adding && (
          <AddJobsDialog draft={draft.current} onDraft={(d) => { draft.current = d; }} homeCity={homeCity} onClose={() => setAdding(false)} onOpen={(id) => { openJob(id); setAdding(false); }}
            onAdded={(id) => { setAdding(false); go('inbox'); setList('decide'); if (id != null) { draft.current = EMPTY_DRAFT; setSavedId(id); } }} />
        )}
        <Shortcuts />
      </Tabs>
      )}
    </ThemeProvider>
  );
}

export default App;
