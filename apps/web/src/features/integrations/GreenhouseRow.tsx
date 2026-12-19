import type { GreenhouseIntegration } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { useApplyEnabled, useGreenhouseCheck, useGreenhouseLogout, useLostSave, useRemoveGreenhouse } from '@/api/hooks';
import { CHIP, Err, Part, note } from './LinkedinRow';

const dateTime = (ms: number) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function GreenhouseRow({ gh, onLogin }: { gh: GreenhouseIntegration; onLogin: () => void }) {
  const applyOn = useApplyEnabled(); // off: the notes do not mention Apply for me
  const check = useGreenhouseCheck();
  const logout = useGreenhouseLogout();
  const remove = useRemoveGreenhouse();
  const track = useLostSave();
  const { state, at } = gh.login;
  const [label, cls] = CHIP[state];
  const checking = gh.task?.running === true;
  // Each error shows inline, or as a toast once the row is gone.
  const run = (m: { mutateAsync: () => Promise<unknown> }, id: string, lost: string) => { check.reset(); logout.reset(); remove.reset(); m.mutateAsync().catch(track(id, lost).failed); };
  return (
    <div className="mt-4 flex flex-wrap items-start gap-3 border-t pt-4">
      <div aria-hidden className="grid size-9 flex-none place-items-center rounded-md bg-[#24a47f] text-sm font-bold text-white">G</div>
      <div className="min-w-48 flex-1">
        <div className="flex items-center gap-2"><b>Greenhouse</b><span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${cls}`}>{label}</span></div>
        <p className={note}>{applyOn ? 'Signs in to Greenhouse as you, so Greenhouse can fill in your details and resume on its forms.' : "Signs in to Greenhouse as you in the app's own browser."}</p>
        <Part title="Login">
          {state === 'ok' && <p className={note}>Logged in, in the app's own browser.{at != null && ` Checked ${dateTime(at)}`}</p>}
          {state === 'expired' && <div role="alert" className="rounded-lg bg-lo-soft px-3 py-2 text-sm text-lo">Greenhouse signed the app's browser out{at != null && ` (it asked to sign in at ${dateTime(at)})`}.{applyOn && ' Until you log in again, Apply for me fills Greenhouse forms itself.'}</div>}
          {state === 'none' && <p className={note}>{applyOn ? 'No login: Apply for me fills Greenhouse forms itself, without your Greenhouse profile.' : 'No login.'}</p>}
          {gh.task?.error && !checking && <p className="mt-2 text-sm text-destructive">{gh.task.error}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {state === 'none' ? <Button variant="outline" onClick={onLogin}>Log in</Button> : (
              <>
                <Button variant={state === 'expired' ? 'default' : 'outline'} onClick={onLogin}>Log in again</Button>
                <Button variant="outline" disabled={check.isPending || checking} onClick={() => run(check, 'greenhouse-check', "Couldn't check the Greenhouse login.")}>{checking ? 'Checking…' : 'Check now'}</Button>
                <Button variant="ghost" disabled={logout.isPending} onClick={() => run(logout, 'greenhouse-logout', "Couldn't log out of Greenhouse. Try again.")}>Log out</Button>
              </>
            )}
            <Button variant="ghost" disabled={remove.isPending} onClick={() => run(remove, 'greenhouse-remove', "Couldn't remove Greenhouse. Try again.")}>Remove</Button>
          </div>
          {state !== 'none' && <p className={`mt-2 ${note}`}>Logging out of Greenhouse does not log you out of Google or Apple.</p>}
          <Err e={check.error ?? logout.error ?? remove.error} />
        </Part>
      </div>
    </div>
  );
}
