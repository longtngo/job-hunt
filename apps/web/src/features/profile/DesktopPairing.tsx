import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, LoaderCircle, TriangleAlert } from 'lucide-react';
import { copy } from '@jh/shared';
import { useExtensionPairing, useNewPairing } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { ago } from '@/lib/format';
import { useCopy } from '@/lib/use-copy';
import { cn } from '@/lib/utils';
import { CopyCode, Fold, LoadPicture, WRAPS } from './extension-parts';
import { CONTROL, WARN } from './SettingRow';

const c = copy.extension;
const p = c.pairing;
const ERR = 'w-full rounded-lg bg-destructive/10 px-3.5 py-2.5 text-destructive';
const BOX = 'grid grid-cols-[minmax(0,1fr)] justify-items-start gap-2.5 rounded-lg border p-5';

const Step = ({ n, title, children }: { n: number; title: string; children: ReactNode }) => (
  <li className="flex gap-4 border-t py-4 compact:gap-3">
    <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-xs font-semibold text-muted-foreground">{n}</span>
    <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] justify-items-start gap-2">
      <h3 className="text-base font-semibold">{title}</h3>
      {children}
    </div>
  </li>
);

/** The desktop app's Settings > Browser extension: the code the extension pairs with, and how to set it up. Desktop mode only. */
export function DesktopPairing() {
  const q = useExtensionPairing(true);
  const make = useNewPairing();
  const data = q.data;
  const state = data ? 'ready' : q.isError ? 'error' : 'loading';
  const first = useCopy(2000);
  const second = useCopy(2000);
  const copied = first.state === 'copied';
  const again = second.state === 'copied';
  const [pressed, setPressed] = useState(false); // once Copy was used, the new-code notice is not said a second time
  const clearCopies = () => { first.reset(); second.reset(); };
  const copyBy = ({ copy }: typeof first) => () => { clearCopies(); setPressed(true); void copy(data?.code ?? ''); };
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? !data?.lastUsedAt;
  // The new code this screen made, and nothing has used yet.
  const fresh = !!data && data.lastUsedAt === null && make.data?.code === data.code;
  const copyRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const retried = useRef(false);
  // Try again leaves the page while it loads: once it has settled, focus goes to what it brought.
  // The two times move only when a read ends.
  useEffect(() => {
    if (!retried.current) return;
    retried.current = false;
    (copyRef.current ?? retryRef.current)?.focus();
  }, [q.dataUpdatedAt, q.errorUpdatedAt]);
  const newCode = () => make.mutate(undefined, { onSuccess: () => { setToggled(null); setPressed(false); clearCopies(); copyRef.current?.focus(); } });

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] justify-items-start gap-4 text-sm wrap-anywhere">
      <p className="text-muted-foreground">{p.lead}</p>
      {/* The two live regions are on the page from the start; only their text changes. */}
      <p role="status" className={state === 'loading' ? 'flex w-full items-center gap-2 rounded-lg border p-5' : 'sr-only'}>
        {state === 'loading' && <LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />}
        {state === 'loading' ? p.loading : copied || again ? c.copied : fresh && !pressed ? p.newDone.join(' ') : ''}
      </p>
      <p role="alert" className="sr-only">{state === 'error' ? p.loadError.join(' ') : make.isError ? p.newFailed : ''}</p>
      {state === 'error' && (
        <div className={cn(BOX, 'w-full')}>
          <p className={ERR}><b>{p.loadError[0]}</b><br />{p.loadError[1]}</p>
          <Button ref={retryRef} type="button" className={CONTROL} onClick={() => { retried.current = true; void q.refetch(); }}>{p.tryAgain}</Button>
        </div>
      )}
      {data && (
        <div className={cn(BOX, 'w-full')}>
          <h3 className="text-base font-semibold">{p.title}</h3>
          <p className="text-muted-foreground">{data.lastUsedAt ? p.lastUsed(ago(Date.parse(data.lastUsedAt))) : fresh ? p.notUsedShort : p.notUsed}</p>
          {fresh && <p className={cn(WARN, 'w-full')}><b>{p.newDone[0]}</b><br />{p.newDone[1]}</p>}
          <div className="relative w-full min-w-0">
            <code className="grid min-h-9.5 content-center rounded-md border bg-muted py-2 pr-11 pl-2.5 text-[0.8125rem] break-all select-all compact:min-h-11.5 compact:pr-13">{data.code}</code>
            <Button ref={copyRef} type="button" variant="ghost" size="icon" aria-label={p.copyLabel} title={p.copyTip} onClick={copyBy(first)}
              className="absolute top-px right-px size-9 text-muted-foreground compact:min-h-11 compact:min-w-11">
              {copied ? <Check data-copied aria-hidden className="text-hi" /> : <Copy aria-hidden />}
            </Button>
          </div>
          <p className="text-muted-foreground">{p.whereOptions}</p>
          <ConfirmButton className={WRAPS} label={p.newCode} confirmLabel={p.newArmed} tone="warning" windowMs={5000} disabled={make.isPending} onConfirm={newCode} />
          {make.isError && <p className={ERR}>{p.newFailed}</p>}
        </div>
      )}
      {state !== 'loading' && (
        <Fold title={p.setup} className="font-semibold" open={open} onToggle={() => setToggled(!open)}>
          <ol>
            <Step n={1} title={c.stepDownload}>
              {__EXT_HASH__ === null ? <>
                <div className={cn(WARN, 'grid w-full gap-2')}><p className="flex gap-2"><TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /><span>{c.noZip}</span></p><CopyCode text={c.noZipCommand} ms={2000} /></div>
                <Button type="button" variant="outline" className={WRAPS} disabled>{c.download}</Button>
              </> : <Button asChild variant="outline" className={WRAPS}><a href="/job-hunt-extension.zip" download>{c.download}</a></Button>}
            </Step>
            <Step n={2} title={c.stepLoad}>
              <p>{p.unzip}</p>
              <code className="rounded-md border bg-muted px-2 py-1">{p.folder}</code>
              <p>{p.keep}</p>
              <p>{p.openAddress}</p>
              <CopyCode text={c.extensionsUrl} ms={2000} />
              <p>{c.devMode}</p>
              <p>{p.pick}</p>
              <p>{p.opensItself}</p>
              <div className="w-full"><LoadPicture marks={false} /></div>
              <p className="text-muted-foreground">{c.devNotice}</p>
              <p>{p.already}</p>
            </Step>
            <Step n={3} title={p.stepPaste}>
              {data ? <>
                <Button type="button" variant="outline" className={CONTROL} onClick={copyBy(second)}>{again ? c.copied : p.copyAgain}</Button>
                {p.howOptions.map((line) => <p key={line}>{line}</p>)}
              </> : <p>{p.loadFirst}</p>}
            </Step>
          </ol>
        </Fold>
      )}
      {data?.lastUsedAt && (
        <Fold title={p.waysTitle} className="font-semibold">
          <ul className="grid list-disc gap-1 py-2 pl-6">{c.ways.map((w) => <li key={w}>{w}</li>)}</ul>
        </Fold>
      )}
    </div>
  );
}
