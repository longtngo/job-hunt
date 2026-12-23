import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from 'cn';
import { api } from '@/api/client';
import { useAiAuth, useApplyEnabled, useBrowser, useHealth, useInstallBrowser, useProfile, useUploadResume, type BrowserState } from '@/api/hooks';
import { Spin } from '@/features/applying/StepList';
import { LoadingScreen } from '@/features/shell/StateScreens';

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
const Note = ({ tone, children }: { tone: keyof typeof NOTE_TONE; children: React.ReactNode }) => (
  <div className={cn('rounded-lg px-3.5 py-2.5 text-sm', NOTE_TONE[tone])}>{children}</div>
);

/** What the sign-in shows while it is not signed in: the button, or the waiting, paste, cancelled and failed states. `intro` goes with the button. */
export function SignInBody({ s, intro, label = 'Sign in with Claude', size = 'lg' }: { s: SignInState; intro?: React.ReactNode; label?: string; size?: 'default' | 'sm' | 'lg' }) {
  const [code, setCode] = useState('');
  const button = (text = label) => <Button size={size} disabled={s.busy} onClick={() => void s.start()}>{text}</Button>;
  if (s.phase === 'waiting') return (
    <div className="grid gap-2.5">
      <p className="flex items-center gap-2 font-medium" role="status"><Spin /> Finish signing in in your browser...</p>
      <p className="text-muted-foreground">A Claude page opened in your browser. Come back here when you are done.</p>
      <div><Button variant="ghost" size={size} onClick={s.cancel}>Cancel</Button></div>
    </div>
  );
  if (s.phase === 'paste') return (
    <form className="grid gap-2.5" onSubmit={(e) => { e.preventDefault(); if (code.trim() && !s.sent) void s.submit(code); }}>
      <p className="font-semibold">Didn't come back? Paste the code from your browser</p>
      {s.manualUrl && <p className="text-sm"><a className="text-primary underline underline-offset-4" href={s.manualUrl} target="_blank" rel="noreferrer">Open the Claude sign-in page</a></p>}
      <div className="flex flex-wrap gap-2">
        <Input className="max-w-xs" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste the code here" aria-label="Code from your browser" autoComplete="off" spellCheck={false} />
        <Button type="submit" size={size} disabled={!code.trim() || s.sent}>{s.sent ? 'Checking...' : 'Continue'}</Button>
      </div>
      {s.wrong && <Note tone="bad"><div role="alert"><b>That code didn't work.</b><br />Check that you copied all of it and paste it again, or start again to get a new one.</div></Note>}
      <div className="flex gap-2">
        <Button type="button" variant="ghost" size={size} onClick={s.cancel}>Cancel</Button>
        {s.wrong && <Button type="button" variant="outline" size={size} disabled={s.busy} onClick={() => void s.start()}>Start again</Button>}
      </div>
    </form>
  );
  if (s.phase === 'cancelled') return (
    <div className="grid justify-items-start gap-2.5"><Note tone="neutral">Sign-in was cancelled. Nothing was changed.</Note>{button()}</div>
  );
  if (s.phase === 'failed') return (
    <div className="grid justify-items-start gap-2.5">
      <Note tone="bad"><div role="alert">{s.error}</div></Note>
      {button('Try again')}
    </div>
  );
  return <div className="grid justify-items-start gap-2.5">{intro}{button()}</div>;
}

const TONE = { hi: 'bg-hi-soft text-hi', lo: 'bg-lo-soft text-lo', mu: 'bg-muted text-muted-foreground' };
export const Check = () => <svg aria-hidden width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8.5l3.2 3.2L13 4.8" /></svg>;
const Ok = ({ children }: { children: React.ReactNode }) => <p className="flex items-center gap-1.5 font-semibold text-hi"><Check /> {children}</p>;

function Step({ n, title, chip, tone, done, children }: { n: number; title: string; chip: string; tone: keyof typeof TONE; done: boolean; children: React.ReactNode }) {
  return (
    <article className="rounded-xl border bg-card p-4">
      <div className="mb-2 flex items-center gap-2.5">
        <span className={cn('inline-grid size-6 place-items-center rounded-full bg-muted text-[13px] font-bold', done && 'bg-primary text-primary-foreground')}>{done ? <Check /> : n}</span>
        <h2 className="flex-1 text-base font-semibold">{title}</h2>
        <span className={cn('rounded-full px-2 py-px text-xs font-semibold', TONE[tone])}>{chip}</span>
      </div>
      <div className="grid gap-2.5 pl-[34px]">{children}</div>
    </article>
  );
}

export const Bar = ({ percent }: { percent: number | null }) => (
  <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Browser download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
    <i className={cn('block h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none', percent == null && 'w-1/3 animate-pulse')} style={percent == null ? undefined : { width: `${percent}%` }} />
  </div>
);

function BrowserBody({ b, retry, applyOn }: { b: BrowserState; retry: () => void; applyOn: boolean }) {
  if (b.installed) return <Ok>Browser ready</Ok>;
  if (b.error === 'disk') return (
    <>
      <Note tone="warn"><b>Needs about 900 MB free.{b.freeBytes != null && ` You have ${Math.floor(b.freeBytes / 1024 ** 2)} MB.`}</b><br />Empty the Trash or delete files you no longer need, then try again.</Note>
      <div><Button size="lg" onClick={retry}>Try again</Button></div>
    </>
  );
  if (b.error === 'install') return (
    <>
      <Note tone="bad"><b>The download stopped.</b><br />Check your internet connection, then try again.</Note>
      <div><Button size="lg" onClick={retry}>Try again</Button></div>
    </>
  );
  // 'config': nothing a retry fixes, so no button.
  if (b.error) return <Note tone="bad"><b>job-hunt cannot set up its browser.</b><br />Quit job-hunt and open it again.</Note>;
  return (
    <div className="grid gap-2.5">
      <p className="text-muted-foreground">job-hunt uses its own private browser to {applyOn ? 'fill in applications' : 'read job posts'}. It is downloaded once.</p>
      <Bar percent={b.percent} />
      <p className="text-[13px] text-muted-foreground">{b.percent == null ? 'Starting the download' : <><b>{b.percent}</b>%</>} - about 200 MB, one time</p>
    </div>
  );
}

function ResumeBody({ file, up }: { file: string | null; up: ReturnType<typeof useUploadResume> }) {
  const pick = useRef<HTMLInputElement>(null);
  const send = (f?: File) => { if (f) up.mutate(f); };
  const input = <input ref={pick} type="file" className="sr-only" tabIndex={-1} aria-label="Resume file" accept=".pdf,.docx" onChange={(e) => { send(e.target.files?.[0]); e.target.value = ''; }} />;
  if (up.isPending) return <><p className="flex items-center gap-2 font-medium" role="status"><Spin /> Reading {up.variables?.name}...</p><Bar percent={null} /></>;
  const err = up.isError && <p className="text-sm text-destructive" role="alert">{up.error.message}</p>;
  if (file) return <><div className="flex flex-wrap items-center gap-3"><span className="rounded-full bg-muted px-2.5 py-0.5 text-sm">{file}</span><Button variant="outline" onClick={() => pick.current?.click()}>Replace</Button>{input}</div>{err}</>;
  return (
    <>
      <div className="grid justify-items-center gap-1 rounded-xl border-[1.5px] border-dashed bg-muted/45 p-[18px] text-center" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); send(e.dataTransfer.files[0]); }}>
        <span className="font-semibold">Drop your resume here</span>
        <span className="text-[13px] text-muted-foreground">PDF or Word (.docx)</span>
        <Button variant="outline" onClick={() => pick.current?.click()}>Choose a file</Button>
        {input}
      </div>
      {err}
      <p className="text-[13px] text-muted-foreground">job-hunt reads it to work out how well each job fits you.</p>
    </>
  );
}

/** The setup page: three cards in any order, then Go to Inbox. */
export function FirstRun({ onDone }: { onDone: () => void }) {
  const applyOn = useApplyEnabled(); // off (also while loading): the setup copy does not mention applications
  const signin = useSignIn();
  const auth = useAiAuth(true);
  const browser = useBrowser(true);
  const profile = useProfile();
  const install = useInstallBrowser();
  const up = useUploadResume();
  // The download starts by itself, once per visit: a failed one waits for its Try again.
  const tried = useRef(false);
  const b = browser.data;
  useEffect(() => {
    if (!b || b.installed || b.installing || b.error || tried.current) return;
    tried.current = true;
    void install();
  }, [b, install]);

  if (auth.isPending || browser.isPending || profile.isPending) return <LoadingScreen />;
  const signedIn = auth.data?.loggedIn === true; // anything else (an error, an odd answer) is not signed in
  const browserOk = b?.installed === true;
  const file = profile.data?.resumeFile ?? null;
  const left = [!signedIn && 'sign in', !browserOk && 'the browser download', !file && 'your resume'].filter(Boolean);
  const waiting = signin.phase === 'waiting' || signin.phase === 'paste';
  const signChip = signedIn ? ['Done', 'hi'] as const : signin.phase === 'failed' || signin.wrong ? ['Needs attention', 'lo'] as const : waiting ? ['Waiting', 'mu'] as const : ['To do', 'mu'] as const;
  const browserChip = browserOk ? ['Done', 'hi'] as const : b?.error ? ['Needs attention', 'lo'] as const : ['Downloading', 'mu'] as const;
  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center gap-2 border-b bg-card px-4 py-2.5">
        <img src="/icon.svg" alt="" width={26} height={26} />
        <span className="text-base font-bold">Job hunt</span>
      </header>
      <main className="mx-auto w-full max-w-[720px] px-4 pb-12 pt-8">
        <h1 className="text-[22px] font-semibold">Set up job-hunt</h1>
        <p className="mt-1 text-muted-foreground">Three things, in any order. The browser downloads by itself while you do the others.</p>
        <div className="my-5 grid gap-3">
          <Step n={1} title="Sign in with Claude" chip={signChip[0]} tone={signChip[1]} done={signedIn}>
            {signedIn
              ? <Ok>{auth.data?.email ? `Signed in as ${auth.data.email}` : 'Signed in'}</Ok>
              : <SignInBody s={signin} intro={<p className="text-muted-foreground">job-hunt uses your Claude account to {applyOn ? 'read job posts and write your applications' : 'read and score job posts'}. You sign in on Claude's own page, never here.</p>} />}
          </Step>
          <Step n={2} title="Get the browser ready" chip={browserChip[0]} tone={browserChip[1]} done={browserOk}>
            <BrowserBody applyOn={applyOn} b={b ?? { installed: false, installing: false, percent: null, error: null }} retry={() => void install()} />
          </Step>
          <Step n={3} title="Add your resume" chip={up.isPending ? 'Reading' : file ? 'Done' : 'To do'} tone={file && !up.isPending ? 'hi' : 'mu'} done={!!file && !up.isPending}>
            <ResumeBody file={file} up={up} />
          </Step>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button size="lg" disabled={left.length > 0} onClick={onDone}>Go to Inbox</Button>
          {left.length > 0 && <span className="text-[13px] text-muted-foreground">Still to do: {left.join(', ')}.</span>}
        </div>
      </main>
    </div>
  );
}

const OPENING = 'Opening the folder...';

/** Settings, desktop app only: who job-hunt is signed in as, Sign out of Claude (asks first), and how to remove the app. */
export function ClaudeAccount() {
  const qc = useQueryClient();
  const shell = !!useHealth().data?.shell;
  const auth = useAiAuth(shell).data;
  const applyOn = useApplyEnabled(); // off: the sign-out notes do not mention Apply for me
  const signin = useSignIn(shell);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!shell || !auth) return null;
  const signOut = () => {
    setError(null);
    api('POST', 'ai/auth/logout').then(() => { setAsking(false); void qc.invalidateQueries({ queryKey: ['ai-auth'] }); void qc.invalidateQueries({ queryKey: ['jobs'] }); }, (e: Error) => setError(e.message));
  };
  return (
    <section className="mb-4 rounded-xl border bg-card p-4">
        <h2 className="text-base font-semibold">Claude account</h2>
        <p className="mb-3 text-sm text-muted-foreground">job-hunt uses this to {applyOn ? 'read jobs and write applications' : 'read and score job posts'}.</p>
        {auth.loggedIn ? (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-48 flex-1"><span className="rounded-full bg-hi-soft px-2 py-px text-xs font-semibold text-hi">Signed in</span>{auth.email && <span className="ml-1.5 text-muted-foreground">{auth.email}</span>}</div>
              <Button variant="destructive" onClick={() => setAsking(true)} disabled={asking}>Sign out of Claude</Button>
            </div>
            {asking && (
              <div className="mt-3 rounded-lg bg-lo-soft p-3.5">
                <p><b>Sign out of Claude?</b>{applyOn && ' Apply for me will pause until you sign in again.'} Your jobs and resume stay.</p>
                {error && <p className="mt-2 text-sm text-destructive" role="alert">{error}</p>}
                <div className="mt-2.5 flex gap-2"><Button onClick={signOut}>Sign out</Button><Button variant="outline" onClick={() => { setAsking(false); setError(null); }}>Stay signed in</Button></div>
              </div>
            )}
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
