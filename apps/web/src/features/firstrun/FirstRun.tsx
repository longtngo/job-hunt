import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from 'cn';
import { TriangleAlert } from 'lucide-react';
import { api } from '@/api/client';
import { useAiAuth, useApplyEnabled, useBrowser, useHealth, useInstallBrowser, useProfile, useUploadResume, type BrowserState } from '@/api/hooks';
import { Spin } from '@/features/applying/StepList';
import { LoadingScreen } from '@/features/shell/StateScreens';
import { BOX, CONTROL, useKeepFocus, WARN } from '@/features/profile/SettingRow';
import { focusLost, focusShown } from '@/lib/return-focus';

/** After this long without the browser coming back, the paste-code box shows. */
export const PASTE_AFTER_MS = 60_000;

type Phase = 'idle' | 'waiting' | 'paste' | 'cancelled' | 'failed'; // 'failed': the API refused (error text shown); a wrong code stays in 'paste' with `wrong`
const https = (u: string | null | undefined): u is string => !!u && /^https:\/\/\S+$/.test(u);

/** The sign-in flow, shared by the setup page, the signed-out banner and Settings. */
export function useSignIn(enabled = true) {
  const qc = useQueryClient();
  const [phase, setPhase] = useState<Phase>('idle');
  const [manualUrl, setManualUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null); // the server's words when a request was refused (phase 'failed')
  const [wrong, setWrong] = useState(false); // the CLI refused the last code and still waits for another
  const [sent, setSent] = useState<{ errors: number } | null>(null); // a code is out; the CLI's answer is one more error line, or loggedIn
  const [busy, setBusy] = useState(false);
  const open = phase === 'waiting' || phase === 'paste';
  const authQ = useAiAuth(enabled, open);
  const auth = authQ.data;
  const openedAt = useRef(0); // when the API said a sign-in was open; a status older than that says nothing about it

  useEffect(() => {
    if (phase !== 'waiting') return;
    const t = setTimeout(() => setPhase('paste'), PASTE_AFTER_MS);
    return () => clearTimeout(t);
  }, [phase]);
  useEffect(() => {
    if (!open || !auth) return;
    // Signed in wins over any error count (the CLI may print to stderr while it succeeds).
    if (auth.loggedIn) { setPhase('idle'); setSent(null); setWrong(false); void qc.invalidateQueries({ queryKey: ['jobs'] }); }
    // The API's CLI ended on its own (its 5-minute cap): nothing is waiting for the browser or a code any more.
    else if (auth.loginOpen === false && authQ.dataUpdatedAt > openedAt.current) { setPhase('idle'); setSent(null); setWrong(false); }
    // The CLI stays open after a wrong code and counts each error line it prints, so one more than at send time is a refusal, even
    // when the text is the same as the last one.
    else if (sent && (auth.errors ?? 0) > sent.errors) { setWrong(true); setSent(null); }
  }, [auth, authQ.dataUpdatedAt, open, sent, qc]);

  const fail = (e: unknown) => { setError(e instanceof Error ? e.message : String(e)); setPhase('failed'); };
  return {
    phase, manualUrl, error, busy, wrong, sent: !!sent,
    start: async () => {
      setBusy(true); setError(null); setSent(null); setWrong(false);
      try {
        await qc.cancelQueries({ queryKey: ['ai-auth'] }); // a status asked before the new sign-in began must not land after it
        const r = await api<{ url: string | null; manualUrl: string | null }>('POST', 'ai/auth/login');
        openedAt.current = Date.now();
        // Only an https link is opened; the shell hands it to the system browser.
        if (https(r.url)) window.open(r.url, '_blank');
        setManualUrl(https(r.manualUrl) ? r.manualUrl : null);
        setPhase(https(r.url) ? 'waiting' : 'paste');
      } catch (e) { fail(e); } finally { setBusy(false); }
    },
    cancel: () => { setPhase('cancelled'); setSent(null); setWrong(false); api('POST', 'ai/auth/login/cancel').catch(() => undefined); },
    submit: async (code: string) => {
      setError(null); setWrong(false);
      const errors = auth?.errors ?? 0;
      try { await api('POST', 'ai/auth/login/code', { code: code.trim() }); setSent({ errors }); } catch (e) { fail(e); }
    },
  };
}
type SignInState = ReturnType<typeof useSignIn>;

export const NOTE_TONE = { warn: 'bg-mid-soft', bad: 'bg-lo-soft', neutral: 'bg-muted' };
/** Amber: something failed. */
const Note = ({ children }: { children: React.ReactNode }) => (
  <div role="alert" className={cn(WARN, 'flex gap-2 justify-self-stretch wrap-anywhere')}><TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /><div className="min-w-0">{children}</div></div>
);

/** What the sign-in shows while it is not signed in: the button, or the waiting, paste, cancelled and failed states. `intro` goes with the button. */
export function SignInBody({ s, intro, label = 'Sign in with Claude', size = 'lg', className }: { s: SignInState; intro?: React.ReactNode; label?: string; size?: 'default' | 'sm' | 'lg'; className?: string }) {
  const [code, setCode] = useState('');
  const button = (text = label) => <Button size={size} className={className} disabled={s.busy} onClick={() => void s.start()}>{text}</Button>;
  if (s.phase === 'waiting') return (
    <div className="grid gap-2.5">
      <p className="flex items-center gap-2 font-medium" role="status"><Spin /> Finish signing in in your browser...</p>
      <p className="text-muted-foreground">A Claude page opened in your browser. Come back here when you are done.</p>
      <div><Button variant="ghost" size={size} className={className} onClick={s.cancel}>Cancel</Button></div>
    </div>
  );
  if (s.phase === 'paste') return (
    <form className="grid gap-2.5" onSubmit={(e) => { e.preventDefault(); if (code.trim() && !s.sent) void s.submit(code); }}>
      <p className="font-semibold">Didn't come back? Paste the code from your browser</p>
      {s.manualUrl && <p className="text-sm"><a className="inline-flex items-center text-primary underline underline-offset-4 max-[839px]:min-h-11" href={s.manualUrl} target="_blank" rel="noreferrer">Open the Claude sign-in page</a></p>}
      <div className="flex flex-wrap gap-2">
        <Input className={cn('max-w-xs', className && [className, BOX])} value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste the code here" aria-label="Code from your browser" autoComplete="off" spellCheck={false} />
        <Button type="submit" size={size} className={className} disabled={!code.trim() || s.sent}>{s.sent ? 'Checking...' : 'Continue'}</Button>
      </div>
      {s.wrong && <Note><b>That code didn't work.</b><br />Check that you copied all of it and paste it again, or start again to get a new one.</Note>}
      <div className="flex gap-2">
        <Button type="button" variant="ghost" size={size} className={className} onClick={s.cancel}>Cancel</Button>
        {s.wrong && <Button type="button" variant="outline" size={size} className={className} disabled={s.busy} onClick={() => void s.start()}>Start again</Button>}
      </div>
    </form>
  );
  if (s.phase === 'cancelled') return (
    <div className="grid justify-items-start gap-2.5"><p className="text-muted-foreground">Sign-in was cancelled. Nothing was changed.</p>{button()}</div>
  );
  if (s.phase === 'failed') return (
    <div className="grid justify-items-start gap-2.5">
      <Note>{s.error}</Note>
      {button('Try again')}
    </div>
  );
  return <div className="grid justify-items-start gap-2.5">{intro}{button()}</div>;
}

export const Check = () => <svg aria-hidden width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8.5l3.2 3.2L13 4.8" /></svg>;

/** The buttons of this page: taller in the phone layout, and they wrap at large text. */
const BTN = cn(CONTROL, 'h-auto! min-h-9 max-w-full whitespace-normal max-[839px]:min-h-11 [@media(height<480px)]:min-h-11');

/** One step on its own line: done, or its number; then what it needs. */
function Step({ n, title, done, action, children }: { n: number; title: string; done: boolean; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <li data-mark className="flex flex-wrap items-start gap-x-4 gap-y-2 border-t py-4 max-[839px]:gap-x-3">
      <span aria-hidden="true" className={cn('flex size-6 shrink-0 items-center justify-center rounded-md text-xs font-semibold', done ? 'text-hi' : 'bg-muted')}>{done ? <Check /> : n}</span>
      <div className="grid min-w-0 flex-1 basis-[min(12rem,60%)] justify-items-start gap-2.5">
        <h2 tabIndex={-1} className="text-base font-semibold outline-none">{title}{done && <span className="sr-only"> (done)</span>}</h2>
        {children}
      </div>
      {action}
    </li>
  );
}

export const Bar = ({ percent }: { percent: number | null }) => (
  <div className="h-2 w-full max-w-72 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Browser download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
    <i className={cn('block h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none', percent == null && 'w-1/3 animate-pulse')} style={percent == null ? undefined : { width: `${percent}%` }} />
  </div>
);

function BrowserBody({ b, retry, applyOn, main }: { b: BrowserState; retry: () => void; applyOn: boolean; main: boolean }) {
  if (b.installed) return <p className="text-muted-foreground">Browser ready</p>;
  const again = <Button className={BTN} variant={main ? 'default' : 'outline'} onClick={retry}>Try again</Button>;
  if (b.error === 'disk') return (
    <>
      <Note><b>Needs about 900 MB free.{b.freeBytes != null && ` You have ${Math.floor(b.freeBytes / 1024 ** 2)} MB.`}</b><br />Empty the Trash or delete files you no longer need, then try again.</Note>
      {again}
    </>
  );
  if (b.error === 'install') return (
    <>
      <Note><b>The download stopped.</b><br />Check your internet connection, then try again.</Note>
      {again}
    </>
  );
  // 'config': nothing a retry fixes, so no button.
  if (b.error) return <Note><b>job-hunt cannot set up its browser.</b><br />Quit job-hunt and open it again.</Note>;
  return (
    <>
      <p className="text-muted-foreground">job-hunt uses its own private browser to {applyOn ? 'fill in applications' : 'read job posts'}. It is downloaded once.</p>
      <Bar percent={b.percent} />
      <p className="text-muted-foreground">{b.percent == null ? 'Starting the download' : <><b>{b.percent}</b>%</>} - about 200 MB, one time</p>
    </>
  );
}

/** A read the page needs that failed: said here, since the app's own messages are not drawn on this page. */
const Failed = ({ what, retry }: { what: string; retry: () => void }) => (
  <>
    <Note>{what}</Note>
    <Button variant="outline" className={BTN} onClick={retry}>Try again</Button>
  </>
);

function ResumeBody({ file, up, main, pick }: { file: string | null; up: ReturnType<typeof useUploadResume>; main: boolean; pick: React.RefObject<HTMLInputElement | null> }) {
  const send = (f?: File) => { if (f) up.mutate(f); };
  const input = <input ref={pick} type="file" className="sr-only" tabIndex={-1} aria-label="Resume file" accept=".pdf,.docx" onChange={(e) => { send(e.target.files?.[0]); e.target.value = ''; }} />;
  if (up.isPending) return <><p className="flex items-center gap-2 font-medium wrap-anywhere" role="status"><Spin /> Reading {up.variables?.name}...</p><Bar percent={null} /></>;
  const err = up.isError && <Note>{up.error.message}</Note>;
  if (file) return <><p className="text-muted-foreground wrap-anywhere"><span>{file}</span> read.</p>{input}{err}</>;
  return (
    <>
      <p className="text-muted-foreground">PDF or Word (.docx). job-hunt reads it to work out how well each job fits you.</p>
      {err}
      <div className="flex w-full flex-wrap items-center justify-center gap-3 rounded-lg border border-dashed border-input p-5 text-center" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); send(e.dataTransfer.files[0]); }}>
        <Button variant={main ? 'default' : 'outline'} className={BTN} onClick={() => pick.current?.click()}>Choose file</Button>
        <span className="text-muted-foreground">or drop it here</span>
        {input}
      </div>
    </>
  );
}

/** Sign out of Claude, asked first. */
function useSignOut() {
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stay = () => { setAsking(false); setError(null); };
  const signOut = () => {
    setError(null);
    api('POST', 'ai/auth/logout').then(() => { setAsking(false); void qc.invalidateQueries({ queryKey: ['ai-auth'] }); void qc.invalidateQueries({ queryKey: ['jobs'] }); }, (e: Error) => setError(e.message));
  };
  return { asking, error, ask: () => setAsking(true), stay, signOut };
}

function SignOutAsk({ s, applyOn }: { s: ReturnType<typeof useSignOut>; applyOn: boolean }) {
  return (
    <div className="mt-3 justify-self-stretch rounded-lg bg-mid-soft p-3.5">
      <p><b>Sign out of Claude?</b>{applyOn && ' Apply for me will pause until you sign in again.'} Your jobs and resume stay.</p>
      {s.error && <p className="mt-2 text-sm text-destructive" role="alert">{s.error}</p>}
      <div className="mt-2.5 flex flex-wrap gap-2"><Button className={BTN} variant="outline" onClick={s.signOut}>Sign out</Button><Button className={BTN} variant="outline" onClick={s.stay}>Stay signed in</Button></div>
    </div>
  );
}

/** The setup page: three steps in any order, then Go to Inbox. */
export function FirstRun({ onDone }: { onDone: () => void }) {
  const applyOn = useApplyEnabled(); // off (also while loading): the setup copy does not mention applications
  const signin = useSignIn();
  const auth = useAiAuth(true);
  const browser = useBrowser(true);
  const profile = useProfile();
  const install = useInstallBrowser();
  const up = useUploadResume();
  const out = useSignOut();
  const keep = useKeepFocus();
  const pick = useRef<HTMLInputElement>(null);
  // The download starts by itself, once per visit: a failed one waits for its Try again.
  const tried = useRef(false);
  const b = browser.data;
  useEffect(() => {
    if (!b || b.installed || b.installing || b.error || tried.current) return;
    tried.current = true;
    void install();
  }, [b, install]);

  // The first load only: a later retry is `pending` again while a read has nothing, and swapping the page out drops a typed code.
  if (!auth.isFetched || !browser.isFetched || !profile.isFetched) return <LoadingScreen />;
  const signedIn = auth.data?.loggedIn === true; // anything else (an error, an odd answer) is not signed in
  const browserOk = b?.installed === true;
  const file = profile.data?.resumeFile ?? null;
  const haveFile = !!file && !up.isPending;
  const left = [!signedIn && 'sign in', !browserOk && 'the browser download', !file && 'your resume'].filter(Boolean);
  // One filled button: the first step that waits on the person, else Go to Inbox.
  const main = !signedIn ? 'sign' : b?.error && b.error !== 'config' ? 'browser' : !file ? 'resume' : 'go';
  return (
    <div ref={keep.ref} className="flex min-h-screen flex-col bg-card text-sm">
      <header className="flex items-center gap-2 border-b bg-card px-4 py-2.5">
        <img src="/icon.svg" alt="" width={26} height={26} />
        <span className="text-base font-bold">Job hunt</span>
      </header>
      <main className="mx-auto w-full max-w-[720px] px-4 pb-12 pt-6 wrap-anywhere">
        <h1 tabIndex={-1} data-focus-home className="text-xl font-semibold outline-none">Set up job-hunt</h1>
        <p className="mt-1 text-muted-foreground">Three things, in any order. The browser downloads by itself while you do the others.</p>
        <ol className="my-5">
          <Step n={1} title="Sign in with Claude" done={signedIn} action={signedIn && !out.asking && <Button variant="ghost" className={BTN} onClick={out.ask}>Sign out</Button>}>
            {signedIn
              ? <><p className="text-muted-foreground">{auth.data?.email ? `Signed in as ${auth.data.email}` : 'Signed in'}</p>{out.asking && <SignOutAsk s={out} applyOn={applyOn} />}</>
              : <SignInBody s={signin} size="default" className={BTN} intro={<p className="text-muted-foreground">job-hunt uses your Claude account to {applyOn ? 'read job posts and write your applications' : 'read and score job posts'}. You sign in on Claude's own page, never here.</p>} />}
          </Step>
          <Step n={2} title="Get the browser ready" done={browserOk}>
            {!b && browser.errorUpdateCount > 0
              ? <Failed what="Couldn't check the browser." retry={() => void browser.refetch()} />
              : <BrowserBody applyOn={applyOn} main={main === 'browser'} b={b ?? { installed: false, installing: false, percent: null, error: null }} retry={() => void install()} />}
          </Step>
          <Step n={3} title="Add your resume" done={haveFile} action={haveFile && <Button variant="ghost" className={BTN} onClick={() => pick.current?.click()}>Replace</Button>}>
            {!profile.data && profile.errorUpdateCount > 0
              ? <Failed what="Couldn't load your resume." retry={() => void profile.refetch()} />
              : <ResumeBody file={file} up={up} main={main === 'resume'} pick={pick} />}
          </Step>
        </ol>
        <div className="flex flex-wrap items-center gap-3">
          {/* The page goes with the button: focus goes on to what the app shows. */}
          <Button variant={left.length ? 'outline' : 'default'} className={BTN} disabled={left.length > 0} onClick={() => { onDone(); setTimeout(() => { if (focusLost(null)) focusShown(); }, 150); }}>Go to Inbox</Button>
          <span role="status" className="text-muted-foreground">{left.length > 0 ? `Still to do: ${left.join(', ')}.` : 'All done.'}</span>
        </div>
      </main>
    </div>
  );
}

const OPENING = 'Opening the folder...';

/** Settings, desktop app only: who job-hunt is signed in as, Sign out of Claude (asks first), and how to remove the app. */
export function ClaudeAccount() {
  const shell = !!useHealth().data?.shell;
  const auth = useAiAuth(shell).data;
  const applyOn = useApplyEnabled(); // off: the sign-out notes do not mention Apply for me
  const signin = useSignIn(shell);
  const out = useSignOut();
  if (!shell || !auth) return null;
  return (
    <section className="mb-4 rounded-xl border bg-card p-4">
        <h2 className="text-base font-semibold">Claude account</h2>
        <p className="mb-3 text-sm text-muted-foreground">job-hunt uses this to {applyOn ? 'read jobs and write applications' : 'read and score job posts'}.</p>
        {auth.loggedIn ? (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-48 flex-1"><span className="rounded-full bg-hi-soft px-2 py-px text-xs font-semibold text-hi">Signed in</span>{auth.email && <span className="ml-1.5 text-muted-foreground">{auth.email}</span>}</div>
              <Button variant="destructive" onClick={out.ask} disabled={out.asking}>Sign out of Claude</Button>
            </div>
            {out.asking && <SignOutAsk s={out} applyOn={applyOn} />}
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-48 flex-1"><span className="rounded-full bg-mid-soft px-2 py-px text-xs font-semibold text-mid">Signed out</span>{applyOn && <span className="ml-1.5 text-muted-foreground">Apply for me is paused.</span>}</div>
            <SignInBody s={signin} size="default" />
          </div>
        )}
    </section>
  );
}

/** How to take the desktop app off this computer; in a browser there is nothing to remove. */
export function RemoveApp() {
  // Set by the desktop app's preload only; a plain browser has none, so the button is not shown there.
  const jobHunt = (window as { jobHunt?: { openDataFolder: () => Promise<string | void> } }).jobHunt;
  const clearNote = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(clearNote.current), []);
  const [folderNote, setFolderNote] = useState<string | null>(null); // a short flash, or the OS's reason it did not open
  const shell = !!useHealth().data?.shell;
  if (!shell) return null;
  const openFolder = () => {
    clearTimeout(clearNote.current); // a stale clear must not wipe what this click shows
    setFolderNote(OPENING);
    jobHunt?.openDataFolder().then(
      (failed) => (failed ? setFolderNote(failed) : void (clearNote.current = setTimeout(() => setFolderNote(null), 2000))),
      () => setFolderNote('Could not open the folder'),
    );
  };
  return (
    <section className="py-3">
      <h2 className="text-base font-semibold">Remove job-hunt</h2>
      <p className="text-sm text-muted-foreground">To remove it, first sign out of Claude under Accounts (this removes the sign-in from your Keychain). Then click the job-hunt menu bar icon, turn off Start when I log in, and choose Quit job-hunt. Last, drag job-hunt from Applications to the Trash. Your jobs and resume stay in the data folder until you delete it.</p>
      {jobHunt && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button variant="outline" onClick={openFolder}>Open data folder</Button>
          {folderNote && <span role="status" className={cn('text-sm', folderNote === OPENING ? 'text-muted-foreground' : 'text-destructive')}>{folderNote}</span>}
        </div>
      )}
    </section>
  );
}
