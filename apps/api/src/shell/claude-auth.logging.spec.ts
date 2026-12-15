import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ClaudeAuthService } from './claude-auth.service';
import type { PipelineService } from '../pipeline/pipeline.service';

let base: string;
const STUB = (line: string) => `#!/bin/bash\necho '${line}' >&2\nexit 1\n`;
beforeAll(() => { base = mkdtempSync(join(tmpdir(), 'prr-g2-ca-')); });
afterAll(() => rmSync(base, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

/** Every string any Nest Logger method or console method received. */
function spyAll() {
  const seen: string[] = [];
  const rec = (...a: unknown[]) => { seen.push(a.map(String).join(' ')); };
  for (const m of ['log', 'warn', 'error', 'debug', 'verbose', 'fatal'] as const) vi.spyOn(Logger.prototype, m).mockImplementation(rec as never);
  for (const m of ['log', 'warn', 'error', 'debug', 'info'] as const) vi.spyOn(console, m).mockImplementation(rec);
  for (const m of ['log', 'warn', 'error', 'debug', 'verbose', 'fatal'] as const) vi.spyOn(Logger, m).mockImplementation(rec as never);
  return seen;
}
function make(bin: string, name: string) {
  const dir = join(base, name);
  const cfg = join(dir, 'cfg'); const tmp = join(dir, 'tmp');
  mkdirSync(cfg, { recursive: true }); mkdirSync(tmp);
  return new ClaudeAuthService({ resumeAi: vi.fn() } as unknown as PipelineService, {
    claudeBin: bin, configDir: cfg, tmpDir: tmp, spawn: (c, a, o) => spawn(c, a, o), linkWaitMs: 3000, graceMs: 50,
  });
}
const stub = (name: string, line: string) => { const p = join(base, name); writeFileSync(p, STUB(line)); chmodSync(p, 0o700); return p; };

describe('sign-in CLI failures reach a log', () => {
  it('CLI stderr text is logged', async () => {
    const seen = spyAll();
    const svc = make(stub('cli-fail', 'proxy-err-XYZ'), 'a');
    await expect(svc.login()).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 200));
    expect(seen.join('\n'), `log calls: ${JSON.stringify(seen)}`).toContain('proxy-err-XYZ');
  });
  it('control: a log line carrying the exit code IS emitted (the spy works)', async () => {
    const seen = spyAll();
    await expect(make(stub('cli-fail2', 'x'), 'b').login()).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 200));
    expect(seen.join('\n')).toContain('sign-in ended (1)');
  });
  it('a spawn error (ENOENT) message is logged', async () => {
    const seen = spyAll();
    await expect(make(join(base, 'does-not-exist'), 'c').login()).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 200));
    expect(seen.join('\n'), `log calls: ${JSON.stringify(seen)}`).toMatch(/ENOENT/);
  });

  const script = (name: string, body: string) => { const p = join(base, name); writeFileSync(p, `#!/bin/bash\n${body}\n`); chmodSync(p, 0o700); return p; };
  const settle = () => new Promise((r) => setTimeout(r, 400));

  it('a URL query (code=, state=) and the pasted code never reach the log; the rest of the line does', async () => {
    const seen = spyAll();
    const svc = make(script('cli-echo', `echo 'https://claude.ai/oauth/authorize?code=SECRETCODE&state=SECRETSTATE ' \nread l\necho "bad code: $l at https://claude.ai/x?code=SECRETCODE2#state=SECRETSTATE2 end" >&2\nexit 1`), 'd');
    await svc.login();
    svc.submitCode('PASTED-$(x)|[*]-secret');
    await settle();
    const all = seen.join('\n');
    expect(all).toContain('bad code:');
    expect(all).toContain('https://claude.ai/x?<redacted>');
    expect(all).toContain(' end');
    for (const secret of ['SECRETCODE', 'SECRETSTATE', 'PASTED-$(x)|[*]-secret']) expect(all, secret).not.toContain(secret);
  });
  it('stderr logging is bounded to 2 KB per sign-in, kept from the END, line by line, control characters removed', async () => {
    const seen = spyAll();
    const svc = make(script('cli-flood', `for i in $(seq 1 200); do printf 'line-%s %0100d\\r\\n\\033[31m' $i 0 >&2; done\nexit 1`), 'e');
    await expect(svc.login()).rejects.toThrow();
    await settle();
    const lines = seen.filter((l) => l.includes('sign-in stderr:'));
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.map((l) => l.replace('sign-in stderr: ', '')).join('').length).toBe(2048);
    // The reason a CLI fails is the LAST thing it prints, so the budget keeps the tail (probe.ts's TAIL_BYTES does the
    // same); the head is what a flood spends the budget on.
    expect(lines.some((l) => l.includes('line-200')), `first logged line: ${lines[0]}`).toBe(true);
    expect(lines.some((l) => l.includes('line-1 ')), 'the head was kept instead of the tail').toBe(false);
    expect(lines.join('')).not.toMatch(/[^\P{Cc}\t]/u);
  });
  it('a URL query split across two stderr writes never reaches the log', async () => {
    const seen = spyAll();
    // Two writes with a gap: the first ends mid-query, so per-chunk scrubbing would see a bare secret with no URL prefix.
    const svc = make(script('cli-split', `echo 'https://platform.claude.com/oauth/code/callback?z=9'\nprintf 'https://claude.ai/x?code=' >&2\nsleep 0.3\nprintf 'SECRETSPLIT rest\\n' >&2\nexit 1`), 'h1');
    await svc.login();
    await settle();
    const all = seen.join('\n');
    expect(all, `log calls: ${JSON.stringify(seen)}`).toContain('https://claude.ai/x?<redacted>');
    expect(all, 'SECRETSPLIT').not.toContain('SECRETSPLIT');
    // The unfinished half is carried, not logged: logging it would emit the line twice, once with the secret still in it.
    expect(seen.filter((l) => l.includes('https://claude.ai/x')).length, `log calls: ${JSON.stringify(seen)}`).toBe(1);
  });
  it('a pasted code containing a control character never reaches the log', async () => {
    const seen = spyAll();
    const svc = make(script('cli-ctrl', `echo 'https://platform.claude.com/oauth/code/callback?z=9'\nread l\necho "bad code: $l" >&2\nexit 1`), 'h2');
    await svc.login();
    svc.submitCode('FAKECTRL\u0007SECRET');
    await settle();
    const all = seen.join('\n');
    expect(all, `log calls: ${JSON.stringify(seen)}`).toContain('bad code: <redacted>');
    for (const frag of ['FAKECTRL', 'SECRET']) expect(all, frag).not.toContain(frag);
  });
  it('a sign-in the user replaced still logs the CLI it abandoned', async () => {
    const seen = spyAll();
    const cnt = join(base, 'noisy-count');
    const spoke = join(base, 'noisy-spoke');
    // Ignores SIGTERM and outlives the replacement's 3 s wait by a wide margin, so the second sign-in really does start
    // while the first is still running. Run 1 prints and touches `spoke`; the test waits for that before replacing, so
    // the text was already buffered. The check follows immediately, inside the first CLI's life: it cannot be satisfied
    // by that CLI dying on its own, which is the only other way its text could reach the log.
    const svc = make(script('cli-noisy', `n=$(( $(cat '${cnt}' 2>/dev/null || echo 0) + 1 )); echo "$n" > '${cnt}'\necho 'https://platform.claude.com/oauth/code/callback?z=9'\ntrap '' TERM\nif [ "$n" = 1 ]; then echo 'abandoned-cli-err' >&2; touch '${spoke}'; fi\nsleep 8\nexit 1`), 'h3');
    await svc.login();
    const waited = Date.now() + 8000;
    while (!existsSync(spoke) && Date.now() < waited) await new Promise((r) => setTimeout(r, 20));
    expect(existsSync(spoke), 'the first CLI never printed').toBe(true);
    rmSync(spoke, { force: true });
    await svc.login(); // replaces the first; its buffered text is logged before the 3 s wait even begins
    await settle(); // 400 ms, well inside the first CLI's 8 s life
    expect(seen.join('\n'), `log calls: ${JSON.stringify(seen)}`).toContain('abandoned-cli-err');
  }, 25000);
  it('a code echoed after a later code is still masked, and a code with no trailing newline is too', async () => {
    const seen = spyAll();
    // The CLI echoes the FIRST code on a line it never ends, then the user submits a second one. Masking against only
    // the newest code would leave the first in the log in plaintext.
    const svc = make(script('cli-twocode', `echo 'https://platform.claude.com/oauth/code/callback?z=9'\nread a\nprintf 'Invalid: FAKEONE' >&2\nread b\nprintf 'bad: %s\\n' "$b" >&2\nexit 1`), 'h4');
    await svc.login();
    svc.submitCode('FAKEONE');
    svc.submitCode('FAKETWO');
    await settle();
    const all = seen.join('\n');
    expect(all, `log calls: ${JSON.stringify(seen)}`).toContain('Invalid: <redacted>');
    expect(all).toContain('bad: <redacted>');
    for (const secret of ['FAKEONE', 'FAKETWO']) expect(all, secret).not.toContain(secret);
  });
  it("a shorter code submitted before a longer one does not leave the longer one's tail in the log", async () => {
    const seen = spyAll();
    // The CLI echoes both codes. Masking the short one first would cut the long one and leave its remainder in the log.
    const svc = make(script('cli-substr', `echo 'https://platform.claude.com/oauth/code/callback?z=9'\nread -r a\nprintf 'got: XY\\n' >&2\nread -r b\nprintf 'got: XYZW\\n' >&2\nexit 1`), 'h8');
    await svc.login();
    svc.submitCode('XY');
    svc.submitCode('XYZW');
    await settle();
    const all = seen.join('\n');
    expect(all, `log calls: ${JSON.stringify(seen)}`).toContain('got: <redacted>');
    expect(all, "the longer code's tail survived the mask").not.toContain('ZW');
  });
  it('a CLI that ignores SIGTERM has its buffered failure text logged at cancel, not held until it dies', async () => {
    const seen = spyAll();
    const svc = make(script('cli-deaf', `echo 'https://platform.claude.com/oauth/code/callback?z=9'\ntrap '' TERM\necho 'deaf-cli-err' >&2\nsleep 8\nexit 1`), 'h5');
    await svc.login();
    await settle(); // let it print, so the text is buffered and not already logged
    svc.cancel();
    await settle();
    expect(seen.join('\n'), `log calls: ${JSON.stringify(seen)}`).toContain('deaf-cli-err');
  }, 15000);
  it('a line longer than the budget keeps its END, where the reason is', async () => {
    const seen = spyAll();
    // No URL is offered, so the CLI exits before the first poll: the sign-in ends and its buffered text is flushed.
    const svc = make(script('cli-longline', `printf 'start' >&2\nprintf '%03000d' 0 >&2\nprintf ' END-REASON\\n' >&2\nexit 1`), 'h6');
    await expect(svc.login()).rejects.toThrow();
    await settle();
    const lines = seen.filter((l) => l.includes('sign-in stderr:'));
    const text = lines.map((l) => l.replace('sign-in stderr: ', '')).join('');
    expect(text, `logged: ${JSON.stringify(lines)}`).toContain('END-REASON');
    expect(text, 'the head of the line was kept instead of its end').not.toContain('start');
    expect(text.length).toBe(2048);
  });
  it('the 2 KB budget is for the whole sign-in: text logged at cancel is not logged again at exit', async () => {
    const seen = spyAll();
    // The CLI touches a marker after its first line and then blocks on stdin, so cancel() provably happens after that
    // line was written; neither the order nor its arrival is left to timing.
    const spoke = join(base, 'twice-spoke');
    const svc = make(script('cli-twice', `echo 'https://platform.claude.com/oauth/code/callback?z=9'\ntrap '' TERM\nprintf '%03000d' 0 >&2\nprintf ' FIRST\\n' >&2\ntouch '${spoke}'\nread x\nprintf '%03000d' 1 >&2\nprintf ' SECOND\\n' >&2\nexit 1`), 'h7');
    await svc.login();
    const waited = Date.now() + 8000;
    while (!existsSync(spoke) && Date.now() < waited) await new Promise((r) => setTimeout(r, 20));
    expect(existsSync(spoke), 'the CLI never printed its first line').toBe(true);
    rmSync(spoke, { force: true });
    await settle(); // the marker proves the CLI wrote it; this lets the API read it before the flush
    svc.cancel(); // logs the end of the first 3006-char line
    svc.submitCode('GATE'); // releases the CLI, which prints a second long line and exits
    await settle();
    const lines = seen.filter((l) => l.includes('sign-in stderr:'));
    const text = lines.map((l) => l.replace('sign-in stderr: ', '')).join('');
    expect(text, `logged ${text.length} chars`).toContain('FIRST');
    expect(text, 'the budget was spent twice').not.toContain('SECOND');
    expect(text.length).toBe(2048);
  });
  it('failure path: one sign-in flooding does not stop the next sign-in logging its own stderr', async () => {
    const seen = spyAll();
    await expect(make(script('cli-flood2', `yes 'noise-line' | head -n 500 >&2\nexit 1`), 'f').login()).rejects.toThrow();
    await expect(make(stub('cli-after', 'second-run-err'), 'g').login()).rejects.toThrow();
    await settle();
    expect(seen.join('\n')).toContain('second-run-err');
  });
});
