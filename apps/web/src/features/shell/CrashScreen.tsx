import { Component, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Box } from './StateScreens';

// Dependency-free on purpose: no queries, no context. The fallback must not depend on anything that may have crashed.
const KEY = 'jh-crash-reloaded';
const signature = (e: Error) => `${e.name}: ${e.message}`;
// V8's stack already starts with the signature (just the name when the message is empty); Firefox and Safari stacks are frames only.
const head = (e: Error) => (e.message ? signature(e) : `${e.name}\n`);
const report = (e: Error) => (e.stack?.startsWith(head(e)) ? e.stack : `${signature(e)}\n${e.stack ?? ''}`.trimEnd());
const read = () => { try { return sessionStorage.getItem(KEY); } catch { return null; } };
const write = (v: string) => { try { sessionStorage.setItem(KEY, v); } catch { /* storage blocked: the screen still works */ } };

export function CrashScreen({ error }: { error: Error }) {
  const [reloading, setReloading] = useState(false);
  const [again] = useState(() => read() === signature(error)); // once: reload() writes the key, which must not flip this screen
  // Always drops the place (?tab=, ?job=, ?chat=, ?run=): a crash tied to one job, chat or run would reload straight back into it, and the desktop app has no address bar or Back button to escape it.
  const reload = () => { write(signature(error)); setReloading(true); window.location.replace(window.location.origin + window.location.pathname); };
  const [copied, setCopied] = useState(false);
  const copy = () => { navigator.clipboard?.writeText(report(error)).then(() => setCopied(true), () => undefined); };
  // A mouse click that caused the crash blurs the autoFocus'd button a moment later; take focus back once that has settled.
  const primary = useRef<HTMLButtonElement>(null);
  useEffect(() => { const t = setTimeout(() => primary.current?.focus()); return () => clearTimeout(t); }, []);
  return (
    <main className="flex min-h-svh">
      <Box
        title={again ? 'Still not working' : 'Something went wrong'}
        alert
        className="px-4 sm:px-10"
        lead={<p className="mb-4 text-sm text-muted-foreground">{again
          ? 'Reloading did not fix it. Nothing was lost; your data stays on this computer. Copy the error if you want to report it.'
          : 'Nothing was lost; your data stays on this computer. Reloading usually fixes it - especially after an update.'}</p>}
      >
        <div className="flex flex-wrap justify-center gap-2">
          <Button ref={again ? undefined : primary} variant={again ? 'outline' : 'default'} autoFocus={!again} disabled={reloading} onClick={reload}>
            {reloading && <span aria-hidden="true" className="inline-block size-[13px] animate-spin rounded-full border-2 border-current border-t-transparent" />}
            {reloading ? 'Reloading...' : 'Reload'}
          </Button>
          {again && <Button ref={primary} autoFocus onClick={copy}>{copied ? 'Copied' : 'Copy error'}</Button>}
        </div>
        <details open={again} className="group mt-4 text-center">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-xs text-muted-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-3 transition-transform group-open:rotate-90" />Details
          </summary>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-2.5 text-left font-mono text-xs wrap-anywhere">{report(error)}</pre>
        </details>
      </Box>
    </main>
  );
}

export class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(e: unknown) { return { error: e instanceof Error ? e : new Error(String(e)) }; }
  render() { return this.state.error ? <CrashScreen error={this.state.error} /> : this.props.children; }
}
