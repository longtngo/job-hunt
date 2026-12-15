import { buildDiagnostics } from './diagnostics';

const base = { version: '2026.12.0', os: 'linux x64 6.1', health: { ok: true }, shellLog: '', apiLog: '', home: '/home/long' };
const lines = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}${i}`).join('\n') + '\n';
const section = (t: string, a: string, b: string) => t.slice(t.indexOf(a) + a.length, b ? t.indexOf(b) : undefined).split('\n').filter(Boolean);

describe('buildDiagnostics', () => {
  it('replaces home with ~ everywhere, including the health answer', () => {
    const t = buildDiagnostics({ ...base, health: { dir: '/home/long/x' }, shellLog: 'open /home/long/.job-hunt\n', apiLog: 'at /home/long/a/b.js\n' });
    expect(t).not.toContain('/home/long');
    expect(t).toContain('~/.job-hunt');
    expect(t).toContain('"dir":"~/x"');
  });
  it('keeps only the last 200 lines of each log', () => {
    const t = buildDiagnostics({ ...base, shellLog: lines(500, 's'), apiLog: lines(250, 'a') });
    const s = section(t, '--- shell.log\n', '--- api.log');
    const a = section(t, '--- api.log\n', '');
    expect(s).toHaveLength(200);
    expect(s[0]).toBe('s300');
    expect(s.at(-1)).toBe('s499');
    expect(a).toHaveLength(200);
    expect(a[0]).toBe('a50');
  });
  it('a short log is kept whole; an empty one and a null health do not break it', () => {
    expect(buildDiagnostics({ ...base, shellLog: 'one\ntwo\n' })).toContain('--- shell.log\none\ntwo\n--- api.log');
    expect(buildDiagnostics({ ...base, health: null })).toContain('health null');
  });
  it('includes version and os', () => expect(buildDiagnostics(base).split('\n')[0]).toBe('job-hunt 2026.12.0 linux x64 6.1'));
});
