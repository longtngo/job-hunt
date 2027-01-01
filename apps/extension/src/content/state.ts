// Sent state for this page visit, keyed by the resolved href (design: "Sent state is keyed by URL for the page
// visit"), so a re-rendered or recycled link shows its state again. A Map is the whole of it.
// `known`: nobody clicked it, and the app says it has the job (known.ts).
export type Sent = 'sending' | 'ok' | 'err' | 'known';

export const sentState = new Map<string, Sent>();

// How often the content script asks the worker for state, and how many times before it gives up. The orphan spec
// reads STATE_TRIES instead of repeating it: its gate has to know when the loop is exhausted, and a literal bound
// there went silent at STATE_TRIES = 2 (measured: the guard-less build went 4/4 green against a bound of 8).
//
// ponytail: the ceiling is the 8-try / 7 s window; rules arriving after it need a reload. Upgrade path: a
// long-lived `runtime.connect` port the worker pushes state over, which is a worker change this task does not own.
//
// Changing them: STATE_TRIES <= 2 reddens the orphan spec's gate on a correct build (the loop is exhausted before
// that arm's reload can land inside it). And the specs wait out the whole window, so growing it past vitest's 30 s
// `testTimeout` turns the orphan spec's arm 4 into a bare timeout instead of a red that names the behaviour.
export const STATE_TRIES = 8;
export const STATE_RETRY_MS = 1_000;