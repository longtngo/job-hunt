import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { copy, localDay, needsYouOf } from '@jh/shared';
import { ThemeProvider } from 'next-themes';
import { toast } from '@/lib/messages';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Announcer, JobBar, MessageBar } from '@/features/shell/MessageBar';
import { Shortcuts } from '@/features/shell/Shortcuts';
import { cn } from '@/lib/utils';
import { notFound } from '@/api/client';
import type { JobsData } from '@jh/shared';
import { jobResumeKey, useAiAuth, useApply, useApplyEnabled, useApplyRun, useRunShown, useBrowser, useCareer, useFinishSetup, useFollowJobs, useHealth, useJob, useJobResumes, useJobs, useWakeRefetch, useProfile, useSearches, useSetup } from '@/api/hooks';
import { AiPausedBanner, BrowserBanner, NoProfileBanner, SetupDoneBanner, SignedOutBanner } from '@/features/shell/Banners';
import { FirstRun } from '@/features/firstrun/FirstRun';
import { EmptyScreen, ErrorScreen, LoadingScreen } from '@/features/shell/StateScreens';
import { AddJobsDialog } from '@/features/add-jobs/AddJobsDialog';
import { EMPTY_DRAFT } from '@/features/add-jobs/HandForm';
import { SettingsPage, type SettingsTab } from '@/features/profile/SettingsPage';
import { leave, LeaveDialog, unsaved } from '@/features/profile/leave';
import { useWakeToasts } from './useWakeToasts';
import { useFoldedToasts } from './useFoldedToasts';
import { readTabs, saveTabs } from './tabs-memory';
import { anchorList, formatPlace, locate, parsePlace, replaces, type Place, type Tab } from './place';
import { ApplyingPage } from '@/features/applying/ApplyingPage';
import { ResumesPage } from '@/features/resumes/ResumesPage';
import { JobReview } from '@/features/resumes/JobReview';
import { SentNav, type SentTo } from '@/features/detail/sent-nav';
import { OpenJobReview, ResumeNav } from '@/features/resumes/open-review';
import { toReview } from '@/features/resumes/ResumeList';
import { useResumeNews } from '@/features/resumes/useResumeNews';
import { matches } from '@/lib/match';
import { afterGone, focusFallback, focusLost, focusRest, focusShown, panel, undoOwnsFocus } from '@/lib/return-focus';
import { ApplyPanel, type PanelMode } from '@/features/applying/ApplyPanel';
import { addToChat, ChatOn, touchChat } from '@/features/chat/live';
import { SideChat } from '@/features/chat/SideChat';
import { resumeChats } from '@/features/chat/live';
import { useRunToasts } from './useRunToasts';
import { Board } from '@/features/board/Board';
import { DetailSheet } from '@/features/detail/DetailSheet';
import { Inbox } from '@/features/inbox/Inbox';
import { ActivityPage } from '@/features/activity/ActivityPage';
import { DEFAULT_FILTERS } from '@/features/activity/logic';
import { SearchesPage, type Found } from '@/features/searches/SearchesPage';
import { watchRuns } from '@/features/searches/runNews';
import { TopBar } from '@/features/shell/TopBar';
import { BottomNav, PAGE_NAMES } from '@/features/shell/BottomNav';
import { matchCount, SearchResults } from '@/features/shell/SearchResults';
import { BOARD_STAGES, boardLists, inboxLists, isBoardStage, PLACE_NAMES, rowIds, stageOf, type ListId, type PlaceContext, type Stage } from '@/lib/lists';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { afterMove } from '@/features/detail/afterMove';
import { UnreadSide } from '@/features/inbox/UnreadLinks';
import { CompanyAbout } from '@/features/company/CompanyAbout';
import { CompanyList } from '@/features/company/CompanyList';
import { atCompany, companyHits, companyPage } from '@/lib/company-page';
import { useSplit, HANDLE, BOARD_KEEPS, JOB_KEEPS, LIST_MIN, SIDE_MIN } from '@/lib/resize';
import { useCompact, useMedia } from '@/lib/use-compact';


// What this app adds to a history entry. `back`: the entry under it is where it was opened from, so the phone's Back button can go there;
// `from`: the words for it. `q`: the search that was up when a result was opened. `n`: its place among the entries, to tell Back from Forward.
// `chat`: pushed for a phone's chat. `add`: stood under the Add jobs box. `co`: on every entry of a company's page, the `n` of the entry it
// was opened from, and whether that was a search, for the way out.
type Entry = { jh?: { from: string; back: boolean; /** The folded link opened from a job's other posts (backlog 289). */ post?: number }; q?: string; n?: number; /** The address under this entry, when a chat or a run opened here. */ beneath?: string; add?: boolean; co?: { at: number; search?: true } } | null;
const entry = () => window.history.state as Entry;
/** Cancelable, so the layer that takes it can say so and the ones under it leave it alone. */
const ESCAPE = { key: 'Escape', bubbles: true, cancelable: true };

/** The words for the place under a company. */
const placeName = (p: Place) => (p.tab === 'inbox' ? PLACE_NAMES[p.list ?? 'decide'] : p.stage === 'finished' ? PLACE_NAMES.finished : PAGE_NAMES[p.tab]);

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
  // The job whose resume's review lies over the app (248), named in the URL; what opened it, to go back to.
  const [review, setReview] = useState<number | null>(linked.review ?? null);
  const reviewFrom = useRef<HTMLElement | null>(null);
  const openReview = (jobId: number) => { reviewFrom.current = document.activeElement as HTMLElement | null; setReview(jobId); };
  // The Inbox list, named in the URL while the Inbox shows.
  const [list, setList] = useState<ListId>(linked.list ?? anchorList(window.location.hash) ?? 'decide');
  // The Board's: Finished, or the list a phone shows. Kept while you look elsewhere; named in the URL while the Board shows.
  const [stage, setStage] = useState<Stage>(linked.stage ?? 'applied');
  // The company page over the tab (its key), and whether its research shows where a job would stand. Both named in the URL.
  const [company, setCompany] = useState<string | null>(linked.company ?? null);
  const [about, setAbout] = useState(!!linked.about);
  const noCompany = () => { setCompany(null); setAbout(false); };
  // The search text, and (phone layout) whether its box was opened. Neither is in the URL.
  const [filter, setFilter] = useState('');
  const [finding, setFinding] = useState(false);
  const closeSearch = () => { setFilter(''); setFinding(false); };
  // The person closed the job beside this list: the first one does not take its place.
  const [shut, setShut] = useState(false);
  // The job shown beside the list before any was opened, and where it stands in the list.
  const first = useRef<{ id: number; list: ListId | 'finished'; held?: boolean } | null>(null);
  const inList = useRef(0), inCompany = useRef(0);
  const at = company === null ? inList : inCompany; // a company's list has its own: the one under it goes on from where it was
  // A job the user opened, or the address names: its heading takes focus once it is on screen.
  const focusJob = useRef<number | null>(linked.job);
  // The user going to a page: its content shows, so the search closes, and no job comes along.
  /** The settings page a section shows: wider than a phone, the list has the first page beside it. */
  const shown = (s: SettingsTab | null | undefined) => (s === 'list' && !compact ? 'profile' : s);
  const goNow = (t: Tab) => { closeSearch(); if (t !== tab || company !== null) { setSelectedId(null); setShut(false); setChatOn(false); } noCompany(); setTab(t); };
  // Every way out of Settings goes through `leave`, which asks first while something typed there is not saved.
  const go = (t: Tab) => (t === 'profile' ? goNow(t) : leave(() => goNow(t)));
  // How the next address is written: a followed link is a new place, a move between lists or jobs otherwise is not.
  const push = useRef(false);
  const swap = useRef(false);
  const compact = useCompact();
  // The chat's column takes another's place: under 1366 the list steps aside, under 1024 the chat takes the job's.
  const under1024 = useMedia('(max-width: 1023px)'), under1366 = useMedia('(max-width: 1365px)'), under1440 = useMedia('(max-width: 1439px)');
  const nar = under1024 && !compact, mid = under1366 && !under1024 && !compact;
  // Held here so the filters survive switching tabs and go on reload.
  const [activity, setActivity] = useState(DEFAULT_FILTERS);
  const [adding, setAdding] = useState(false);
  // A ref: typing in the hand form must not render the App and its list (AddJobsDialog holds the draft it shows).
  const draft = useRef(EMPTY_DRAFT);
  const [savedId, setSavedId] = useState<number | null>(null);
  const qc = useQueryClient();
  const { data, dataUpdatedAt, isError, refetch } = useJobs();
  useWakeToasts(data?.jobs, (id) => openJob(id)); // once here: useJobs has other callers
  const [seeLinks, setSeeLinks] = useState(false);
  useFoldedToasts(data, (id) => openJob(id), () => leave(() => { goNow('inbox'); setSelectedId(null); setList('filtered'); setSeeLinks(true); }));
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
  // Optimized resumes: off hides the Resumes tab, and a link to it lands on the Inbox. Not known yet is not off.
  const career = useCareer().data;
  const resumesOff = career?.on === false;
  useEffect(() => { if (resumesOff && tab === 'resumes') setTab('inbox'); }, [resumesOff, tab]);
  useEffect(() => { if (resumesOff) setReview(null); }, [resumesOff, review]);
  // Every job's resume: the tab's count, and the messages when one is made or not.
  const resumeRows = useJobResumes(career?.on === true).data;
  // A page loaded on a review: the job under it is to show its Resume tab, as the one it was opened from did.
  const [showSent, setShowSent] = useState<SentTo | null>(linked.showSent !== undefined && linked.job !== null ? { job: linked.job, ...(linked.showSent !== null && { form: linked.showSent }) } : null);
  const [showResume, setShowResume] = useState<number | null>(linked.showResume || (linked.review && linked.review === linked.job) ? linked.job : null);
  // A resume read that ends has changed the record, and with it what is out of date.
  const reading = career?.state === 'running';
  const wasReading = useRef(reading);
  useEffect(() => {
    if (wasReading.current && !reading) void qc.invalidateQueries({ queryKey: ['resumes'] });
    wasReading.current = reading;
  }, [reading]);
  // While off, the Applying tab (unless a run is at "Did it go through?") and a run that is not shown fall back in the URL (by replace);
  // judged once the read has data. The Apply section is cleaned in state, just below.
  const fallback = (was: Place): Place => {
    const p: Place = resumesOff ? { ...was, review: undefined, ...(was.tab === 'resumes' && { tab: 'inbox' }) } : was;
    return !apply ? p : { ...p, tab: p.tab === 'applying' && !showApplying ? 'inbox' : p.tab, run: p.run !== null && runShown(p.run) ? p.run : null };
  };
  // The chat beside the open job: on or off. Which job it is about follows the screen.
  const [chatOn, setChatOn] = useState(linked.chat !== null);
  // The apply run open on the Applying page. `link`: it came from the address, which may name a run that is gone.
  const [run, setRun] = useState<{ id: number; mode: PanelMode; link?: boolean } | null>(() => (linked.run === null ? null : { id: linked.run, mode: 'side', link: true }));
  // What opened the chat or the run, for when it closes.
  const opener = useRef<HTMLElement | null>(null);
  const wantChat = useRef(false);
  const profile = useProfile().data;
  const homeCity = profile?.homeCity ?? null;
  const profileName = profile?.name ?? null; // older answers carry no name
  const searches = useSearches().data?.searches;
  const searching = !!searches?.some((s) => s.running);
  // A search run that ends is said wherever the person is, from the app's start.
  useEffect(() => watchRuns(qc), [qc]);
  // The saved search and run shown on Searches, named in the URL while it shows. A phone's search, form or run page has the screen.
  const [found, setFound] = useState<Found>({ search: linked.search ?? null, run: linked.srun ?? null });
  const [searchPage, setSearchPage] = useState(false);
  const [newSearch, setNewSearch] = useState(false);
  const [resumePage, setResumePage] = useState<boolean | 'window'>(false);
  const wasReview = useRef(review);
  useEffect(() => {
    const was = wasReview.current;
    wasReview.current = review;
    if (was === null || review !== null) return;
    const from = reviewFrom.current;
    if (from?.isConnected && from !== document.body && !from.closest('[inert], [hidden]')) from.focus();
    else focusShown();
  }, [review]);
  const [resumeHome, setResumeHome] = useState(0);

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
  // The Inbox's "Sign in" opened this visit to Settings.
  const [bySignIn, setBySignIn] = useState(false);
  useEffect(() => { if (tab !== 'profile') { setSettingsTab('profile'); setBySignIn(false); } }, [tab]);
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
        // Marked for a moment: the rule's row, else the section the link named.
        const mark = row ? h : (h.closest('[data-mark]') ?? h);
        mark.setAttribute('data-flash', '');
        setTimeout(() => mark.removeAttribute('data-flash'), 1600);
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
  const closed = useMemo(() => data?.closed?.filter((e) => live.some((j) => j.id === e.jobId)), [data, live]);
  const q = filter.trim();
  const hits = q ? live.filter((j) => matches(j, q.toLowerCase())) : [];
  const placeCtx: PlaceContext = { today: localDay(), rejected: data?.rejected ?? [], duplicates: data?.duplicates, closed: data?.closed, links: data?.folded?.filter((f) => f.waiting) };
  const lists = inboxLists(live, placeCtx);
  // The nav's Inbox counts To decide alone: null (a placeholder) while the jobs are out, nothing when their load failed.
  const inboxCount = data ? lists.decide.length : isError ? 0 : null;
  const inboxNew = lists.decide.filter((j) => j.isNew).length;
  // The job sits beside what is on screen, or is the phone's page. Beside a list (the Inbox's, Finished) the list has the width and one job
  // is always there; beside the Board (or any other page) the job has the width, shows once opened and can be closed.
  const inbox = tab === 'inbox' && (!data || !!live.length);
  const finished = tab === 'board' && stage === 'finished';
  const listPage = inbox || (!compact && (company !== null || (finished && !!live.length)));
  const mode = compact ? 'page' : 'pane';
  // The list keeps the width it has: dragging the chat wider takes from the job.
  const listWidth = useRef(LIST_MIN);
  const chatSplit = useSplit('chat', {
    // On Applying it leaves the list and the run (540 px).
    keeps: tab === 'applying' ? BOARD_KEEPS + 540 : mid ? (listPage ? JOB_KEEPS : SIDE_MIN) : listPage ? listWidth.current + JOB_KEEPS : BOARD_KEEPS + SIDE_MIN,
    // Widening the chat beside a Board job takes from the job, not the Board.
    onSet: (by) => { if (!listPage && !mid && selectedId !== null && by) split.set(split.width - by); },
  });
  // The chat has a column of its own from 1024 up; below that it stands where the job or the page was.
  const column3 = chatOn && !compact && !nar && tab !== 'applying';
  const split = useSplit(listPage ? 'list' : 'job', { taken: column3 ? chatSplit.width : 0, ...(listPage && column3 && under1440 && { normal: 320 }) });
  if (listPage) listWidth.current = split.width;
  const applyingSplit = useSplit('applying');
  const [splitRow, chatRow] = [split.row, chatSplit.row];
  const row = useCallback((el: HTMLDivElement | null) => { splitRow(el); chatRow(el); }, [splitRow, chatRow]);
  const board = boardLists(live, placeCtx);
  const column = tab === 'board' && !finished ? BOARD_STAGES.find((s) => board[s].some((j) => j.id === selectedId)) : undefined;
  // The jobs "After you decide", previous and next step through: the shown list's rows (one being read is a line, not a row), or the
  // open job's column on the Board.
  const page = useMemo(() => (company === null ? null : companyPage(live, company, placeCtx)), [company, live, placeCtx.today]);
  const listed = company !== null ? (page?.ids ?? []) : tab !== 'board' ? rowIds(lists, list) : (finished ? board.finished : column ? board[column] : []).map((j) => j.id);
  // The job on show that was one to decide when it came up: a check that closes its post takes it from the list, never from the person.
  const toDecide = useRef<{ id: number; on: string } | null>(null);
  const on = `${tab} ${list} ${company}`;
  const closedUnder = (id: number) => toDecide.current?.id === id && toDecide.current.on === on && !!data?.closed?.some((e) => e.jobId === id);
  const shownList = finished ? 'finished' : list;
  // On arrival the first job shows beside the list, without a word to the address or the job, until the user acts in it. It holds
  // while its job is in the list, so a poll that brings a better one does not swap what is being read.
  let auto: number | null = null;
  // With the chat open in a small window there is no room for the list: the job takes its place, but only one the user opened.
  const aside = mode === 'pane' && column3 && (mid || split.tight) && !q && !!data && selectedId !== null;
  // Held only for this look at it: leaving the Inbox, or opening another job, lets the first one go.
  if (first.current?.held && (!listPage || company !== null || (selectedId !== null && selectedId !== first.current.id))) first.current.held = false;
  if (mode === 'pane' && listPage && data && !q && selectedId === null && company === null && !shut && !aside && shownList !== 'unread') {
    const kept = first.current?.list === shownList ? first.current : null;
    // Once the person is over it (pointer, scroll, focus), it stays though it left the list: what they would press is what they see.
    const held = !!kept && (!!kept.held || closedUnder(kept.id)) && live.some((j) => j.id === kept.id);
    auto = kept && (held || listed.includes(kept.id)) ? kept.id : (listed[Math.min(kept ? at.current : 0, listed.length - 1)] ?? null);
    first.current = auto === null ? null : { id: auto, list: shownList, held: kept?.id === auto && kept.held };
  }
  const hold = () => { if (auto !== null && first.current) first.current.held = true; };
  const shownId = selectedId ?? auto;
  const closedOpen = shownId !== null && closedUnder(shownId) ? shownId : null;
  const waits = shownId !== null && lists.decide.some((j) => j.id === shownId);
  if (closedOpen === null) toDecide.current = waits ? { id: shownId, on } : null;
  // A closing that a search's count has replaced on the status line is not said again when the line comes back.
  const closing = closedOpen === null ? null : data!.closed!.find((e) => e.jobId === closedOpen)!.eventId;
  const counting = !!q && !!data;
  const spoken = useRef<{ event: number | null; over: number | null }>({ event: null, over: null });
  if (counting) spoken.current.over = spoken.current.event;
  else if (closing !== null) spoken.current.event = closing;
  // It keeps its place among the rows until then, so previous, next and "After you decide" go on from where it was. A company's page
  // still lists it, among the filtered, so it is taken out of there first.
  const keptAt = (ids: number[], i: number) => {
    if (closedOpen === null) return ids;
    const rest = ids.filter((id) => id !== closedOpen);
    return [...rest.slice(0, i), closedOpen, ...rest.slice(i)];
  };
  const rows = keptAt(listed, at.current);
  const place = shownId === null ? -1 : rows.indexOf(shownId);
  if (place >= 0) at.current = place;
  // "After you decide" on an open job of a company goes through its open ones: never to one already decided.
  const opens = page?.open.map((j) => j.id) ?? [];
  const openAt = useRef(0);
  if (shownId !== null && opens.includes(shownId)) openAt.current = opens.indexOf(shownId);
  const deciding = opens.includes(selectedId!) || (company !== null && closedOpen !== null) ? keptAt(opens, openAt.current) : rows;
  const unreadSide = company === null && inbox && list === 'unread' && shownId === null;
  // A company's research, beside its list with no job open, or a phone's page.
  const aboutSide = !!page && shownId === null && (!compact || about);
  // Search results stand in for the job too: nothing under them may stay out of reach.
  const pageUp = mode === 'page' && !q && (shownId !== null || unreadSide || aboutSide);
  // Which place the person is at. An answer that comes after they moved (another job, list, page or search) moves them nowhere.
  const nav = useRef({ key: '', n: 0 });
  const here = `${tab} ${list} ${stage} ${company} ${about} ${shownId} ${q}`;
  if (nav.current.key !== here) nav.current = { key: here, n: nav.current.n + 1 };
  const runQ = useApplyRun(run?.id ?? null);
  const runJobId = run ? (runQ.data?.jobId ?? (apply ? [apply.now, ...apply.queue, ...apply.finished].find((r) => r?.id === run.id)?.jobId : undefined) ?? null) : null;
  const chatJob = !chatOn ? null : tab === 'applying' ? runJobId : shownId;
  const chatShown = chatJob !== null && !q && !unreadSide;
  // A link to the chat of a deleted job: the chat says so, in the job's place too, and its Close leaves both.
  const chatGone = notFound(useJob(chatShown ? chatJob : null).error);
  // The chat stands where the job or the run was: a phone's page, a narrow window.
  const chatCovers = chatShown && (compact || nar);
  const expanded = tab === 'applying' && run?.mode === 'expanded';
  // The list and the run side by side, as everywhere; a phone, and a chat in a small window, leave room for one.
  const narrowChat = useMedia('(max-width: 1365px)');
  const oneColumn = compact || (chatShown && narrowChat);
  // A run is on screen on Applying: its panel, or its row in the list.
  useRunToasts(apply, (id) => tab === 'applying' && !q && !chatCovers && (!run || run.id === id || !(expanded || oneColumn)), (id) => openRun(id));
  // Off, a run that is not shown closes; one from a link that is gone says so.
  // By replace: a run that could not be shown is no place to go Back to.
  // Armed only where the run is in the address: left armed, the next step elsewhere would replace its entry.
  useEffect(() => { if (run && apply && !runShown(run.id)) { if (tab === 'applying') swap.current = true; setRun(null); } });
  useEffect(() => {
    if (!run?.link || !runQ.isError || runQ.data) return;
    // Elsewhere the address says nothing of the run: the next place is pushed as any other.
    swap.current = tab === 'applying';
    setRun(null);
    toast.error(notFound(runQ.error) ? "The apply run in this link isn't here any more" : "Couldn't load the apply run");
  }, [run, runQ.isError]);
  // The chat or the run going takes the focus inside it: back to what opened it, else what is on screen.
  const was = useRef({ chat: chatShown, run: run?.id });
  useEffect(() => {
    const before = was.current;
    was.current = { chat: chatShown, run: run?.id };
    if ((before.chat && !chatShown) || (before.run !== undefined && run === null)) afterGone(() => true, () => {
      (document.activeElement as HTMLElement | null)?.blur();
      // After a chat, never onto another button: C pressed with focus on Pass would leave the next Enter to pass the job.
      if (opener.current?.isConnected && (!before.chat || opener.current.matches(':not(button), [data-key="c"]'))) opener.current.focus();
      if (focusLost(null)) focusShown();
    }, () => false);
  }, [chatShown, run?.id]);
  // Written after the above: the address names what is on screen.
  // Where the user is, as the URL names it.
  const placeNow = (): Place => fallback({
    tab, section: settingsTab, ...(tab === 'inbox' && list !== 'decide' && { list }), ...(tab === 'board' && stage !== 'applied' && { stage }), job: selectedId, ...(company !== null && { company, ...(about && { about }) }),
    ...(tab === 'searches' && found.search !== null && { search: found.search }), ...(tab === 'searches' && found.run !== null && { srun: found.run }),
    // A run still being read has not said its job yet: the address keeps the chat it names.
    chat: !chatOn ? null : tab !== 'applying' ? shownId : run ? (runJobId ?? parsePlace(window.location.search).chat) : null,
    run: tab === 'applying' ? (run?.id ?? null) : null,
    ...(review !== null && { review }),
  });
  const search = formatPlace(placeNow());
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
  const from = useRef<{ from: string; post?: number } | undefined>(undefined);
  // Where the entry on show stands among those written, to tell Back from Forward.
  const pos = useRef(entry()?.n ?? 0);
  // The entry on show, for the words of the ways back. State, since the entry is written after the render.
  const [came, setCame] = useState(entry);
  // State -> URL, the only history writer. Equal to what the address already shows (Back/Forward, a load, a #hash entry): nothing to write.
  useEffect(() => {
    // (A lone `?` already reads as '' in window.location.search, so there is nothing to normalise.)
    const [link, over] = [push.current, swap.current];
    push.current = swap.current = false;
    if (search === window.location.search) return setCame(entry());
    // The canonical form of `place` is `search`, so parsing it gives `place` back.
    // An address that falls back (a hidden tab or run while off) is replaced: it was never a place to go Back to.
    let now = parsePlace(window.location.search);
    const next = parsePlace(search);
    let under = entry();
    // Copied along while the company stays, also onto a chat's entry.
    const co = !next.company ? undefined : next.company === now.company ? under?.co : { at: under?.n ?? 0, ...(under?.q && { search: true as const }) };
    // A chat or a run closed by its button: its entry goes, so it is not in the way of Back.
    const gone = (now.chat !== null && next.chat === null) || (now.run !== null && next.run === null) || (now.review !== undefined && next.review === undefined);
    if (gone && under?.beneath !== undefined && under.beneath === formatPlace(next)) { window.history.back(); return; }
    // A phone's chat on another job than the address names is two steps: the job, then the chat on it, so Back leaves them one at a time.
    if (compact && !link && now.chat === null && next.chat !== null && next.job !== null && now.job !== next.job) {
      now = { ...next, chat: null };
      under = { jh: { from: PAGE_NAMES[next.tab], back: true }, n: (under?.n ?? 0) + 1, ...(co && { co }) };
      try { window.history.pushState(under, '', formatPlace(now)); } catch { /* as below */ }
    }
    const opened = (now.chat === null && next.chat !== null) || (now.run === null && next.run !== null) || (now.review === undefined && next.review !== undefined);
    const added = !!under?.add; // the Add jobs box's own entry is taken over
    // Closed where it was, with nothing under it that shows the same: the entry is rewritten, so closing adds none and Back does not reopen it.
    const closed = gone && formatPlace({ ...now, chat: null, run: null, review: undefined }) === formatPlace({ ...next, chat: null, run: null, review: undefined });
    const write = over || added || closed || formatPlace(fallback(now)) !== formatPlace(now) ? 'replaceState' : link || !replaces(now, next) ? 'pushState' : 'replaceState';
    // A job or the unread page appearing sits on the place it was opened from; a followed link says where that was.
    const appears = link || (now.job === null && next.job !== null && now.company === next.company) || (now.list !== 'unread' && next.list === 'unread' && next.job === null) || (!!next.about && !now.about && now.job === null && now.company === next.company);
    let state: Entry = write === 'replaceState' && !added ? under : appears ? { jh: { from: now.tab === 'inbox' ? 'Inbox' : PAGE_NAMES[now.tab], back: true, ...from.current } } : null;
    // A chat keeps what is under it, so Back from the job still knows the way.
    if (write === 'pushState' && opened) state = { ...(appears ? state : under), beneath: formatPlace(now) };
    pos.current = (under?.n ?? 0) + (write === 'pushState' ? 1 : 0);
    state = { ...state, n: pos.current, co };
    from.current = undefined;
    try { window.history[write](state, '', `${search || window.location.origin + window.location.pathname}${window.location.hash}`); } catch { /* Safari's push limit: the screen is right, the next change retries */ }
    setCame(entry());
  }, [search, popped]);
  // Arriving on Applying with room for both, the run that waits for the person, else the one that is Now, shows beside the list. Once a visit, so a run that starts later
  // never takes the screen from under the person. After the address's writer: this is no place to go Back to.
  const arrived = useRef(false);
  useEffect(() => {
    if (tab !== 'applying') { arrived.current = false; return; }
    if (!apply || arrived.current) return;
    arrived.current = true;
    const first = (apply.now && needsYouOf(apply.now) ? apply.now : apply.finished.find((r) => r.state === 'confirm')) ?? apply.now;
    // A link to a job shows the job, not a run as well.
    if (run || oneColumn || chatOn || selectedId !== null || !first) return;
    swap.current = true;
    setRun({ id: first.id, mode: 'side' });
  }, [tab, apply]);
  // URL -> state, for Back/Forward. It sets what the URL names, so the effect above finds nothing to write.
  // Every panel branch sets linkRun, so a link left over from an earlier place cannot come back.
  const applyPlace = (p: Place) => {
    // Back to another page shows that page; Back closing a job opened from the results leaves them up.
    const to = p.company ?? null;
    if (p.tab !== tab || p.job !== null || to !== company) closeSearch(); // an address that names a job shows it
    const searched = entry()?.q;
    if (searched) { setFilter(searched); setFinding(true); }
    // Back closing a job leaves it closed beside the same list; arriving anywhere else starts as usual.
    setShut(p.job === null && selectedId !== null && p.tab === tab && (p.list ?? 'decide') === list && (p.stage ?? 'applied') === stage && to === company);
    // Out of a company: the way back into it takes focus, not the job's heading.
    if (p.job !== null && p.job !== selectedId && (to !== null || company === null)) focusJob.current = p.job;
    setCompany(to); setAbout(!!p.about); setReview(p.review ?? null);
    setTab(p.tab); setSettingsTab(p.section ?? 'profile'); if (p.tab === 'inbox') setList(p.list ?? 'decide'); if (p.tab === 'board') setStage(p.stage ?? 'applied'); setSelectedId(p.job); setPopped((n) => n + 1);
    setChatOn(p.chat !== null);
    if (p.tab === 'searches') setFound({ search: p.search ?? null, run: p.srun ?? null });
    // Off, a run that is not shown is no place to go.
    // The run stays open on Applying while the person is on another page.
    if (p.tab === 'applying') setRun(p.run === null || (apply && !runShown(p.run)) ? null : run?.id === p.run ? run : { id: p.run, mode: 'side', link: true });
  };
  const restoring = useRef(false);
  const leaving = useRef(0); // the timer of a way out the browser has not answered yet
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
      clearTimeout(leaving.current);
      leaving.current = 0;
      // On a phone, Back closes an open sheet first: the entry is put back and the sheet hears Escape.
      const n = entry()?.n ?? 0, forward = n > pos.current;
      if (restoring.current) { restoring.current = false; pos.current = n; return; }
      // Back with the Add jobs box open closes it: it has an entry of its own.
      if (adding && !entry()?.add) { pos.current = n; return setAdding(false); }
      const open = compact && document.querySelector('[role="menu"][data-state="open"], [role="alertdialog"][data-state="open"], [role="dialog"][data-state="open"]');
      // Forward goes where it says, and takes nothing open with it. Back closes what is open and stays. A box that only its own
      // buttons end (`data-keeps-open`, a login in progress) refuses the Escape, and then neither leaves the page.
      const escape = () => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', ESCAPE));
      const keeps = !!open && !!document.querySelector('[role="dialog"][data-state="open"][data-keeps-open]');
      if (open && forward && !keeps) escape();
      if (open && (!forward || keeps)) {
        restoring.current = true;
        if (forward) window.history.go(pos.current - n);
        else window.history.forward();
        escape();
        return;
      }
      // Unsaved text in Settings: the address goes back to it, and Back (or Forward) happens once the person has answered. A step that
      // stays on the page loses nothing (closing the Add jobs box pops its own entry).
      const to = parsePlace(window.location.search);
      if (unsaved() && n !== pos.current && !(to.tab === tab && shown(to.section) === shown(settingsTab))) {
        const by = n - pos.current;
        restoring.current = true;
        window.history.go(-by);
        leave(() => window.history.go(by));
        return;
      }
      pos.current = n;
      applyPlace(to);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  });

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
  }, [compact, popped, adding, chatShown, shownId, tab, stage, company, about, !!q, escaped, run?.id, run?.mode]);
  // A search typed wide keeps its box when the screen turns to a phone, so clearing it does not take the box from under the fingers.
  useEffect(() => { if (compact && filter && !finding) setFinding(true); }, [compact]);
  /** The user opening a job from its row, or from where the list has it. */
  // Armed only when something will render: left armed on the open job, a later render would take focus from what is being typed.
  const openRow = (id: number) => { if (id !== selectedId || q) focusJob.current = id; setShut(false); setAbout(false); setSelectedId(id); };
  /** A link to a job from anywhere else: the Inbox list it is in, else the Board. A job in neither (archived) opens beside this page. */
  const openJob = (id: number) => leave(() => openJobNow(id));
  // For a message that offers a job later (Remove's "Open job"): the lists as they are then, not as they were when it was said.
  const jobOpener = useRef(openJob);
  jobOpener.current = openJob;
  const openJobNow = (id: number) => {
    // A job of the company on show is opened in it, as from its row. (From the results it is a new place: Back goes to them.)
    const inside = rows.includes(id) && company !== null;
    if (inside && !q) { setChatOn(false); return openRow(id); }
    const found = !inside && (live.some((j) => j.id === id) || placeCtx.links?.some((l) => l.jobId === id)) ? locate(live, id, placeCtx, list) : null;
    if (!inside) noCompany();
    setChatOn(false);
    if (id !== selectedId) push.current = true;
    if (q) {
      from.current = { from: 'Results' };
      try { window.history.replaceState({ ...entry(), q: filter }, ''); } catch { /* Back then shows the page without the search */ }
      closeSearch();
    }
    if (found) show(found);
    openRow(id);
  };
  // Compare on a job's other posts (backlog 289): the link over this job, on an entry of its own, so Back returns to the job. The list
  // stays as it is.
  const openPost = (id: number) => {
    from.current = { from: copy.folded.backToJob, post: id };
    push.current = true;
    setChatOn(false);
    openRow(id);
  };
  const show = (found: NonNullable<ReturnType<typeof locate>>) => { setTab(found.tab); if (found.tab === 'inbox') setList(found.list); else setStage(found.stage); };
  // The address the page was opened with names a job that is not in the list it shows: go to where it is, once. A job the Board no longer
  // shows (undecided, snoozed, filtered) is in its Inbox list.
  const placed = useRef(linked.job === null);
  useLayoutEffect(() => {
    if (placed.current || !data) return;
    placed.current = true;
    // A link's job is no longer that company's: the company goes, and the job is shown where it is.
    if (company !== null) { if (rows.includes(selectedId!) || !live.some((j) => j.id === selectedId)) return; swap.current = true; noCompany(); }
    const job = live.find((j) => j.id === selectedId);
    const link = placeCtx.links?.some((l) => l.jobId === selectedId);
    if ((tab !== 'inbox' && tab !== 'board') || selectedId === null || selectedId !== linked.job || (!job && !link)) return;
    const on = job && tab === 'board' && stageOf(job, placeCtx);
    const found = on ? { tab: 'board' as const, stage: on } : locate(live, selectedId, placeCtx, list);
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
  const waitingLink = (id: number | null) => !!placeCtx.links?.some((l) => l.jobId === id);
  const closeJob = (next?: unknown) => {
    // A number: the row beside the one decided on. null: it was the only one. Anything else (a button's press): the job's own row.
    closedTo.current = typeof next === 'number' || next === null ? next : undefined;
    setChatOn(false);
    // A Compare opened from a job goes back to that job at every width.
    if (shownId !== null && entry()?.jh?.post === shownId) return window.history.back();
    // A page that folded under the person in another list: its row is in Filtered now, so that is the way back.
    if (waitingLink(shownId) && !(tab === 'inbox' && list === 'filtered' && company === null)) {
      if (compact) swap.current = true;
      noCompany(); setTab('inbox'); setList('filtered'); setShut(true); setSelectedId(null);
      return;
    }
    goBack(() => { setShut(true); setSelectedId(null); });
  };
  const openCompany = (key: string) => {
    if (key === company && !q) return closeJob(); // a phone's job, over that page
    // Already on show, a search over it: only the search closes, and its own entry holds none.
    const here = key === company && selectedId === null && !about;
    // Back to the results only when it is opened from them.
    try { window.history.replaceState({ ...entry(), q: q && !here ? filter : undefined }, ''); } catch { /* Back then shows the page without the search */ }
    // Wide, the job stays beside its company's list; a phone shows the list.
    const keep = !compact && !q && live.some((j) => j.id === shownId && atCompany(j, key));
    closeSearch();
    if (tab === 'applying' || tab === 'profile') setTab('inbox'); // neither holds a company (from the results over it)
    setCompany(key); setAbout(false); setShut(false);
    setSelectedId(keep ? shownId : null);
    if (!keep) setChatOn(false);
  };
  // Out of the company: the place it was opened from, however many entries it has made since; a link's own has none, and becomes that place.
  const leaveCompany = () => {
    if (leaving.current) return; // a second press while the browser is on its way would go as far again
    const drop = () => { swap.current = true; setChatOn(false); noCompany(); };
    // The entry's own number: a page under this one may have written an entry since (Searches, turned to a phone).
    const co = entry()?.co, n = entry()?.n ?? 0;
    // Only a way back is taken: go(0) would load the page again, and again.
    if (!co || !(co.at < n)) return drop();
    // The browser keeps 50 entries and says nothing of a step past them: unanswered, the company goes where it stands.
    leaving.current = window.setTimeout(() => { leaving.current = 0; if (entry()?.n === n && entry()?.co) drop(); }, 1000);
    window.history.go(co.at - n);
  };
  const toAbout = useRef(false);
  const openAbout = () => { if (aboutSide) return; toAbout.current = true; setChatOn(false); setSelectedId(null); setAbout(true); };
  // A company coming takes focus on its name; going, the way back into it does: its name in the job, or its search result.
  const wasCompany = useRef({ company, aboutSide });
  useEffect(() => {
    const before = wasCompany.current;
    wasCompany.current = { company, aboutSide };
    const go = (find: () => HTMLElement | undefined | null, lost = () => true) => afterGone(() => !!find(), () => find()?.focus({ preventScroll: true }), () => false, lost);
    if (company !== before.company) {
      if (company !== null && !q) { if (focusJob.current === null) go(() => document.querySelector<HTMLElement>('[data-company-list] [data-focus-home]')); return; }
      go(() => (q ? [...document.querySelectorAll<HTMLElement>('[data-company-hit]')].find((e) => e.dataset.companyHit === before.company) : document.querySelector<HTMLElement>('[data-job-host]:not([hidden]) [data-company-name]')),
        () => focusLost(null) || document.activeElement!.matches('[data-job-host], [data-job-title], [data-focus-home]'));
    } else if (aboutSide && (toAbout.current || compact)) { toAbout.current = false; go(() => document.querySelector<HTMLElement>('[data-company-about]')); }
    else if (before.aboutSide && !aboutSide && shownId === null) go(() => document.querySelector<HTMLElement>('[data-company-list] [data-about]'), () => focusLost(null));
  }, [company, aboutSide]);
  const wasShown = useRef(shownId);
  useEffect(() => {
    const was = wasShown.current;
    wasShown.current = shownId;
    if (was !== null && shownId === null) {
      const target = closedTo.current === undefined ? was : closedTo.current;
      closedTo.current = undefined;
      // A link whose group is folded shut has no row: its group's header takes focus.
      const groupHead = () => (waitingLink(target) && !panel()?.querySelector(`article[data-job-id="${target}"]`) ? document.getElementById('group-links') : null);
      afterGone(() => true, () => { const head = groupHead(); if (head) head.focus(); else focusFallback(target === null ? null : String(target)); }, () => false, () => focusLost(null));
    }
  }, [shownId, mode]);
  // The open job's row is in sight; a list scrolled elsewhere moves no more than that takes. Not while the list is hidden (the chat
  // in a small window): scrollIntoView on a row of a hidden list scrolls the whole page away. It comes into sight with the list.
  // A company's rows are there once its page is drawn. Out of it to the job the list under it had, that list stays as it was left.
  const rowUnder = useRef<number | null>(null), rowInCompany = useRef(false);
  useEffect(() => {
    const back = rowInCompany.current && company === null && shownId === rowUnder.current;
    rowInCompany.current = company !== null;
    // Only a row that could be brought into sight counts as seen: a phone, or a list the chat stands over, has not looked.
    if (company === null) rowUnder.current = mode === 'pane' && !aside ? shownId : null;
    if (!back && shownId !== null && mode === 'pane' && !aside) document.querySelector(company === null ? '[role="tabpanel"][data-state="active"]' : '[data-company-list]')?.querySelector(`article[data-job-id="${shownId}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [shownId, mode, aside, company && !!page]);
  // Where an Undo takes the person: the job in its own list. From another page it is restored and they stay there.
  const returnTo = useRef<(id: number, focus: boolean) => void>(() => undefined);
  returnTo.current = (id, focus) => {
    if (company !== null) {
      // In a company only its own job is gone to; another is restored, and the person stays.
      if (!(qc.getQueryData<JobsData>(['jobs'])?.jobs ?? []).some((j) => j.id === id && !j.archived && atCompany(j, company))) return;
      if (focus && id !== selectedId) focusJob.current = id;
      setAbout(false);
      return setSelectedId(id);
    }
    if (tab !== 'inbox' && tab !== 'board') return;
    const now = qc.getQueryData<JobsData>(['jobs']);
    const jobs = (now?.jobs ?? []).filter((j) => !j.archived);
    const job = jobs.find((j) => j.id === id);
    if (job) {
      const ctx = { today: localDay(), rejected: now?.rejected ?? [], duplicates: now?.duplicates, closed: now?.closed };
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
  const closeChat = () => setChatOn(false);
  // What was pressed, to go back to. Never a page's tab: focusing one opens its page.
  const pressed = () => { const a = document.activeElement as HTMLElement | null; return a?.matches('[role="tab"]') ? null : a; };
  /** The chat about a job, whatever is on screen: the job comes with it, from its own list when it is not in this one. */
  const showChat = (id: number) => leave(() => showChatNow(id));
  const showChatNow = (id: number) => {
    // Already on screen: its box takes the focus. Nothing is left waiting to take it from the next job.
    if (chatShown && chatJob === id) return document.querySelector<HTMLElement>('[data-chat] textarea')?.focus();
    wantChat.current = true;
    touchChat(id);
    if (tab !== 'applying' || id !== runJobId) {
      const job = live.find((j) => j.id === id);
      // In a company a list under it holds nothing: `openJobNow` knows whose the job is.
      const here = !q && (id === shownId || (company === null && ((tab === 'inbox' && lists[list].some((j) => j.id === id)) || (tab === 'board' && !!job && !!stageOf(job, placeCtx)))));
      if (here) { setShut(false); setAbout(false); setSelectedId(id); }
      else { if (tab === 'applying') setTab('inbox'); openJobNow(id); }
      focusJob.current = null;
    }
    setChatOn(true);
  };
  const latestShow = useRef(showChat);
  latestShow.current = showChat;
  const openChatAt = useCallback((id: number) => { opener.current = null; latestShow.current(id); }, []);
  useEffect(() => resumeChats(qc, openChatAt), [qc, openChatAt]);
  // A job's chat button: pressed again for the job on screen, it closes.
  const openChat = (id: number) => {
    if (chatShown && chatJob === id && !compact) return closeChat();
    opener.current = pressed();
    showChat(id);
  };
  // A draft card's Add to chat: never a toggle, and hiding the chat goes back to the run's Ask chat.
  const onAddToChat = (id: number, block: string) => {
    addToChat(qc, id, block);
    opener.current = document.querySelector<HTMLElement>('[data-run-chat]');
    showChat(id);
  };
  // A message's Show: the job, on its Resume tab.
  const showJobSent = (job: number, run: number) => leave(() => { setReview(null); setShowSent({ job, run }); openJobNow(job); });
  const showJobResume = (id: number) => leave(() => { setReview(null); setShowResume(id); openJobNow(id); });
  // What a message offers may be older than what was read before the run: read again, not drawn from that.
  const reviewNews = (id: number) => { qc.removeQueries({ queryKey: jobResumeKey(id), exact: true }); openReview(id); };
  useResumeNews(resumeRows, review, reviewNews, showJobResume);
  const sentNav = { show: showSent, shown: () => setShowSent(null) };
  const resumeNav = { show: showResume, shown: () => setShowResume(null), career: () => goSettings('career') };
  // A run has its page.
  const openRun = (runId: number) => {
    const by = pressed();
    leave(() => openRunNow(runId, by));
  };
  const openRunNow = (runId: number, by: HTMLElement | null) => {
    opener.current = by;
    if (tab !== 'applying') go('applying');
    setRun({ id: runId, mode: 'side' });
  };
  // Previous, "<i> of <n>", next. A job that has left the list (kept open after a decision) offers the next one instead.
  const stepTo = (id: number) => { focusJob.current = id; setSelectedId(id); };
  const icon = compact ? 'size-11' : 'size-9';
  const step = !(company !== null || (inbox ? list !== 'unread' : finished)) || shownId === null || !rows.length ? undefined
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
  /** `then`: what goes with the move, done only once it happens (never after Stay). */
  const goSettings = (section: SettingsTab, then?: () => void) => {
    const to = () => { goNow('profile'); setSettingsTab(section); then?.(); };
    // The page already shown loses nothing: no question.
    if (tab === 'profile' && shown(section) === shown(settingsTab)) to(); else leave(to);
  };
  const toProfile = () => goSettings('profile');
  const openAiTools = (then?: () => void) => goSettings('ai-tools', then);
  // A new run from Start over takes the panel; the button that made it is gone, so the new heading takes focus.
  const runTitle = useRef(false);
  const followRun = (id: number) => { runTitle.current = true; setRun((now) => ({ id, mode: now?.mode ?? 'side' })); };
  // A phone's run page draws the message itself, above its own buttons.
  const runPage = review === null && compact && !q && tab === 'applying' && !!run && !chatShown;
  const applyProps = { onRun: followRun, focus: runTitle, messages: runPage, listShown: !oneColumn, onOpenJob: (id: number) => openJob(id), onSeeSent: showJobSent, onSettings: () => goSettings('apply'), onProfile: () => goSettings('profile'), onApplying: () => setRun(null), onChat: openChat, onAddToChat };
  const needsYou = applyOn ? apply?.needsYou ?? 0 : confirms;
  // The badge, the same on the desktop's tab and the phone's: what needs the person, else what is queued or going, else none.
  const applyingCount = !apply ? null : needsYou || (applyOn ? (apply.now ? 1 : 0) + apply.queue.length : 0) || null;
  // Until a read lands the tabs show what they showed last: a tab that arrives late pushes the others from under a press.
  const [last] = useState(readTabs);
  const tabs = {
    applying: apply ? applyOn || confirms > 0 : last.applying,
    ...(apply ? { count: applyingCount, needsYou } : { count: last.count, needsYou: last.needsYou }),
    searching: searches ? searching : last.searching,
    resumes: career ? career.on === true : last.resumes,
    toReview: resumeRows ? resumeRows.filter(toReview).length : career?.on === false ? 0 : last.toReview,
  };
  const drawApplying = showApplying || (!apply && tabs.applying);
  useEffect(() => saveTabs(tabs), [JSON.stringify(tabs)]);
  // The phone layout draws no tabs, so a panel is named by its page, not by its tab.
  const named = (t: Tab) => (compact ? { 'aria-labelledby': undefined, 'aria-label': PAGE_NAMES[t] } : {});
  const banners = data && (
    <>
      {shell && welcome && <SetupDoneBanner />}
      {signedOut && <SignedOutBanner />}
      {browser && !browser.installed && <BrowserBanner b={browser} />}
      {data.aiPaused && !(signedOut && data.aiPaused.kind === 'ai_auth') && <AiPausedBanner paused={data.aiPaused} />}
      {/* With no jobs either, the page itself asks for the resume. */}
      {data.noProfile && !(!live.length && (tab === 'inbox' || tab === 'board')) && <NoProfileBanner onProfile={toProfile} />}
    </>
  );
  // A phone's page lies over the job it was opened from, not over the list.
  const backTo = came?.co?.search ? 'Search' : compact ? 'Back' : placeName(placeNow());
  const shownKey = data?.jobs.find((j) => j.id === shownId)?.companyKey;
  const mates = shownKey ? live.filter((j) => atCompany(j, shownKey)).length : 0;
  const companyLink = shownKey && mates > 1 && tab !== 'applying' && tab !== 'profile' && (compact || company === null) ? { n: mates, open: () => openCompany(shownKey) } : undefined;
  let body: React.ReactNode;
  // The list takes its own width beside the job (and keeps it, laid out, while the job takes its place); anything else takes the row.
  const beside = mode === 'pane' && !!data && !q && (listPage || selectedId !== null);
  if (isError && !data) body = <ErrorScreen onRetry={() => refetch()} />;
  else if (!data) body = <LoadingScreen />;
  else body = (
    <>
      {/* The results stand in for the page, which stays mounted but hidden: clearing returns to it as it was left (a half-filled form included). */}
      {q && (
        <div data-search-results className="min-h-0 flex-1 overflow-auto" onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); clearFromResults(); } }}>
          <SearchResults jobs={hits} query={q} ctx={placeCtx} companies={companyHits(live, q.toLowerCase(), placeCtx)} onCompany={(key) => leave(() => openCompany(key))} onOpen={openJob} onClear={clearFromResults} />
        </div>
      )}
      {/* A company's list stands there too, under the results. */}
      {company !== null && (
        <div hidden={!!q} className={q ? undefined : 'flex min-h-0 flex-1 flex-col'}>
          <CompanyList key={company} company={company} page={page} ctx={placeCtx} openId={shownId} aboutOpen={aboutSide} back={backTo} onBack={leaveCompany} onOpen={openRow} onAbout={openAbout} onInbox={() => go('inbox')} />
        </div>
      )}
      <div hidden={!!q || company !== null} className={q || company !== null ? undefined : 'contents'}>
      {!live.length ? ((tab === 'inbox' || tab === 'board') && <EmptyScreen noProfile={data.noProfile} onAdd={() => setAdding(true)} onSearch={() => { setNewSearch(true); go('searches'); }} />) : (
        <>
          <TabsContent value="inbox" {...named('inbox')} className="min-h-0 overflow-auto"><Inbox jobs={live} all={data.jobs} list={list} onList={(l) => { if (l !== list) { setSelectedId(null); setShut(false); } setList(l); }} rejected={rejected} duplicates={duplicates} closed={closed} folded={data.folded} linkedinUnchecked={data.linkedinUnchecked} closedEvery={profile?.closedEveryHours} lowOn={profile?.autoDismiss?.enabled} onSignIn={() => goSettings('integrations', () => setBySignIn(true))} dup={profile?.dupAuto} line={data.line} selectedId={shownId} onOpen={openRow} onPassedOpen={passedOpen} unreadAside onAdd={() => setAdding(true)} onBoard={() => go('board')} noProfile={data.noProfile} onOpenRun={openRun} onChat={openChat} covered={!!q || company !== null} seeLinks={seeLinks ? () => setSeeLinks(false) : undefined} /></TabsContent>
          <TabsContent value="board" {...named('board')} className="min-h-0 overflow-auto"><Board lists={board} all={data.jobs} stage={stage} onStage={(s) => { if (s !== stage) { setSelectedId(null); setShut(false); } setStage(s); }} selectedId={shownId} onOpen={openRow} onChat={openChat} onDecide={(id) => (id === selectedId ? passedOpen(id) : undefined)} noProfile={data.noProfile} /></TabsContent>
        </>
      )}
      <TabsContent value="searches" {...named('searches')} className="min-h-0 overflow-auto"><SearchesPage onOpen={openJob} at={found} onAt={setFound} onPage={setSearchPage} startNew={newSearch} onStarted={() => setNewSearch(false)} /></TabsContent>
      {/* The list of runs (kept with no live jobs left, as Profile is), and the open run beside it or, where there is no room, in its place. */}
      <TabsContent ref={applyingSplit.row} value="applying" {...named('applying')} className={cn('flex min-h-0 overflow-hidden', oneColumn && '[&>aside]:w-auto [&>aside]:flex-1 [&>aside]:border-l-0')}>
        {!(run && (expanded || oneColumn)) && (
          <>
            <div className={cn('min-h-0 min-w-0 overflow-auto', oneColumn ? 'flex-1' : 'shrink-0 border-r')} style={oneColumn ? undefined : { width: applyingSplit.width }}><ApplyingPage openId={run?.id} onOpenRun={openRun} onOpenJob={(id) => jobOpener.current(id)} onInbox={() => setTab('inbox')} /></div>
            {!oneColumn && <div {...applyingSplit.handle} className={HANDLE} />}
          </>
        )}
        {!run && !oneColumn && <p className="flex-1 self-center text-center text-sm text-muted-foreground">Select a run to see what the agent did</p>}
        {run && <ApplyPanel key={run.id} {...applyProps} runId={run.id} mode={run.mode} onMode={(m) => setRun({ ...run, link: false, mode: m })} onClose={() => setRun(null)} />}
      </TabsContent>
      <TabsContent value="resumes" {...named('resumes')} className="min-h-0 overflow-auto"><ResumesPage onOpenJob={showJobResume} onCareer={() => goSettings('career')} onProfile={() => goSettings('apply')} onInbox={() => go('inbox')} onPage={setResumePage} home={resumeHome} /></TabsContent>
      <TabsContent value="activity" {...named('activity')} className="min-h-0 overflow-auto"><ActivityPage filters={activity} onFilters={setActivity} onOpen={openJob} onAdd={() => setAdding(true)} /></TabsContent>
      <TabsContent value="profile" {...named('profile')} className="min-h-0 overflow-auto"><SettingsPage tab={settingsTab} onTab={goSettings} onInbox={() => go('inbox')} onResumes={() => go('resumes')} onResume={() => goSettings('profile', () => setToLearning('#resume h2'))} addSource={addSource} onAddSourceDone={() => setAddSource(false)} bySignIn={bySignIn} /></TabsContent>
      </div>
    </>
  );

  // Where the message's own row is: under the job where the job covers or stands apart from the list (a phone's page, the job in the list's
  // place, the job beside the Board or another page), else under the list, the Board or the page.
  // Out of sight behind the chat's page or a run's own screen, the app draws none: those have their own.
  // Under the job's review window nothing of the app's own draws a message: the window has the bar.
  const reviewing = review !== null;
  const chatPage = !reviewing && chatShown && (compact || (nar && tab === 'applying'));
  // The Add jobs box draws the bar itself, above what it covers.
  const away = expanded || chatPage || adding || runPage || reviewing;
  const unreadBar = (unreadSide || aboutSide) && pageUp && !away;
  const jobBar = !away && !unreadSide && !aboutSide && !q && !chatCovers && (pageUp || aside || (mode === 'pane' && !listPage && shownId !== null));

  // What a phone's page or chat covers is out of reach.
  const under = pageUp || (compact && chatShown);
  // The Resumes tab's full window (the wording review) takes the app's bars at every size.
  const fullWindow = !q && tab === 'resumes' && resumePage === 'window';
  // A phone's Settings page and search page have the screen to themselves: the app's bars and notices step aside, as for a job's.
  const subPage = compact && !q && company === null && ((tab === 'profile' && settingsTab !== 'list') || (tab === 'searches' && searchPage) || (tab === 'applying' && !!run));

  // scriptProps type=application/json: React 19 warns about a script element it will not run, and next-themes' never runs on the client.
  return (
    <ThemeProvider attribute="class" scriptProps={{ type: 'application/json' }} defaultTheme="system" enableSystem disableTransitionOnChange>
      <Announcer />
      {settingUp ? <main className="flex h-dvh"><LoadingScreen /></main> : firstRun ? <><FirstRun onDone={() => { finishSetup(); setWelcome(true); }} /><div className="sticky bottom-0"><MessageBar /></div></> : (
      <ChatOn.Provider value={{ on: chatShown ? chatJob : null, close: closeChat }}>
      <OpenJobReview.Provider value={openReview}>
      <SentNav.Provider value={sentNav}>
      <ResumeNav.Provider value={resumeNav}>
      <Tabs value={tab} onValueChange={(v) => go(v as Tab)} className="h-dvh gap-0">
        {/* The job's review window covers all of this, and takes it out of reach. */}
        <div inert={reviewing} className="contents">
        {/* The bar spans the window. The run's own screen replaces it. */}
        <div inert={under} className={expanded || subPage || fullWindow || (compact && !q && ((company !== null) || (tab === 'resumes' && resumePage))) ? 'hidden' : 'contents'}>
          <TopBar inboxCount={inboxCount} inboxNew={inboxNew} applying={tabs.count} needsYou={tabs.needsYou} filter={filter} onFilter={setFilter} finding={finding} onFinding={setFinding} title={PAGE_NAMES[tab]} onNav={() => (company === null ? closeSearch() : goNow(tab))} onProfile={() => goSettings('list')} onIntegrations={() => goSettings('integrations')} name={profileName} profileOpen={tab === 'profile'} onAdd={() => setAdding(true)} searching={tabs.searching} applyingShown={drawApplying} resumesShown={tabs.resumes} toReview={tabs.toReview} />
        </div>
        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            {/* Always mounted: a live region is only announced once it is on the page. */}
            <p role="status" className="sr-only">{counting ? `${matchCount(hits.length)} found` : closing !== null && closing !== spoken.current.over ? copy.closedPost.announce : ''}</p>
            {/* A phone's page covers what is here, which stays laid out (the list keeps its scroll) and out of reach. */}
            {/* The notices give way (and scroll) before the message bar lies over the tabs: the row keeps 40dvh, the bar's height at most. */}
            <div inert={pageUp} className={expanded || subPage || fullWindow ? 'hidden' : 'min-h-0 overflow-y-auto'}>{banners}</div>
            <main ref={row} className="flex min-h-[40dvh] flex-1">
              <div inert={pageUp || (compact && chatShown)} className={cn('flex min-h-0 min-w-0 flex-col', nar && tab === 'applying' && chatShown && 'hidden', beside && listPage ? 'shrink-0 border-r' : 'flex-1', beside && !listPage && 'border-r', aside && 'invisible absolute max-w-full')} style={beside && listPage ? { width: split.width } : undefined}>{body}{!jobBar && !unreadBar && !away && <MessageBar />}</div>
              {beside && !aside && !!live.length && <div {...split.handle} className={HANDLE} />}
              {unreadSide && !q ? (
                <section aria-label="Links that could not be read" className={cn('flex min-h-0 flex-col bg-card [&>:first-child]:flex-1', mode === 'page' ? 'fixed inset-0 z-30' : 'min-w-0 flex-1')}>
                  <UnreadSide jobs={live} unread={lists.unread} onOpen={openRow} onBack={mode === 'page' ? () => goBack(() => setList('decide')) : undefined} />
                  {unreadBar && <MessageBar />}
                </section>
              ) : null}
              {page && company !== null && aboutSide && !q && (
                <section aria-label={`About ${page.name}`} className={cn('flex min-h-0 flex-col bg-card', mode === 'page' ? 'fixed inset-0 z-30' : 'min-w-0 flex-1')}>
                  {compact && <div className="flex-none border-b px-2 py-1"><Button variant="ghost" className="h-11 max-w-full min-w-0 shrink" onClick={() => goBack(() => setAbout(false))}><ChevronLeftIcon /><span className="truncate">{page.name}</span></Button></div>}
                  <CompanyAbout key={company} company={company} name={page.name} waiting={page.waiting} />
                  {unreadBar && <MessageBar />}
                </section>
              )}
              <JobBar.Provider value={jobBar}>
              <DetailSheet mode={mode} closable={!listPage} width={beside && !listPage && !aside ? split.width : undefined} stays={company === null && tab === 'board' && !finished ? isBoardStage : undefined} id={shownId} lists={data} closedUnder={closedOpen !== null} toDecide={waits} onClose={closeJob} onOpen={stepTo} rows={deciding} still={still} onReturn={undoneFromBar} onHold={hold} onLink={openJob} onOpenRun={openRun} onChat={openChat}
                back={company !== null ? (page?.name ?? 'Back') : came?.jh?.from ?? (tab === 'inbox' ? 'Inbox' : PAGE_NAMES[tab])} step={step} onCompare={openPost} linkBack={came?.jh?.post !== undefined && came.jh.post === shownId ? copy.folded.backToJob : waitingLink(shownId) ? PLACE_NAMES.filtered : company !== null ? (page?.name ?? 'Back') : placeName(placeNow())} companyLink={companyLink} quiet={auto !== null} onAct={adopt} focus={focusJob} hidden={!!q || unreadSide || aboutSide || chatCovers || chatGone || (!listPage && shownId === null)}
                empty={mode === 'pane' && rows.length > 0 && (
                  <div className="m-auto max-w-md px-6 text-center">
                    <h2 className="text-xl font-semibold">Pick a job</h2>
                    <p className="mt-2 text-sm text-muted-foreground">It opens here. Settings has other choices for what happens after you decide.</p>
                  </div>
                )}
                onInbox={() => { setSelectedId(null); go('inbox'); }} onLearned={() => goSettings('learned', () => { setSelectedId(null); setToLearning('#learning h2'); })} onRule={(target) => goSettings(target.startsWith('#auto-dismiss') ? 'scoring' : target.startsWith('#my-skills') ? 'skills' : /^#(preferences|resume)/.test(target) ? 'profile' : 'learned', () => { setSelectedId(null); setToLearning(target); })} />
              </JobBar.Provider>
              {chatShown && !compact && !nar && !chatGone && <div {...chatSplit.handle} className={HANDLE} />}
              {chatShown && (
                <div className={cn('flex min-h-0 flex-col', compact ? 'fixed inset-0 z-30' : !nar && !chatGone ? 'shrink-0 border-l' : chatGone || listPage || tab === 'applying' ? 'min-w-0 flex-1' : 'shrink-0')}
                  style={compact || chatGone || (nar && (listPage || tab === 'applying')) ? undefined : { width: nar ? split.width : chatSplit.width }}>
                  <SideChat key={chatJob} jobId={chatJob} page={compact || nar} back={tab === 'applying' ? 'Application' : 'Job'} bar={chatPage} focus={wantChat} onClose={chatGone ? closeJob : closeChat} onOpenChat={openChatAt}
                    onAddSource={() => openAiTools(() => setAddSource(true))} onManageSources={() => openAiTools()} />
                </div>
              )}
            </main>
            {compact && !expanded && !subPage && !fullWindow && <div inert={under} className="contents"><BottomNav tab={tab} onTab={(t) => { if (t === 'resumes') setResumeHome((n) => n + 1); go(t); }} applyingShown={drawApplying} resumesShown={tabs.resumes} toReview={tabs.toReview} inboxCount={inboxCount} inboxNew={inboxNew} needsYou={tabs.needsYou} applying={tabs.count} searching={tabs.searching} /></div>}
          </div>
        </div>
        </div>
        {reviewing && (
          <div className="fixed inset-0 z-40 flex flex-col bg-card">
            <div className="min-h-0 flex-1">
              <JobReview key={review} jobId={review} from={tab === 'resumes' ? 'Resumes' : null} onClose={() => setReview(null)} onOpen={openReview}
                onOpenJob={(id) => { setReview(null); openJob(id); }} onCareer={() => { setReview(null); goSettings('career'); }} />
            </div>
            <MessageBar />
          </div>
        )}
        <LeaveDialog />
        {adding && (
          <AddJobsDialog draft={draft.current} onDraft={(d) => { draft.current = d; }} homeCity={homeCity} onClose={() => setAdding(false)} onOpen={(id) => { openJob(id); setAdding(false); }}
            onAdded={(id) => { setAdding(false); go('inbox'); setList('decide'); if (id != null) { draft.current = EMPTY_DRAFT; setSavedId(id); } }} />
        )}
        <Shortcuts />
      </Tabs>
      </ResumeNav.Provider>
      </SentNav.Provider>
      </OpenJobReview.Provider>
      </ChatOn.Provider>
      )}
    </ThemeProvider>
  );
}

export default App;
