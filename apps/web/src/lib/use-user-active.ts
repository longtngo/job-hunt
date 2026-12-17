import { useEffect, useState } from 'react';

const EVENTS = ['pointerdown', 'keydown', 'touchstart'] as const;

/** Whether the user has acted on this page (a click, a key, a touch). Anything that writes on its own when a screen opens waits for it, so
 * a page another site navigated the browser to (a link to /?job=3) does nothing until a person is there. A browser without the API
 * counts as active (the behaviour before this existed). The listeners go after the first event and on unmount. */
export function useUserActive() {
  const [active, setActive] = useState(() => navigator.userActivation?.hasBeenActive ?? true);
  useEffect(() => {
    if (active) return;
    const on = () => setActive(true);
    // Capture: a React handler that stops the event (a link that swallows its keydown) must not hide a real gesture, which the browser counts anyway.
    for (const e of EVENTS) window.addEventListener(e, on, { once: true, capture: true, passive: true });
    return () => { for (const e of EVENTS) window.removeEventListener(e, on, { capture: true }); };
  }, [active]);
  return active;
}
