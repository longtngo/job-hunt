import { useEffect, useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDownIcon } from 'lucide-react';
import { LINKEDIN_MAX, type LinkedinIntegration } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Textarea } from '@/components/ui/textarea';
import { useLinkedinLogout, useLinkedinTask, useLinkedinText, useLostSave, usePutProfile, useUploadLinkedin } from '@/api/hooks';
import { ago } from '@/lib/format';
import { inputRefused } from '@/api/client';
import { useUnsaved, wrongField } from '@/features/profile/leave';
import { focusLost } from '@/lib/return-focus';
import { Act, BOX, CONTROL, Section, WARN } from '@/features/profile/SettingRow';
import { AutoRead } from '@/features/profile/AutoRead';
import { RemoveDialog } from './RemoveDialog';

const date = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
export const dateTime = (ms: number) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const SOURCE = { linkedin: 'Read from LinkedIn', pdf: 'Added from a PDF', paste: 'Pasted' } as const;
export const note = 'text-sm text-muted-foreground';
export const ROW = 'mt-2 flex flex-wrap items-center gap-2';

export const Err = ({ e, id }: { e: unknown; id?: string }) => (e ? <p id={id} role="alert" className="mt-2 text-sm text-destructive">{e instanceof Error ? e.message : String(e)}</p> : null);

function Login({ li, filled, saving, onLogin, onRemove }: { li: LinkedinIntegration; filled: boolean; /** An upload or a save of the profile is out: Remove waits. */ saving: boolean; onLogin: () => void; onRemove: () => void }) {
  const check = useLinkedinTask('check');
  const logout = useLinkedinLogout();
  const track = useLostSave();
  const { state, at, readOkAt } = li.login;
  const checking = li.task?.kind === 'check' && li.task.running;
  const failed = li.task?.kind === 'check' && !li.task.running ? li.task.error : undefined;
  // Each error shows inline, or as a toast once the page is gone.
  const run = (m: { mutateAsync: () => Promise<unknown> }, id: string, lost: string) => { check.reset(); logout.reset(); m.mutateAsync().catch(track(id, lost).failed); };
  return (
    <>
      {state === 'ok' && (
        <>
          <p className="text-sm"><b className="text-hi">Logged in.</b> <span className="text-muted-foreground">{at != null && `Checked ${dateTime(at)}.`}{readOkAt != null && ` The last page was read ${ago(readOkAt, Math.round)}.`}</span></p>
          <p className={note}>Used to read job links and interviewer pages as you.</p>
        </>
      )}
      {state === 'expired' && <div role="alert" className={WARN}><b>Login ran out.</b> LinkedIn signed the app's browser out{at != null && ` (it asked to sign in at ${dateTime(at)})`}. LinkedIn job links fail until you log in again.</div>}
      {state === 'none' && <p className="text-sm"><b>Not logged in.</b> <span className="text-muted-foreground">Most LinkedIn links cannot be read without a login. You would have to paste their text.</span></p>}
      {failed && <p className="mt-2 text-sm text-destructive">{failed}</p>}
      <div className={ROW}>
        {state !== 'ok' && <Act variant={filled ? 'default' : 'outline'} onClick={onLogin}>Log in</Act>}
        {state !== 'none' && <Act busy={check.isPending || checking} onClick={() => run(check, 'linkedin-check', "Couldn't check the LinkedIn login.")}>{checking ? 'Checking…' : 'Check now'}</Act>}
        {state === 'ok' && <Act onClick={onLogin}>Log in again</Act>}
        {state !== 'none' && <Act variant="ghost" busy={logout.isPending} onClick={() => run(logout, 'linkedin-logout', "Couldn't log out of LinkedIn.")}>Log out</Act>}
        <Act variant="ghost" busy={saving} onClick={onRemove}>Remove</Act>
      </div>
      <Err e={check.error ?? logout.error} />
    </>
  );
}

type Writes = { up: ReturnType<typeof useUploadLinkedin>; put: ReturnType<typeof usePutProfile> };

function Profile({ li, filled, up, put }: { li: LinkedinIntegration; /** A Log in on the page is the filled button. */ filled: boolean } & Writes) {
  const read = useLinkedinTask('profile');
  const track = useLostSave();
  const file = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const picked = useRef(false); // an item of the menu was picked: focus goes to what it opened, not back to the menu
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'pdf' | 'paste' | null>(null);
  const [draft, setDraft] = useState(''); // kept while you look at the other way of adding it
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
  const tooLong = draft.length > LINKEDIN_MAX;
  const longId = useId();
  const saveErrId = useId();
  /** Into the open panel: its box, or its Choose file. */
  const into = () => panel.current?.querySelector<HTMLElement>('textarea, button')?.focus();
  /** Changes what the panel shows, and takes focus along only if it was in the panel that closes, or lost. */
  const moveTo = (next: 'pdf' | 'paste' | null) => {
    const mine = focusLost(null) || !!panel.current?.contains(document.activeElement);
    setMode(next);
    if (mine) setTimeout(() => (next ? into() : menu.current?.focus()));
  };
  const close = () => { clear(); setDraft(''); moveTo(null); };
  const save = () => {
    clear();
    const sent = track('linkedin-text', "Couldn't save your LinkedIn text. Nothing was changed.");
    return put.mutateAsync({ linkedinText: draft }).then(
      () => { setDraft(''); moveTo(null); return true; },
      () => { setMode('paste'); sent.failed(); return false; },
    );
  };
  useUnsaved(!!draft.trim(), { name: 'LinkedIn profile', busy: put.isPending, save: () => { if (!tooLong) return save(); setMode('paste'); return wrongField(() => panel.current?.querySelector('textarea')); }, discard: close });
  const choose = (m: 'pdf' | 'paste') => { picked.current = true; setMode(m); };
  return (
    <>
      <h3 className="mt-5 mb-1 text-sm font-semibold">Your LinkedIn profile</h3>
      <p className={note}>
        {p ? `${p.source ? SOURCE[p.source] : 'Added'}${p.addedAt != null ? ` ${date(p.addedAt)}` : ''} (${p.chars.toLocaleString()} characters). Used for scoring and My skills.` : 'Not added. Your resume is enough; this adds detail for fit scoring.'}
      </p>
      {p && <AutoRead field="autoLinkedin" />}
      {reading && <p className={`mt-2 ${note}`}>Reading your LinkedIn profile. This can take a few minutes because of the pause between LinkedIn visits.</p>}
      {failed && <p className="mt-2 text-sm text-destructive">{failed}</p>}
      <div className={ROW}>
        {loggedIn && <Act busy={read.isPending || reading} onClick={() => { clear(); read.mutateAsync().catch(track('linkedin-read', "Couldn't start reading your LinkedIn profile.").failed); }}>{reading ? 'Reading…' : p ? 'Read again' : 'Read my profile'}</Act>}
        {p && <Act aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? 'Hide text' : 'View text'}</Act>}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button ref={menu} variant="outline" className={CONTROL}>{up.isPending ? 'Uploading…' : p ? 'Replace' : 'Add it another way'}<ChevronDownIcon aria-hidden /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start" onCloseAutoFocus={(e) => { if (picked.current) { e.preventDefault(); into(); } picked.current = false; }}>
            <DropdownMenuItem className="max-[840px]:min-h-11" disabled={busy} onSelect={() => choose('pdf')}>Upload a PDF</DropdownMenuItem>
            <DropdownMenuItem className="max-[840px]:min-h-11" disabled={busy} onSelect={() => choose('paste')}>Paste text</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <input ref={file} type="file" className="sr-only" tabIndex={-1} aria-label="LinkedIn PDF" accept=".pdf,.docx" onChange={(e) => { const f = e.target.files?.[0]; if (f) { clear(); up.mutateAsync(f).then(() => moveTo(draft ? 'paste' : null), track('linkedin-upload', "Couldn't add your LinkedIn PDF. Nothing was changed.").failed); } e.target.value = ''; }} />
      </div>
      <Err e={err} id={saveShown ? saveErrId : undefined} />
      {mode === 'pdf' && (
        <div ref={panel} className="mt-3 rounded-lg border p-4 text-sm">
          <b>Upload a PDF of your profile</b>
          <ol className="my-2 list-decimal pl-5">
            <li>On LinkedIn, open your own profile.</li>
            <li>Press <b>More</b>, then <b>Save to PDF</b>.</li>
            <li>Choose that file here.</li>
          </ol>
          <div className={ROW}>
            <Act variant={filled ? 'outline' : 'default'} busy={busy} onClick={() => file.current?.click()}>{up.isPending ? 'Uploading…' : 'Choose file'}</Act>
            {/* Back to the text you were typing, when there is some. */}
            <Act onClick={() => { clear(); moveTo(draft ? 'paste' : null); }}>Cancel</Act>
          </div>
        </div>
      )}
      {mode === 'paste' && (
        <div ref={panel} className="mt-3 grid gap-2 rounded-lg border p-4">
          <Textarea aria-label="LinkedIn profile text" className={BOX} readOnly={put.isPending} aria-invalid={tooLong || (saveShown && inputRefused(put.error)) || undefined} aria-describedby={tooLong ? longId : saveShown ? saveErrId : undefined} rows={8} value={draft} placeholder="Paste your LinkedIn profile here: About, Experience, Skills." onChange={(e) => setDraft(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Act variant={filled ? 'outline' : 'default'} busy={busy || !draft.trim() || tooLong} onClick={() => void save()}>{put.isPending ? 'Saving…' : 'Save text'}</Act>
            <Act busy={busy} onClick={close}>Cancel</Act>
            {tooLong && <span id={longId} className="self-center text-sm text-destructive">Too long: at most 50,000 characters.</span>}
          </div>
        </div>
      )}
      {open && p && (
        <pre data-testid="linkedin-text" tabIndex={0} aria-label="Text of your LinkedIn profile" className="mt-3 max-h-64 overflow-auto rounded-md border bg-muted p-3 text-sm whitespace-pre-wrap">
          {txt.isPending ? 'Loading…' : txt.isError ? txt.error.message : txt.data.text ?? 'Nothing added yet.'}
        </pre>
      )}
    </>
  );
}

export function LinkedinRow({ li, filled, pageFilled, onLogin }: { li: LinkedinIntegration; filled: boolean; pageFilled: boolean; onLogin: () => void }) {
  const [removing, setRemoving] = useState(false);
  const up = useUploadLinkedin();
  const put = usePutProfile();
  return (
    <Section title="LinkedIn">
      <Login li={li} filled={filled} saving={up.isPending || put.isPending} onLogin={onLogin} onRemove={() => setRemoving(true)} />
      <Profile li={li} filled={pageFilled} up={up} put={put} />
      {removing && <RemoveDialog chars={li.profile?.chars ?? 0} onClose={() => setRemoving(false)} />}
    </Section>
  );
}
