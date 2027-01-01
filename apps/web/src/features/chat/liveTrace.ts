import { CONTEXT_FOLDERS, plural, type ChatEvent, type ToolCall, type Trace } from '@jh/shared';

export type LiveTrace = { text: string; calls: ToolCall[]; down: Trace['down'] };
type Status = ToolCall['status'];

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
export const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const uniq = <T>(xs: T[]) => [...new Set(xs)];
/** "a", "a and b", "a, b and c" (no serial comma). */
const list = (xs: string[], word: string) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${word} ${xs.at(-1)}`);

const TOOLS: Record<string, { verbs: Record<Status, string>; sum: (n: number) => string }> = {
  'reports.search': { verbs: { running: 'Searching your context folders for', done: 'Searched your context folders for', failed: 'Failed to search your context folders for', denied: "Didn't search your context folders for" }, sum: (n) => `searched your context folders ${times(n)}` },
  'reports.read': { verbs: { running: 'Reading', done: 'Read', failed: 'Failed to read', denied: "Didn't read" }, sum: (n) => `read ${plural(n, 'file')}` },
  'web.search': { verbs: { running: 'Searching the web for', done: 'Searched the web for', failed: 'Failed to search the web for', denied: "Didn't search the web for" }, sum: (n) => `searched the web ${times(n)}` },
};
/** A source's name. The context folders are not named as stored: an older answer has "Reports". */
const nameOf = (c: ToolCall) => (c.source === 'reports' ? CONTEXT_FOLDERS : c.sourceName);
const toolOf = (c: ToolCall) =>
  TOOLS[`${c.source}.${c.tool}`] ?? {
    verbs: { running: `${nameOf(c)} · ${c.tool}`, done: `${nameOf(c)} · ${c.tool}`, failed: `${nameOf(c)} · ${c.tool} failed`, denied: `${nameOf(c)} · ${c.tool} not allowed` },
    sum: (n: number) => `used ${nameOf(c)} ${times(n)}`,
  };

/** A call you stopped keeps its running verb: "Reading x" with "Stopped." beside it. */
export const verbOf = (c: ToolCall) => toolOf(c).verbs[c.reason?.code === 'stopped' ? 'running' : c.status];

/** Why a call did not work, in the row's words; null when the row needs no reason line. */
export function reasonOf(c: ToolCall): string | null {
  const r = c.reason;
  if (!r) return null;
  const web = c.source === 'web' ? 'The web search returned an error.' : null; // the built-in search is no server
  const server = c.source === 'reports' ? 'Your context folders' : `The ${c.sourceName} server`;
  switch (r.code) {
    case 'timeout': return web ?? (r.n == null ? `${server} gave no answer.` : `${server} gave no answer in ${r.n} s.`);
    case 'closed': return web ?? `${server} stopped.`;
    case 'breaker': return reasonOf({ ...c, reason: r.trip ?? { code: 'error' } });
    case 'not-found': return 'Not in your context folders.';
    case 'bad-range': return 'That part of the file does not exist.';
    case 'refused': case 'permission': case 'private': return null;
    case 'web-error': return 'The web search returned an error.';
    case 'budget': return r.n == null ? (web ?? `${server} returned an error.`) : `${r.n} lookups is the most for one answer. Ask a narrower question to look further.`;
    case 'stopped': return 'Stopped.';
    case 'answer-timeout': return 'The answer ran out of time.';
    case 'stream-error': return "Couldn't get an answer.";
    default: return web ?? `${server} returned an error.`; // 'error' and any code this build does not know
  }
}

/** The failures a note counts; a breaker call is not one, its tripping call already is. */
const COUNTED = new Set(['timeout', 'closed', 'error', 'web-error']);
/** The failures that mean the server could not be used. */
const SERVER = new Set([...COUNTED, 'breaker']);

export function noteOf({ calls, down }: Pick<Trace, 'calls' | 'down'>): string | null {
  const gone = down.find((d) => d.key === 'reports') ?? down[0];
  if (gone) return gone.key === 'reports' ? 'Your context folders were not available, so this answer uses the job post, the research and your resume.' : `${gone.name} was not available (the server did not start), so this answer uses the rest.`;
  const bad = calls.filter((c) => c.status === 'failed' && c.reason && COUNTED.has(c.reason.code));
  if (!bad.length) return null;
  if (bad.length > 1) return `${bad.length} lookups failed, so this answer may miss what they found.`;
  const [c] = bad;
  if (c.source === 'reports' && c.tool === 'read') {
    const why = { timeout: `gave no answer${c.reason!.n == null ? '' : ` in ${c.reason!.n} s`}`, closed: 'stopped' }[c.reason!.code as string] ?? 'returned an error';
    return `One file in ${c.arg.split('/').slice(0, 2).join('/')} could not be read (it ${why}), so this answer may miss what it says.`;
  }
  return '1 lookup failed, so this answer may miss what it found.';
}

export function summaryOf(calls: ToolCall[]): { label: string; folders: string[]; trailing: string; failed: boolean } {
  const live = calls.filter((c) => c.reason?.code !== 'stopped' && c.status !== 'running'); // a running call is neither tried nor failed
  const running = calls.find((c) => c.status === 'running');
  if (!calls.some((c) => c.status === 'done')) {
    if (!live.length && running) return { label: `${verbOf(running)} ${running.arg}`, folders: [], trailing: '', failed: false };
    if (!live.length) return { label: `${verbOf(calls[0])} ${calls[0].arg}`, folders: [], trailing: 'Stopped.', failed: false };
    const srv = live.filter((c) => c.status === 'failed' && SERVER.has(c.reason!.code));
    const pick = srv.length ? srv : live;
    const keyOf = (c: ToolCall) => (c.source === 'other' ? `other.${c.tool}` : c.source); // 'other' is no server, so an unknown tool is named on its own
    const names = uniq(pick.map(keyOf));
    const word = (s: string) => (s === 'reports' ? 'your context folders' : s === 'web' ? (srv.length ? 'the web' : 'a web search') : pick.find((c) => keyOf(c) === s)!.sourceName);
    const label = names.length === 1 && names[0] === 'web' ? (srv.length ? "Couldn't search the web" : 'Tried a web search') : `${srv.length ? "Couldn't reach" : 'Tried'} ${list(names.map(word), srv.length ? 'or' : 'and')}`;
    return { label: `${label} · ${pick.length} failed ✕`, folders: [], trailing: '', failed: true };
  }
  const done = calls.filter((c) => c.status === 'done');
  const groupOf = (c: ToolCall) => (TOOLS[`${c.source}.${c.tool}`] || c.source === 'other' ? `${c.source}.${c.tool}` : c.source); // an unknown tool counts per server; 'other' is no server, so per tool
  const clauses = uniq(done.map(groupOf)).map((k) => {
    const same = done.filter((c) => groupOf(c) === k);
    return toolOf(same[0]).sum(same.length);
  });
  const nFailed = live.filter((c) => c.status === 'failed').length;
  const budget = calls.find((c) => c.reason?.code === 'budget');
  return {
    label: cap(clauses.length > 2 ? `${clauses.slice(0, -1).join(', ')}, and ${clauses.at(-1)}` : list(clauses, 'and')),
    folders: uniq(done.flatMap((c) => c.result?.folders ?? [])),
    trailing: nFailed ? `${nFailed} failed ✕` : budget ? `stopped at ${budget.reason!.n ?? 8}` : secs(calls.reduce((a, c) => a + (c.ms ?? 0), 0)),
    failed: nFailed > 0,
  };
}

/** The lines shown when a row is opened. */
export function detailOf(c: ToolCall): string[] {
  const kind = c.source === 'web' ? 'Built in' : c.source === 'reports' ? 'Read-only' : 'MCP server';
  const head = `${nameOf(c)} · ${kind} · tool ${c.tool}${c.status === 'denied' || c.ms == null ? '' : ` · ${secs(c.ms)}`}`;
  const result = c.result && `${c.result.text}${c.result.folders?.length ? ` in ${c.result.folders.join(', ')}` : ''}`;
  const why = c.status === 'failed' || c.status === 'denied' ? reasonOf(c) : null;
  return [head, result, why].filter((x): x is string => !!x);
}

export function applyEvent<T extends LiveTrace>(l: T, e: ChatEvent): T {
  if (e.type === 'text') return { ...l, text: l.text + e.text };
  if (e.type === 'down') return { ...l, down: [...l.down, e.down] };
  const i = l.calls.findIndex((c) => c.id === e.call.id);
  return { ...l, calls: i < 0 ? [...l.calls, e.call] : l.calls.map((c, j) => (j === i ? e.call : c)) };
}
