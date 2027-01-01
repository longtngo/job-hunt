import { useEffect, useRef, useState } from 'react';
import { toast } from '@/lib/messages';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAddLinkedin, useLinkedinTask, useLostSave } from '@/api/hooks';
import { Act, CONTROL, toTitle } from '@/features/profile/SettingRow';
import { LiveLogin } from './LiveLogin';

// The whole screen on a phone.
const PHONE = 'max-[840px]:top-0 max-[840px]:left-0 max-[840px]:h-dvh max-[840px]:max-h-none max-[840px]:max-w-full max-[840px]:translate-x-0 max-[840px]:translate-y-0 max-[840px]:content-start max-[840px]:rounded-none [@media(height<480px)]:top-0 [@media(height<480px)]:left-0 [@media(height<480px)]:h-dvh [@media(height<480px)]:max-h-none [@media(height<480px)]:max-w-full [@media(height<480px)]:translate-x-0 [@media(height<480px)]:translate-y-0 [@media(height<480px)]:content-start [@media(height<480px)]:rounded-none';
const CLOSE_X = '[&_[data-slot=dialog-close]]:max-[840px]:size-11';

/** The LinkedIn login through the live view, then the optional profile read. `added`: the account is there and only signs in again. */
export function LinkedinLoginDialog({ added, onClose }: { added: boolean; onClose: () => void }) {
  const [done, setDone] = useState<{ name?: string } | null>(null);
  const add = useAddLinkedin();
  const read = useLinkedinTask('profile');
  // The errors show in the dialog, or as a toast once it is gone; a late success closes only the dialog that is still open (not one
  // the user reopened since).
  const track = useLostSave();
  const err = add.error ?? read.error;
  // A login ends through Cancel, X, Back or Skip. Left another way (the browser's Back takes the page), it says so.
  const chosen = useRef(false);
  const close = () => { chosen.current = true; onClose(); };
  const at = useRef(done);
  at.current = done;
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    clearTimeout(later.current);
    // A tick later: StrictMode's dev remount cancels it.
    return () => { later.current = setTimeout(() => { if (!chosen.current && !at.current) toast('The LinkedIn login was closed, because you left the page.', { id: 'login-left' }); }); };
  }, []);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent
        className={`${done ? 'sm:max-w-md' : `sm:max-w-[560px] ${PHONE}`} ${CLOSE_X}`}
        // The live login ends only through Cancel or the X: Escape goes to the LinkedIn page, and a click outside does nothing.
        data-keeps-open={!done || undefined}
        onEscapeKeyDown={(e) => { if (!done) e.preventDefault(); }}
        onInteractOutside={(e) => { if (!done) e.preventDefault(); }}
        // What opened it may be gone (the empty page's Add account): then the page's title.
        onCloseAutoFocus={() => { setTimeout(() => toTitle()); }}
      >
        {!done ? (
          <>
            <DialogHeader>
              <DialogTitle>Log in to LinkedIn</DialogTitle>
              <DialogDescription>This is the app's own browser, live. Type and press as usual. Your login stays in that browser, not on this device.</DialogDescription>
            </DialogHeader>
            <div className="min-w-0"><LiveLogin onLoggedIn={(name) => setDone({ name })} /></div>
            <p className="text-sm text-muted-foreground">When LinkedIn shows your feed, this closes by itself.</p>
            {err && <p role="alert" className="text-sm text-destructive">{err.message}</p>}
            {!added && <div><Act variant="link" className="h-auto min-h-9 px-0 text-left whitespace-normal underline max-[840px]:min-h-11" busy={add.isPending} onClick={() => { const s = track('linkedin-add', "Couldn't add LinkedIn."); add.mutateAsync().then(() => s.alive() && close(), s.failed); }}>Skip, and add my profile as a PDF or text</Act></div>}
            <DialogFooter className="flex-row justify-end">
              <Button variant="outline" className={CONTROL} onClick={close}>Cancel</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>LinkedIn is connected</DialogTitle>
              {done.name && <p className="text-sm">Logged in as {done.name}.</p>}
              <DialogDescription>Read your profile now, so that scoring knows more than your resume says? You can do it later from this page.</DialogDescription>
            </DialogHeader>
            {err && <p role="alert" className="text-sm text-destructive">{err.message}</p>}
            <DialogFooter>
              <Button variant="outline" className={CONTROL} onClick={close}>Not now</Button>
              <Act variant="default" busy={read.isPending} onClick={() => { const s = track('linkedin-read', "Couldn't start reading your LinkedIn profile."); read.mutateAsync().then(() => s.alive() && close(), s.failed); }}>Read my profile</Act>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
