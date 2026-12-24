export { cn } from 'cn';

/** JSON.parse that yields undefined on bad JSON, so a corrupt stored run reads as "could not be read" instead of crashing the render. */
export const safeJson = (s: string | null): unknown => {
  try {
    return s ? JSON.parse(s) : undefined;
  } catch {
    return undefined;
  }
};
