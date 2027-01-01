import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { copy } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { AiToolsPage } from '@/features/ai-tools/AiToolsPage';
import { IntegrationsPage } from '@/features/integrations/IntegrationsPage';
import { ClaudeAccount } from '@/features/firstrun/FirstRun';
import { useAiAuth, useApplyEnabled, useCareer, useExtensionPairing, useHealth } from '@/api/hooks';
import { useCompact } from '@/lib/use-compact';
import { byPress, justOpened, useOwnRedraw } from '@/lib/too-soon';
import { cn } from '@/lib/utils';
import { ApplicationDetails } from './ApplicationDetails';
import { AppSettings } from './ChatSettings';
import { ExtensionSettings } from './ExtensionSettings';
import { focusLost } from '@/lib/return-focus';
import { LabsSettings } from './LabsSettings';
import { Learning } from './Learning';
import { careerCount, MyCareer } from './MyCareer';
import { MySkills } from './MySkills';
import { ProfilePage, ScoringPage, useProfilePage } from './ProfilePage';
import { SavedAnswers } from './SavedAnswers';
import { Section } from './SettingRow';
import { useExtension } from './useExtension';

/** `list`: no page chosen. A phone shows the list of pages; wider, the first page. */
export type SettingsTab = 'list' | 'profile' | 'career' | 'skills' | 'scoring' | 'learned' | 'apply' | 'integrations' | 'ai-tools' | 'app' | 'extension' | 'labs';

type PageId = Exclude<SettingsTab, 'list'>;
const PAGES: [PageId, string, string][] = [
  ['profile', 'Resume and preferences', 'What you want in a job'],
  ['career', 'My career', 'Jobs, dates, certifications'],
  ['skills', 'My skills', 'What counts in the match'],
  ['scoring', 'Scoring', 'Weights and the filter line'],
  ['learned', 'What it learned', 'Rules from your choices'],
  ['apply', 'Application answers', 'What forms ask you for'],
  ['integrations', 'Accounts', 'LinkedIn, Greenhouse'],
  ['ai-tools', 'Chat and AI tools', 'What the chat may use'],
  ['app', 'App', 'Theme, shortcuts, next job'],
  ['extension', 'Browser extension', 'Send links from any page'],
  ['labs', 'Labs', 'Features on trial'],
];
// The pages kept as they were: their buttons and rows may wrap, so nothing is cut at large text.
const WRAP = 'grid grid-cols-[minmax(0,1fr)] wrap-anywhere [&_.flex]:flex-wrap [&_.grid]:grid-cols-[minmax(0,1fr)] [&_[data-slot=button]]:h-auto [&_[data-slot=button]]:min-h-9 [&_[data-slot=button]]:max-w-full [&_[data-slot=button]]:shrink [&_[data-slot=button]]:whitespace-normal';

function Answers() {
  const applyOn = useApplyEnabled(); // off: the details are hidden, the data is kept
  const saved = <Section id="saved-answers" title="Saved answers" hint={applyOn ? 'Answers you gave the agent. It uses them on the next application that asks the same thing, and tells you when it does. Essays are never saved.' : 'Answers you saved earlier. Essays are never saved.'}><SavedAnswers /></Section>;
  const on = useProfilePage((p) => <ApplicationDetails p={p}>{saved}</ApplicationDetails>);
  return applyOn ? on : saved;
}

/** `tab`: the App's choice, which the address names; without it the page keeps its own. */
export function SettingsPage({ tab, onTab, addSource, onAddSourceDone, onInbox, onResume, onResumes, bySignIn }: { tab?: SettingsTab; onTab?: (t: SettingsTab) => void; addSource?: boolean; onAddSourceDone?: () => void; onInbox?: () => void; /** To the resume, on its own page. */ onResume?: () => void; /** To the Resumes tab. */ onResumes?: () => void; bySignIn?: boolean }) {
  const compact = useCompact();
  const [picked, setPicked] = useState<SettingsTab>(tab ?? 'list');
  const at = tab ?? picked;
  const page: PageId = at === 'list' ? 'profile' : at;
  const open = !compact || at !== 'list';
  // Only while Optimized resumes is on. Off, a link to it falls back to the first page; not known yet, the page stays.
  const career = useCareer().data;
  const careerOff = career?.on === false;
  const count = career?.on ? careerCount(career) : 0;
  useEffect(() => { if (careerOff && at === 'career') go('profile'); }, [careerOff, at]);
  const go = (t: SettingsTab) => { setPicked(t); onTab?.(t); };
  // A double press on a "Sign in" lands on what it opened: the list from the Inbox's, the page from the Scoring row's. Opened any other
  // way, the list takes a press at once.
  const [held] = useState(() => !!bySignIn && byPress());
  const [signedIn, justSignedIn] = useOwnRedraw();
  const hold = (e: MouseEvent) => {
    const b = (e.target as Element).closest('button, a, label');
    if (!b || !justSignedIn({ detail: e.detail, currentTarget: b })) return;
    e.preventDefault();
    e.stopPropagation();
  };
  // The Claude account is on the Accounts page in the desktop app only (`ClaudeAccount`): the row names it then.
  const shell = !!useHealth().data?.shell;
  const claude = !!useAiAuth(shell).data && shell;
  // The list says when the extension waits on the person.
  const ext = useExtension();
  const extNote = ext.state === 'not-installed' ? 'Not installed yet' : ext.state === 'connect' ? 'Not connected yet' : ext.state === 'connected' && ext.update ? 'Update ready' : undefined;
  // The desktop app: the row says whether a code was ever used. Blank until that is known (loading, or the read failed).
  const pairing = useExtensionPairing(shell).data;
  const pairNote = pairing?.lastUsedAt ? copy.extension.pairing.noteConnected : pairing?.lastUsedAt === null ? copy.extension.pairing.noteNotUsed : '\u00a0';

  const pane = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const title = PAGES.find(([id]) => id === page)![1];
  // On a phone the list and a page replace each other: focus goes to the page's title, and back to the row it was opened from.
  const was = useRef({ open, page });
  useEffect(() => {
    const before = was.current;
    was.current = { open, page };
    if (before.page !== page) {
      pane.current?.scrollTo?.(0, 0);
      // A button inside the page opened another one: its focus went with it.
      if (focusLost(null)) pane.current?.querySelector<HTMLElement>('h2')?.focus();
    }
    if (!compact || before.open === open) return;
    // Focus already in what now shows (the screen turned) stays where it is.
    if ((open ? pane.current : list.current)?.contains(document.activeElement)) return;
    (open ? pane.current?.querySelector<HTMLElement>('h2') : list.current?.querySelector<HTMLElement>(`[data-page="${before.page}"]`))?.focus();
  }, [open, page, compact]);
  const pick = (t: PageId) => {
    if (t === at) return;
    // A phone's page stands on a history entry of its own, so the browser's Back returns to the list. (The App writes its address into it.)
    if (compact && onTab) {
      const state = window.history.state as { n?: number } | null;
      window.history.pushState({ ...state, n: (state?.n ?? 0) + 1, jhSet: true }, '');
    }
    go(t);
  };
  const back = () => { if ((window.history.state as { jhSet?: boolean } | null)?.jhSet) window.history.back(); else go('list'); };

  return (
    <div className={cn('flex bg-card', compact ? 'min-h-full flex-col' : 'h-full min-h-0')}>
      {/* `relative` on both boxes: the sr-only text inside them is absolutely placed, and against the page instead of the box it would stretch the document on a long page. */}
      <div ref={list} className={cn(compact ? (open ? 'hidden' : '') : 'relative w-70 max-w-[40%] shrink-0 overflow-auto border-r')}>
        <h2 tabIndex={-1} data-focus-home={(compact && !open) || undefined} className={cn(compact ? 'sr-only' : 'border-b px-4 py-4 text-xl font-semibold outline-none')}>Settings</h2>
        <nav aria-label="Settings pages">
          {PAGES.filter(([id]) => id !== 'career' || career?.on).map(([id, name, hint]) => (
            <button key={id} ref={held ? justOpened : undefined} type="button" data-page={id} aria-current={!compact && id === page ? 'page' : undefined} onClick={() => pick(id)}
              className={cn('flex w-full items-center gap-2 border-b px-4 py-2.5 text-left text-sm wrap-anywhere', !compact && id === page ? 'bg-accent' : 'hover:bg-muted')}>
              <span className="min-w-0 flex-1"><span className="block font-semibold">{name}{id === 'career' && count > 0 && <span className="ml-1.5 rounded-full bg-mid-soft px-2 py-px text-xs text-mid">{count}<span className="sr-only"> to settle</span></span>}</span><span className={cn('block', id === 'extension' && extNote ? 'text-mid' : 'text-muted-foreground')}>{id === 'extension' && extNote ? extNote : id === 'extension' && shell ? pairNote : id === 'integrations' && claude ? `${hint}, Claude` : hint}</span></span>
              {compact && <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
            </button>
          ))}
        </nav>
      </div>
      {open && (
        <div ref={pane} onClickCapture={hold} className={cn('relative min-w-0 flex-1', !compact && 'min-h-0 overflow-auto')}>
          {compact && <div className="border-b px-1 py-1"><Button variant="ghost" className="h-11" data-settings-back onClick={back}><ChevronLeftIcon aria-hidden />Settings</Button></div>}
          {/* Outline buttons are white with a border, as in the prototype. */}
          <div key={page} className="mx-auto w-full max-w-3xl px-4 py-3 [&_[data-variant=outline]:not(:hover):not([aria-expanded=true])]:bg-card">
            {/* My skills has its own heading row, with its button. `learned`: what a job's "See what the scorer learned" looks for. */}
            {page !== 'skills' && <div id={page === 'learned' ? 'learning' : undefined} data-mark className="rounded-lg">
              <h2 tabIndex={-1} data-focus-home className="py-2 text-xl font-semibold outline-none">{title}</h2>
              {page === 'learned' && <Learning onInbox={onInbox} />}
            </div>}
            {page === 'skills' && <MySkills onResume={onResume ?? (() => go('profile'))} />}
            {page === 'profile' && <ProfilePage onCareer={() => { signedIn(); pick('career'); }} />}
            {page === 'career' && !careerOff && <MyCareer onAccounts={() => { signedIn(); pick('integrations'); }} />}
            {page === 'scoring' && <ScoringPage onSignIn={() => { signedIn(); pick('integrations'); }} />}
            {page === 'apply' && <Answers />}
            {page === 'integrations' && <><IntegrationsPage /><div className={WRAP}><ClaudeAccount /></div></>}
            {page === 'ai-tools' && <AiToolsPage openAdd={addSource} onOpened={onAddSourceDone} />}
            {page === 'app' && <AppSettings />}
            {page === 'extension' && <ExtensionSettings />}
            {page === 'labs' && <LabsSettings onResumes={onResumes} />}
          </div>
        </div>
      )}
    </div>
  );
}
