import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ClaudeAuthService, type AuthDeps } from './claude-auth.service';
import { ClaudeAuthController } from './claude-auth.controller';
import type { PipelineService } from '../pipeline/pipeline.service';

// Stub CLI, driven by files in its config folder: `mode` picks the login behaviour, `in` makes `auth status` signed in.
const STUB = `#!/bin/bash
cfg="$CLAUDE_CONFIG_DIR"
env > "$cfg/env.txt"
mode=$(cat "$cfg/mode" 2>/dev/null)
case "$2" in
  status)
    [ -e "$cfg/slow" ] && sleep 0.8
    if [ -e "$cfg/raw" ]; then cat "$cfg/raw"; exit 0; fi
    if [ -e "$cfg/in" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0; fi
    echo '{"loggedIn":false}'; exit 1 ;;
  logout) touch "$cfg/loggedout" ;;
  login)
    case "$mode" in
      exit1) exit 1 ;;
      exit0nolink) exit 0 ;;
      exit1links) printf 'visit:\\nhttps://platform.claude.com/oauth/code/callback?z=9\\n'; exit 1 ;;
      closedin) "$BROWSER" "https://claude.ai/a"; printf 'visit:\\nhttps://platform.claude.com/c?z=9\\n'; exec 0<&-; sleep 3; exit 0 ;;
      shortlived) "$BROWSER" "https://claude.ai/a"; printf 'visit:\\nhttps://platform.claude.com/c?z=9\\n'; sleep 0.4; exit 0 ;;
      badcode) "$BROWSER" "https://claude.ai/a"; printf 'visit:\\nhttps://platform.claude.com/c?z=9\\n'
               while read -r line; do if [ "$line" = good ]; then exit 0; fi; echo "Invalid code" >&2; done ;;
      noisy) trap '' TERM; "$BROWSER" "https://claude.ai/old"; printf 'visit:\\nhttps://platform.claude.com/c?z=9\\n'
             while [ ! -e "$cfg/die" ]; do [ -e "$cfg/speak" ] && echo "Stale failure" >&2; sleep 0.1; done; exit 0 ;;
      nolink) read -r x; exit 0 ;;
      deaf) trap '' TERM; "$BROWSER" "https://claude.ai/deaf"; printf 'visit:\\nhttps://platform.claude.com/c?z=9\\n'; while :; do sleep 0.1; done ;;
      badurl) "$BROWSER" "file:///etc/passwd"
              printf 'visit:\\nhttps://platform.claude.com/oauth/code/callback?z=9\\n' ;;
      onlyurl) "$BROWSER" "https://claude.ai/oauth/authorize?a=1" ;;
      *) "$BROWSER" "https://claude.ai/oauth/authorize?a=1&b=2"
         printf 'Opening browser\\nIf the browser did not open, visit:\\nhttps://platform.claude.com/oauth/code/callback?z=9\\nPaste code here if prompted >' ;;
    esac
    read -r line
    # Written to a temp name and renamed, so a test polling for the file never sees it created but still empty.
    printf '%s' "$line" > "$cfg/code.tmp" && mv "$cfg/code.tmp" "$cfg/code"
    [ "$mode" = onlyurl ] && read -r more && { printf '%s' "$more" > "$cfg/code2.tmp" && mv "$cfg/code2.tmp" "$cfg/code2"; }
    exit 0 ;;
esac
`;

let base: string;
let n = 0;
const awaitFor = async (fn: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
};
/** Polls the public status until the sign-in CLI's error count reaches `n`. */
const errorsAre = async (svc: ClaudeAuthService, n: number) => {
  const end = Date.now() + 3000;
  while ((await svc.status()).errors !== n) {
    if (Date.now() > end) throw new Error(`errors never reached ${n}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};
// Every path the service prints or passes holds a space, newline, $, |, [, * and a leading -.
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), '-ca a\nb$x|[*-'));
  writeFileSync(join(base, 'claude bin'), STUB);
  chmodSync(join(base, 'claude bin'), 0o700);
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

function setup(mode = '', over: Partial<AuthDeps> = {}) {
  const dir = join(base, `case ${++n}`);
  const cfg = join(dir, 'cfg -$|');
  const tmp = join(dir, 'tmp [*]');
  mkdirSync(cfg, { recursive: true });
  mkdirSync(tmp);
  writeFileSync(join(cfg, 'mode'), mode);
  const pipeline = { resumeAi: vi.fn() };
  const svc = new ClaudeAuthService(pipeline as unknown as PipelineService, {
    claudeBin: join(base, 'claude bin'),
    configDir: cfg,
    tmpDir: tmp,
    // The tracked spawner needs a home for its record file; a plain spawn keeps these tests off it.
    spawn: (cmd, args, opts) => spawn(cmd, args, opts),
    ...over,
  });
  const file = (f: string) => join(cfg, f);
  return { svc, pipeline, cfg, tmp, file, read: (f: string) => readFileSync(file(f), 'utf8') };
}

let live: ClaudeAuthService | undefined;
afterEach(() => live?.cancel());
const make = (...a: Parameters<typeof setup>) => {
  const s = setup(...a);
  live = s.svc;
  return s;
};

describe('status / logout', () => {
  it('signed out: exit 1 + {"loggedIn":false} -> loggedIn false; signed in -> true with the method', async () => {
    const s = make();
    expect(await s.svc.status()).toEqual({ loggedIn: false, method: null, email: null, errors: 0, loginOpen: false });
    writeFileSync(s.file('in'), '');
    expect(await s.svc.status()).toEqual({ loggedIn: true, method: 'claude.ai', email: null, errors: 0, loginOpen: false });
  });

  it('email is passed through when signed in and a string; anything else, or signed out, is null', async () => {
    const s = make();
    const status = async (raw: string) => { writeFileSync(s.file('raw'), raw); return (await s.svc.status()).email; };
    expect(await status('{"loggedIn":true,"authMethod":"claude.ai","email":"sam.rivera@gmail.com"}')).toBe('sam.rivera@gmail.com');
    expect(await status('{"loggedIn":true,"authMethod":"claude.ai","email":null}')).toBeNull();
    expect(await status('{"loggedIn":true,"authMethod":"claude.ai","email":42}')).toBeNull();
    expect(await status('{"loggedIn":false,"email":"sam.rivera@gmail.com"}')).toBeNull();
  });

  it.each(['{}', '{"loggedIn":"yes"}', 'not json', ''])('exit 0 with %j is not signed in: only an explicit true counts', async (raw) => {
    const s = make();
    writeFileSync(s.file('raw'), raw);
    expect(await s.svc.status()).toEqual({ loggedIn: false, method: null, email: null, errors: 0, loginOpen: false });
  });

  it('runs with a minimal environment: the app config folder, no ANTHROPIC_* / CLAUDE_CODE_*', async () => {
    process.env.ANTHROPIC_API_KEY = 'k';
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 't';
    try {
      const s = make();
      await s.svc.status();
      const lines = s.read('env.txt').split('\n');
      expect(s.read('env.txt')).toContain(`\nCLAUDE_CONFIG_DIR=${s.cfg}\n`); // not line-split: the path holds a newline
      expect(lines.filter((l) => /^(ANTHROPIC_|CLAUDE_CODE_)/.test(l))).toEqual([]);
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    }
  });

  it('a missing binary or no config folder is an error, not "signed out"', async () => {
    await expect(make('', { claudeBin: join(base, 'nope') }).svc.status()).rejects.toThrow();
    await expect(make('', { configDir: undefined }).svc.status()).rejects.toThrow(/config folder/);
    await expect(make('', { configDir: undefined }).svc.login()).rejects.toThrow(/config folder/);
  });

  it('logout runs auth logout', async () => {
    const s = make();
    await s.svc.logout();
    expect(existsSync(s.file('loggedout'))).toBe(true);
  });
});

describe('login', () => {
  it('resolves the opener link and the printed link; one at a time; the code reaches stdin; exit 0 resumes AI', async () => {
    const s = make();
    const links = await s.svc.login();
    expect(links).toEqual({ url: 'https://claude.ai/oauth/authorize?a=1&b=2', manualUrl: 'https://platform.claude.com/oauth/code/callback?z=9' });
    s.svc.submitCode('abc#def');
    await awaitFor(() => s.pipeline.resumeAi.mock.calls.length > 0);
    expect(s.read('code')).toBe('abc#def');
    expect(s.pipeline.resumeAi).toHaveBeenCalledWith({ signedIn: true });
    expect(readdirSync(s.tmp)).toEqual([]); // the opener folder is removed
    expect(s.read('env.txt')).toMatch(/^BROWSER=[\s\S]*\/open\.sh$/m);
    await expect(s.svc.login()).resolves.toBeTruthy(); // free again
  });

  it('a sign-in left open is replaced: the first CLI is gone, the second gives new links', async () => {
    const s = make();
    const first = s.svc.login();
    await first;
    const a = (s.svc as unknown as { child: { pid: number; exitCode: number | null; signalCode: string | null } }).child;
    const second = await s.svc.login();
    expect(second.url).toBe('https://claude.ai/oauth/authorize?a=1&b=2');
    const b = (s.svc as unknown as { child: typeof a }).child;
    expect(b).not.toBe(a);
    expect(a.signalCode).toBe('SIGTERM'); // killed through its own handle
    expect(a.exitCode === null && a.signalCode === null).toBe(false);
    s.svc.submitCode('x'); // reaches the new one, and the old one's exit did not free the new one's slot
    await awaitFor(() => existsSync(s.file('code')) && s.read('code') === 'x');
    s.svc.cancel();
  });

  it('a CLI that ignores SIGTERM is waited for 3 s at most, then the new sign-in starts anyway', async () => {
    const s = make('deaf', { graceMs: 100 });
    await s.svc.login();
    const deaf = (s.svc as unknown as { child: { kill: (sig: string) => void; exitCode: number | null; signalCode: string | null } }).child;
    writeFileSync(join(s.cfg, 'mode'), '');
    const t = Date.now();
    try {
      await expect(s.svc.login()).resolves.toMatchObject({ url: 'https://claude.ai/oauth/authorize?a=1&b=2' });
      expect(Date.now() - t).toBeGreaterThanOrEqual(2900);
      expect(Date.now() - t).toBeLessThan(6000);
      expect(deaf.exitCode === null && deaf.signalCode === null).toBe(true); // still running: it ignored the signal
    } finally {
      deaf.kill('SIGKILL'); // through its handle; the stub loops forever
      s.svc.cancel();
    }
  }, 15_000);

  it('two callers replacing one open sign-in: the second gets 409, only one new CLI runs', async () => {
    const s = make();
    await s.svc.login();
    const results = await Promise.allSettled([s.svc.login(), s.svc.login()]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
    s.svc.cancel();
  });

  it('cancel kills the CLI, frees the slot and does not resume AI', async () => {
    const s = make();
    await s.svc.login();
    s.svc.cancel();
    await awaitFor(() => readdirSync(s.tmp).length === 0);
    expect(s.pipeline.resumeAi).not.toHaveBeenCalled();
    await expect(s.svc.login()).resolves.toBeTruthy();
  });

  it('a non-https opener link is never handed on; the printed link still is', async () => {
    const s = make('badurl', { graceMs: 100 });
    expect(await s.svc.login()).toEqual({ url: null, manualUrl: 'https://platform.claude.com/oauth/code/callback?z=9' });
  });

  it('only one link appearing still resolves after the grace', async () => {
    const s = make('onlyurl', { graceMs: 100 });
    expect(await s.svc.login()).toEqual({ url: 'https://claude.ai/oauth/authorize?a=1', manualUrl: null });
  });

  it('no link in time: rejects, kills the CLI, removes the folder, frees the slot', async () => {
    const s = make('nolink', { linkWaitMs: 200 });
    await expect(s.svc.login()).rejects.toThrow(/no link/);
    await awaitFor(() => readdirSync(s.tmp).length === 0);
    expect(s.pipeline.resumeAi).not.toHaveBeenCalled();
    writeFileSync(s.file('mode'), '');
    await expect(s.svc.login()).resolves.toBeTruthy();
  });

  it.each(['exit0nolink', 'exit1'])('the CLI ending before any link (%s) rejects at once', async (mode) => {
    const s = make(mode, { linkWaitMs: 5000 });
    const t = Date.now();
    await expect(s.svc.login()).rejects.toThrow(/ended/);
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it('the 5-minute cap kills a sign-in nobody finished (bound shrunk to 300 ms here)', async () => {
    const s = make('', { loginMs: 300 });
    await s.svc.login();
    await awaitFor(() => readdirSync(s.tmp).length === 0);
    expect(s.pipeline.resumeAi).not.toHaveBeenCalled();
  });

  it('status says whether a sign-in is open: yes after login, no once the cap or a cancel ended it', async () => {
    const s = make('', { loginMs: 300 });
    expect((await s.svc.status()).loginOpen).toBe(false);
    await s.svc.login();
    expect((await s.svc.status()).loginOpen).toBe(true);
    await awaitFor(() => readdirSync(s.tmp).length === 0); // the 300 ms cap killed it
    expect((await s.svc.status()).loginOpen).toBe(false);
    const t = make('');
    await t.svc.login();
    expect((await t.svc.status()).loginOpen).toBe(true);
    t.svc.cancel();
    await awaitFor(() => readdirSync(t.tmp).length === 0);
    expect((await t.svc.status()).loginOpen).toBe(false);
  });

  it('a sign-in that completes while the status CLI is slow: loginOpen is what it was when the poll began, not false with loggedIn false', async () => {
    const s = make('shortlived'); // the CLI exits 0 after 0.4 s
    await s.svc.login();
    writeFileSync(s.file('slow'), ''); // the status call itself takes 0.8 s, straddling the exit
    const polled = await s.svc.status();
    expect(polled.loginOpen).toBe(true);
    await awaitFor(() => readdirSync(s.tmp).length === 0);
    expect((await s.svc.status()).loginOpen).toBe(false);
  });

  it('a spawn failure rejects and frees the slot', async () => {
    const s = make('', { claudeBin: join(base, 'nope') });
    await expect(s.svc.login()).rejects.toThrow();
    await expect(s.svc.login()).rejects.toThrow(/ended/); // not "already open"
  });
});

describe('submitCode and the sign-in child going away', () => {
  it('a write to a CLI that closed its stdin does not crash the API (EPIPE is logged)', async () => {
    const s = make('closedin');
    await s.svc.login();
    s.svc.submitCode('a');
    await new Promise((r) => setTimeout(r, 100));
    expect(() => s.svc.submitCode('b')).toThrow(/No sign-in is open/); // the broken pipe is refused, and no uncaught error: vitest fails the run on one
    await new Promise((r) => setTimeout(r, 100));
  });
  it('a code after the CLI exited is refused with a clear error', async () => {
    const s = make('shortlived');
    await s.svc.login();
    await awaitFor(() => s.pipeline.resumeAi.mock.calls.length > 0);
    expect(() => s.svc.submitCode('late')).toThrow(/No sign-in is open/);
  });
  it('a code right after cancel is refused or harmless, never a crash', async () => {
    const s = make('closedin');
    await s.svc.login();
    s.svc.cancel();
    try { s.svc.submitCode('x'); } catch (e) { expect(String(e)).toMatch(/No sign-in/); }
    await new Promise((r) => setTimeout(r, 150));
  });
  it('links from a CLI that already exited non-zero are not handed on', async () => {
    // The grace leaves the CLI time to end: with none, a look between its links and its exit hands them on, as it should.
    const s = make('exit1links', { graceMs: 2000, linkWaitMs: 5000 });
    await expect(s.svc.login()).rejects.toMatchObject({ status: 502 });
  });
  it('a wrong code: the CLI keeps running and the error count rises; a new sign-in resets it', async () => {
    const s = make('badcode');
    await s.svc.login();
    s.svc.submitCode('nope');
    await errorsAre(s.svc, 1);
    s.svc.submitCode('good');
    await awaitFor(() => s.pipeline.resumeAi.mock.calls.length > 0);
    expect((await s.svc.status()).errors).toBe(1); // kept until the next sign-in starts
    await s.svc.login();
    expect((await s.svc.status()).errors).toBe(0);
  });
  it('a replaced CLI that keeps writing to stderr does not touch the live sign-in status', async () => {
    const s = make('noisy');
    await s.svc.login();
    writeFileSync(s.file('mode'), ''); // the second CLI behaves
    await s.svc.login(); // the first ignores SIGTERM: waited 3 s, then replaced
    writeFileSync(s.file('speak'), '');
    await new Promise((r) => setTimeout(r, 500));
    writeFileSync(s.file('die'), '');
    expect((await s.svc.status()).errors).toBe(0);
    s.svc.cancel();
  }, 10000);
  it('errors counts every error line, so a second identical wrong code is seen', async () => {
    const s = make('badcode');
    await s.svc.login();
    s.svc.submitCode('nope');
    await errorsAre(s.svc, 1);
    s.svc.submitCode('nope');
    await errorsAre(s.svc, 2);
    s.svc.cancel();
  });
});

describe('HTTP errors', () => {
  it('no link in time is 504, ended before a link is 502, no config folder is 409', async () => {
    await expect(make('nolink', { linkWaitMs: 200 }).svc.login()).rejects.toMatchObject({ status: 504 });
    await expect(make('exit1').svc.login()).rejects.toMatchObject({ status: 502 });
    await expect(make('', { configDir: undefined }).svc.login()).rejects.toMatchObject({ status: 409 });
    await expect(make('', { configDir: undefined }).svc.status()).rejects.toMatchObject({ status: 409 });
  });
  it('the child gets the TMPDIR of the API', async () => {
    const old = process.env.TMPDIR;
    process.env.TMPDIR = '/x tmp$';
    try {
      const s = make();
      await s.svc.status();
      expect(s.read('env.txt')).toContain('\nTMPDIR=/x tmp$\n');
    } finally {
      if (old === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = old;
    }
  });
});

describe('submitCode', () => {
  it('without a sign-in open it is refused', () => {
    expect(() => make().svc.submitCode('x')).toThrow(/No sign-in/);
  });
  it.each(['', 'a\nb', 'a\rb', 'x'.repeat(3000), 5 as unknown as string])('refuses a bad code %#', async (code) => {
    const s = make();
    await s.svc.login();
    expect(() => s.svc.submitCode(code)).toThrow(/Bad code/);
    s.svc.submitCode('ok'); // the stub saw nothing from the refused one
    await awaitFor(() => existsSync(s.file('code')));
    expect(s.read('code')).toBe('ok');
  });
});

describe('ClaudeAuthController', () => {
  it('delegates each route', async () => {
    const svc = { status: vi.fn().mockResolvedValue({ loggedIn: true }), login: vi.fn().mockResolvedValue({ url: 'u' }), submitCode: vi.fn(), cancel: vi.fn(), logout: vi.fn().mockResolvedValue(undefined) };
    const c = new ClaudeAuthController(svc as never);
    expect(await c.status()).toEqual({ loggedIn: true });
    expect(await c.login()).toEqual({ url: 'u' });
    c.code({ code: 'k' });
    expect(svc.submitCode).toHaveBeenCalledWith('k');
    c.cancel();
    await c.logout();
    expect(svc.cancel).toHaveBeenCalled();
    expect(svc.logout).toHaveBeenCalled();
  });
});
