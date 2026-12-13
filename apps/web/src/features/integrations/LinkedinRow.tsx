import { useEffect, useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { LINKEDIN_MAX, type LinkedinIntegration } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useLinkedinLogout, useLinkedinTask, useLinkedinText, useLostSave, usePutProfile, useUploadLinkedin } from '@/api/hooks';
import { ago } from '@/lib/format';
import { inputRefused } from '@/api/client';
import { RemoveDialog } from './RemoveDialog';

const date = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const dateTime = (ms: number) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const SOURCE = { linkedin: 'Read from LinkedIn', pdf: 'Added from a PDF', paste: 'Pasted' } as const;
export const CHIP = { ok: ['Logged in', 'bg-hi-soft text-hi'], expired: ['Login expired', 'bg-lo-soft text-lo'], none: ['No login', 'bg-muted text-muted-foreground'] } as const;
export const note = 'text-sm text-muted-foreground';

export const Part = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="mt-4 border-t pt-3"><h3 className="mb-1 text-sm font-semibold">{title}</h3>{children}</div>
);
export const Err = ({ e, id }: { e: unknown; id?: string }) => (e ? <p id={id} role="alert" className="mt-2 text-sm text-destructive">{e instanceof Error ? e.message : String(e)}</p> : null);

function Login({ li, onLogin }: { li: LinkedinIntegration; onLogin: () => void }) {
  const check = useLinkedinTask('check');
  const logout = useLinkedinLogout();
  const track = useLostSave();
  const { state, at, readOkAt } = li.login;
  const checking = li.task?.kind === 'check' && li.task.running;
  const failed = li.task?.kind === 'check' && !li.task.running ? li.task.error : undefined;
  // Each error shows inline, or as a toast once the page is gone.
  const run = (m: { mutateAsync: () => Promise<unknown> }, id: string, lost: string) => { check.reset(); logout.reset(); m.mutateAsync().catch(track(id, lost).failed); };
  return (
    <Part title="Login">
      {state === 'ok' && <p className={note}>Logged in, in the app's own browser.{at != null && ` Checked ${dateTime(at)}`}{readOkAt != null && `; last LinkedIn read worked ${ago(readOkAt, Math.round)}`}.</p>}
      {state === 'expired' && <div role="alert" className="rounded-lg bg-lo-soft px-3 py-2 text-sm text-lo">LinkedIn signed the app's browser out{at != null && ` (it asked to sign in at ${dateTime(at)})`}. LinkedIn job links fail until you log in again.</div>}
      {state === 'none' && <p className={note}>No login: LinkedIn job links are read without one, so most need Give PDF or text.</p>}
      {failed && <p className="mt-2 text-sm text-destructive">{failed}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {state === 'none' ? <Button variant="outline" onClick={onLogin}>Log in</Button> : (
          <>
            <Button variant={state === 'expired' ? 'default' : 'outline'} onClick={onLogin}>Log in again</Button>
            <Button variant="outline" disabled={check.isPending || checking} onClick={() => run(check, 'linkedin-check', "Couldn't check the LinkedIn login.")}>{checking ? 'Checking…' : 'Check now'}</Button>
            <Button variant="ghost" disabled={logout.isPending} onClick={() => run(logout, 'linkedin-logout', "Couldn't log out of LinkedIn.")}>Log out</Button>
          </>
        )}
      </div>
      <Err e={check.error ?? logout.error} />
    </Part>
  );
}

function Profile({ li }: { li: LinkedinIntegration }) {
  const read = useLinkedinTask('profile');
  const up = useUploadLinkedin();
  const put = usePutProfile();
  const track = useLostSave();
  const file = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null); // null: the paste box is closed
  const [removing, setRemoving] = useState(false);
  const txt = useLinkedinText(open);
  const p = li.profile;
  const loggedIn = li.login.state === 'ok';
  const reading = li.task?.kind === 'profile' && li.task.running;
  // A profile read that just stopped may have stored new text: refetch it (and the profile) so View text shows it.
  const qc = useQueryClient();
  const wasReading = useRef(reading);
  useEffect(() => {
    if (wasReading.current && !reading) void qc.invalidateQueries({ queryKey: ['profile'] });
    wasReading.current = reading;
  }, [reading, qc]);
  const failed = li.task?.kind === 'profile' && !li.task.running ? li.task.error : undefined;
  const busy = up.isPending || put.isPending;
  const err = up.error ?? put.error ?? read.error;
  const saveShown = !!put.error; // clear() resets all three on each action, so a shown put.error is the only one
  // Each action starts clean: an earlier error must not outlive a later success or a Cancel.
  const clear = () => { up.reset(); put.reset(); read.reset(); };
  const tooLong = (draft?.length ?? 0) > LINKEDIN_MAX;
  const longId = useId();
  const saveErrId = useId();
  return (
    <Part title="Your profile (optional)">
      <p className={note}>
        {p ? `${p.source ? SOURCE[p.source] : 'Added'}${p.addedAt != null ? ` ${date(p.addedAt)}` : ''} (${p.chars.toLocaleString()} characters). Used for fit scoring.` : 'Not added. Your resume is enough; this adds detail for fit scoring.'}
      </p>
      {reading && <p className={`mt-2 ${note}`}>Reading your LinkedIn profile. This can take a few minutes because of the pause between LinkedIn visits.</p>}
      {failed && <p className="mt-2 text-sm text-destructive">{failed}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {loggedIn && <Button variant={p ? 'outline' : 'default'} disabled={read.isPending || reading} onClick={() => { clear(); read.mutateAsync().catch(track('linkedin-read', "Couldn't start reading your LinkedIn profile.").failed); }}>{reading ? 'Reading…' : p ? 'Read again' : 'Read my profile'}</Button>}
        {p && <Button variant="outline" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? 'Hide text' : 'View text'}</Button>}
        <Button variant="outline" disabled={busy} onClick={() => file.current?.click()}>{up.isPending ? 'Uploading…' : 'Upload PDF'}</Button>
        <input ref={file} type="file" className="sr-only" tabIndex={-1} aria-label="LinkedIn PDF" accept=".pdf,.docx" onChange={(e) => { const f = e.target.files?.[0]; if (f) { clear(); up.mutateAsync(f).catch(track('linkedin-upload', "Couldn't add your LinkedIn PDF. Nothing was changed.").failed); } e.target.value = ''; }} />
        {draft === null && <Button variant="outline" disabled={busy} onClick={() => setDraft('')}>Paste text</Button>}
        <Button variant="ghost" disabled={busy} onClick={() => setRemoving(true)}>Remove</Button>
      </div>
      {!loggedIn && !p && <p className={`mt-2 ${note}`}>To get the PDF: on LinkedIn, open your profile, click More, then Save to PDF.</p>}
      <Err e={err} id={saveShown ? saveErrId : undefined} />
      {draft !== null && (
        <div className="mt-3 grid gap-2">
          <Textarea aria-label="LinkedIn profile text" aria-invalid={tooLong || (saveShown && inputRefused(put.error)) || undefined} aria-describedby={tooLong ? longId : saveShown ? saveErrId : undefined} rows={8} value={draft} placeholder="Paste your LinkedIn profile here: About, Experience, Skills." onChange={(e) => setDraft(e.target.value)} />
          <div className="flex gap-2">
            <Button disabled={busy || !draft.trim() || tooLong} onClick={() => { clear(); put.mutateAsync({ linkedinText: draft }).then(() => setDraft(null), track('linkedin-text', "Couldn't save your LinkedIn text. Nothing was changed.").failed); }}>{put.isPending ? 'Saving…' : 'Save text'}</Button>
            <Button variant="ghost" disabled={busy} onClick={() => { clear(); setDraft(null); }}>Cancel</Button>
            {tooLong && <span id={longId} className="self-center text-sm text-destructive">Too long: at most 50,000 characters.</span>}
          </div>
        </div>
      )}
      {open && p && (
        <pre data-testid="linkedin-text" className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap rounded-md border bg-muted p-3 text-sm">
          {txt.isPending ? 'Loading…' : txt.isError ? txt.error.message : txt.data.text ?? 'Nothing added yet.'}
        </pre>
      )}
      {removing && <RemoveDialog chars={p?.chars ?? 0} onClose={() => setRemoving(false)} />}
    </Part>
  );
}

export function LinkedinRow({ li, onLogin }: { li: LinkedinIntegration; onLogin: () => void }) {
  const [label, cls] = CHIP[li.login.state];
  return (
    <div className="mt-4 flex flex-wrap items-start gap-3 border-t pt-4">
      <div aria-hidden className="grid size-9 flex-none place-items-center rounded-md bg-[#0a66c2] text-sm font-bold text-white">in</div>
      <div className="min-w-48 flex-1">
        <div className="flex items-center gap-2"><b>LinkedIn</b><span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${cls}`}>{label}</span></div>
        <p className={note}>Reads LinkedIn job links and interviewer pages as you, and your own profile for fit scoring.</p>
        <Login li={li} onLogin={onLogin} />
        <Profile li={li} />
      </div>
    </div>
  );
}
