export { cn } from 'cn';

/** JSON.parse that yields undefined on bad JSON, so a corrupt stored run reads as "could not be read" instead of crashing the render. */
export const safeJson = (s: string | null): unknown => {
  try {
    return s ? JSON.parse(s) : undefined;
  } catch {
    return undefined;
  }
};

/** For a modal's onInteractOutside: a press or focus on a toast (its Undo) is not "outside", so it must not close the modal. */
export const keepOpenForToast = (e: Event) => {
  if (e.target instanceof Element && e.target.closest('[data-sonner-toaster]')) e.preventDefault();
};
