'use client';

import { useEffect } from 'react';
import { useTheme } from 'next-themes';
import { Toaster as Sonner, type ToasterProps } from 'sonner';
import {
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
  OctagonXIcon,
  Loader2Icon,
} from 'lucide-react';

// Sonner's section (what Alt+T focuses) holds the toasts' <ol>, which carries [data-sonner-toaster].
const inToaster = (t: EventTarget | null) => t instanceof Element && !!t.closest('section:has([data-sonner-toaster])');

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = 'system' } = useTheme();

  // A modal's focus trap (Radix FocusScope, on document) pulls focus back from the toasts, so Alt+T and Tab never reach Undo.
  // Stop focus moves INTO the toaster at body, bubble phase: React's root (sonner's own handlers) sits below body and has already run,
  // and Radix, on document, never sees them. Moves out of the toaster must still reach Radix.
  useEffect(() => {
    let before: Element | null = null; // what had focus before it entered the toaster
    const focusin = (e: FocusEvent) => {
      if (!inToaster(e.target)) return;
      if (!inToaster(e.relatedTarget) && e.relatedTarget instanceof Element) before = e.relatedTarget;
      e.stopPropagation();
    };
    const focusout = (e: FocusEvent) => {
      if (inToaster(e.relatedTarget)) e.stopPropagation();
    };
    // Radix closes the modal on Escape wherever focus is; preventDefault makes it skip this one. Sonner still collapses on it.
    // With a job on screen (modal or not) the same Escape also hands focus back to what had it.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !inToaster(e.target) || !document.querySelector('[role=dialog][data-state=open], [data-job-view]')) return;
      e.preventDefault();
      const back = before;
      setTimeout(() => back instanceof HTMLElement && back.focus(), 0);
    };
    document.body.addEventListener('focusin', focusin);
    document.body.addEventListener('focusout', focusout);
    window.addEventListener('keydown', escape, true);
    return () => {
      document.body.removeEventListener('focusin', focusin);
      document.body.removeEventListener('focusout', focusout);
      window.removeEventListener('keydown', escape, true);
    };
  }, []);

  return (
    <Sonner
      theme={theme as ToasterProps['theme']}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={
        {
          '--normal-bg': 'var(--popover)',
          '--normal-text': 'var(--popover-foreground)',
          '--normal-border': 'var(--border)',
          '--border-radius': 'var(--radius)',
          // A modal (the job panel) sets pointer-events: none on body and the toaster inherits it: Undo would hit what is under the toast.
          pointerEvents: 'auto',
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: 'cn-toast',
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
