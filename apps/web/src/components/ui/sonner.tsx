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
  // Stop focus events aimed at the toaster before they reach it; window capture runs first.
  useEffect(() => {
    const keepFocus = (e: FocusEvent) => {
      if (inToaster(e.target) || inToaster(e.relatedTarget)) e.stopImmediatePropagation();
    };
    window.addEventListener('focusin', keepFocus, true);
    window.addEventListener('focusout', keepFocus, true);
    return () => {
      window.removeEventListener('focusin', keepFocus, true);
      window.removeEventListener('focusout', keepFocus, true);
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
