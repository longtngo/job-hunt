import { useState } from 'react';
import type { GreenhouseIntegration } from '@jh/shared';
import { useApplyEnabled, useGreenhouseCheck, useGreenhouseLogout, useLostSave } from '@/api/hooks';
import { Act, Section, WARN } from '@/features/profile/SettingRow';
import { dateTime, Err, note, ROW } from './LinkedinRow';
import { RemoveGreenhouseDialog } from './RemoveDialog';

export function GreenhouseRow({ gh, filled, onLogin }: { gh: GreenhouseIntegration; filled: boolean; onLogin: () => void }) {
  const applyOn = useApplyEnabled(); // off: the notes do not mention Apply for me
  const check = useGreenhouseCheck();
  const logout = useGreenhouseLogout();
  const [removing, setRemoving] = useState(false);
  const track = useLostSave();
  const { state, at } = gh.login;
  const checking = gh.task?.running === true;
  // Each error shows inline, or as a toast once the row is gone.
  const run = (m: { mutateAsync: () => Promise<unknown> }, id: string, lost: string) => { check.reset(); logout.reset(); m.mutateAsync().catch(track(id, lost).failed); };
  return (
    <Section title="Greenhouse">
      {state === 'ok' && <p className="text-sm"><b className="text-hi">Logged in.</b> <span className="text-muted-foreground">{at != null && `Checked ${dateTime(at)}.`}</span></p>}
      {state === 'expired' && <div role="alert" className={WARN}><b>Login ran out.</b> Greenhouse signed the app's browser out{at != null && ` (it asked to sign in at ${dateTime(at)})`}.{applyOn && ' Until you log in again, Apply for me fills Greenhouse forms itself.'}</div>}
      {state === 'none' && <p className="text-sm"><b>Not logged in.</b>{applyOn && <span className="text-muted-foreground"> Apply for me fills Greenhouse forms itself, without your Greenhouse profile.</span>}</p>}
      <p className={note}>{applyOn ? 'Signs in to Greenhouse as you, so Greenhouse can fill in your details and resume on its forms.' : "Signs in to Greenhouse as you in the app's own browser."}</p>
      {gh.task?.error && !checking && <p className="mt-2 text-sm text-destructive">{gh.task.error}</p>}
      <div className={ROW}>
        {state !== 'ok' && <Act variant={filled ? 'default' : 'outline'} onClick={onLogin}>Log in</Act>}
        {state !== 'none' && <Act busy={check.isPending || checking} onClick={() => run(check, 'greenhouse-check', "Couldn't check the Greenhouse login.")}>{checking ? 'Checking…' : 'Check now'}</Act>}
        {state === 'ok' && <Act onClick={onLogin}>Log in again</Act>}
        {state !== 'none' && <Act variant="ghost" busy={logout.isPending} onClick={() => run(logout, 'greenhouse-logout', "Couldn't log out of Greenhouse. Try again.")}>Log out</Act>}
        <Act variant="ghost" onClick={() => { check.reset(); logout.reset(); setRemoving(true); }}>Remove</Act>
      </div>
      {state !== 'none' && <p className={`mt-2 ${note}`}>Logging out of Greenhouse does not log you out of Google or Apple.</p>}
      <Err e={check.error ?? logout.error} />
      {removing && <RemoveGreenhouseDialog onClose={() => setRemoving(false)} />}
    </Section>
  );
}
