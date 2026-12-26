import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { cn } from 'cn';
import { Button } from './button';
import { refused, tooSoon } from '@/lib/too-soon';

type Props = Omit<ComponentProps<typeof Button>, 'onClick' | 'children' | 'aria-label'> &
  ({ label: string; 'aria-label'?: string } | { label: Exclude<ReactNode, string>; 'aria-label': string }) & { confirmLabel?: string; onConfirm: () => void; windowMs?: number; tone?: 'warning' };

/** A press that asks for a second press within `windowMs`. The clock starts at the first press; the click checks
 * the deadline itself, so a click after it re-arms even when the revert timer has not run yet. */
export function ConfirmButton({ label, confirmLabel = 'Confirm?', onConfirm, windowMs = 5000, tone = 'warning', className, style, onBlur, ...rest }: Props) {
  const [armedAt, setArmedAt] = useState<number | null>(null);
  const [left, setLeft] = useState(0);
  const [live, setLive] = useState('');
  const [width, setWidth] = useState<number>();
  const ref = useRef<HTMLButtonElement>(null);
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const disarm = useCallback(() => { setArmedAt(null); setLive(''); }, []);
  useEffect(() => {
    if (armedAt === null) return;
    const to = setTimeout(disarm, armedAt + windowMs - Date.now());
    const say = setTimeout(() => setLive(`Press again within ${windowMs / 1000} seconds to confirm`), 50);
    const iv = reduce ? setInterval(() => setLeft((n) => Math.max(n - 1, 0)), 1000) : undefined;
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) disarm(); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') disarm(); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { clearTimeout(to); clearTimeout(say); clearInterval(iv); document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [armedAt, windowMs, reduce, disarm]);
  const press = (e: React.MouseEvent) => {
    if (armedAt !== null && Date.now() < armedAt + windowMs) {
      if (tooSoon(e, armedAt)) refused(e.currentTarget);
      else { disarm(); onConfirm(); }
      return;
    }
    setLive(''); // a stale-deadline re-arm announces again
    setWidth(ref.current?.offsetWidth); // the armed label never shrinks the button
    setLeft(Math.ceil(windowMs / 1000));
    setArmedAt(Date.now());
  };
  const armed = armedAt !== null;
  return (
    <>
      <Button ref={ref} variant="outline" size="sm" data-tone={tone} data-sig={armedAt === null ? 'confirm' : 'confirm-armed'} {...rest}
        className={cn('relative overflow-hidden', armed && 'border-mid bg-warning font-semibold text-warning-foreground hover:bg-warning hover:text-warning-foreground dark:border-mid dark:bg-warning dark:hover:bg-warning', className)}
        style={{ ...style, ...(armed && width ? { minWidth: width } : null) }}
        onClick={(e) => { e.stopPropagation(); press(e); }}
        onBlur={(e) => { disarm(); onBlur?.(e); }}>
        {armed ? (reduce ? `${confirmLabel} ${left}…` : confirmLabel) : label}
        {armed && !reduce && <i data-bar aria-hidden className="absolute bottom-0 left-0 h-[3px] bg-warning-foreground" style={{ animation: `confirm-drain ${windowMs}ms linear forwards` }} />}
      </Button>
      <span className="sr-only" aria-live="polite">{live}</span>
    </>
  );
}
