import { BadGatewayException, BadRequestException, ConflictException, GatewayTimeoutException, Injectable, Logger, Optional } from '@nestjs/common';
import { execFile, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { readConfig } from '../config';
import { PipelineService } from '../pipeline/pipeline.service';
import { spawnTracked } from './children';
import { SHELL } from './shell-mode';

interface AuthStatus {
  loggedIn: boolean;
  method: string | null;
  /** The account's email, when signed in with a Claude account and the CLI reports one. */
  email: string | null;
  /** How many non-blank stderr writes the sign-in CLI has made in this sign-in; a second identical one still counts. */
  errors: number;
  /** The sign-in CLI is still open (it ends on success, on cancel, and at its own time cap); the page stops waiting once it is not. */
  loginOpen: boolean;
}
interface LoginLinks {
  /** What the CLI asked the system to open; completes through the CLI's own localhost callback. */
  url: string | null;
  /** The link printed for pasting a code back, when the browser cannot reach localhost. */
  manualUrl: string | null;
}

export interface AuthDeps {
  claudeBin: string;
  configDir?: string;
  tmpDir: string;
  spawn: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess;
  /** How long login() waits for a link, how long the CLI may stay open, and how long after the first link it waits for the second. */
  linkWaitMs: number;
  loginMs: number;
  graceMs: number;
}

const defaults: AuthDeps = {
  claudeBin: SHELL?.claudeBin ?? 'claude',
  configDir: SHELL?.claudeConfigDir,
  tmpDir: tmpdir(),
  spawn: (cmd, args, opts) => spawnTracked(readConfig().home, cmd, args, opts),
  linkWaitMs: 15_000,
  loginMs: 5 * 60_000,
  graceMs: 1_000,
};

/** Only an https link is ever handed to the web app to open. */
const HTTPS = /^https:\/\/\S+$/;
const run = promisify(execFile);
/** At most this much CLI stderr is logged per sign-in. */
const STDERR_LOG_MAX = 2048;
/** How much of an unfinished line is kept while it waits for its end: the END is what a long line states. */
const STDERR_TAIL_MAX = STDERR_LOG_MAX * 2;

@Injectable()
export class ClaudeAuthService {
  private readonly log = new Logger('claude-auth');
  private readonly d: AuthDeps;
  private child: ChildProcess | null = null;
  private errors = 0;
  /** The open sign-in's own state. `codes` is every code it was handed, so a late echo of ANY of them is still masked:
   *  one slot would let a second submission unmask the first. `flush` logs what its stderr handler buffered, so text is
   *  not held until a CLI that ignores SIGTERM finally dies. Replaced by each login(); that child keeps its own. */
  private signIn: { child: ChildProcess; codes: string[]; flush: () => void } | null = null;

  constructor(private readonly pipeline: PipelineService, @Optional() deps?: Partial<AuthDeps>) {
    this.d = { ...defaults, ...deps };
  }

  /** Minimal environment: ANTHROPIC_* and CLAUDE_CODE_* would replace the app's own login. Throws outside the app's own config folder, never touching ~/.claude. */
  private env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    if (!this.d.configDir) throw new ConflictException('Claude sign-in needs the app\'s own config folder');
    return { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, CLAUDE_CONFIG_DIR: this.d.configDir, ...extra };
  }

  private async auth(sub: 'status' | 'logout') {
    const args = sub === 'status' ? ['auth', 'status', '--json'] : ['auth', 'logout'];
    return run(this.d.claudeBin, args, { env: this.env(), timeout: 20_000, encoding: 'utf8' });
  }

  async status(): Promise<AuthStatus> {
    // Read before the slow CLI call: a sign-in that completes meanwhile must not read as "ended, not signed in" ({loggedIn:false, loginOpen:false}).
    const loginOpen = this.child !== null;
    let out: string;
    try {
      out = (await this.auth('status')).stdout;
    } catch (e) {
      // Signed out exits 1 and prints {"loggedIn":false}; a missing binary or a timeout is a real failure.
      if ((e as { code?: unknown }).code !== 1) throw e;
      out = (e as { stdout?: string }).stdout ?? '';
    }
    let j: { loggedIn?: unknown; authMethod?: unknown; email?: unknown } = {};
    try {
      j = JSON.parse(out);
    } catch {
      // unparsable: not signed in
    }
    // Positive: only an explicit true counts as signed in.
    const loggedIn = j.loggedIn === true;
    return {
      loggedIn,
      method: loggedIn && typeof j.authMethod === 'string' ? j.authMethod : null,
      email: loggedIn && typeof j.email === 'string' ? j.email : null,
      errors: this.errors,
      loginOpen,
    };
  }

  async logout(): Promise<void> {
    await this.auth('logout');
  }

  /** Starts the CLI's sign-in without opening a browser: the CLI's opener is a script that only records the link. */
  async login(): Promise<LoginLinks> {
    // A sign-in left open (a wrong code keeps the CLI waiting; a reload or leaving the page forgets it) is replaced, not refused.
    const open = this.child;
    if (open) {
      // One that ignores SIGTERM is left alive, so its failure text is logged now rather than held until it dies.
      if (this.signIn?.child === open) this.signIn.flush();
      const gone = new Promise<void>((r) => { open.once('exit', () => r()); if (open.exitCode !== null || open.signalCode !== null) r(); });
      open.kill('SIGTERM');
      // ponytail: 3 s for the CLI to die on SIGTERM; one that ignores it is left running and the new one starts anyway.
      await Promise.race([gone, new Promise<void>((r) => setTimeout(r, 3000).unref())]);
      if (this.child === open) this.child = null;
      // A second caller that got here first has already started its own: not a third.
      else if (this.child) throw new ConflictException('A sign-in is already open');
    }
    const env = this.env();
    const dir = mkdtempSync(join(this.d.tmpDir, 'jh-login-')); // 0700
    const opener = join(dir, 'open.sh');
    // Written to a temp name and renamed, so a poll never reads half a link.
    writeFileSync(opener, '#!/bin/sh\nprintf \'%s\' "$1" > "$0.tmp" && mv "$0.tmp" "$0.url"\n');
    chmodSync(opener, 0o700);
    const child = this.d.spawn(this.d.claudeBin, ['auth', 'login', '--claudeai'], { env: { ...env, BROWSER: opener }, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    this.errors = 0;
    let out = '';
    let exited = false;
    // Scrubbed lines waiting for the exit that decides what the budget keeps. The reason a CLI fails is at the END of
    // its output, so the budget is taken from the tail (as probe.ts's TAIL_BYTES does), which needs the whole run.
    const codes: string[] = [];
    let buf: string[] = [];
    let bufLen = 0;
    let tail = ''; // an incomplete line carried across chunks: a secret split by a chunk boundary is scrubbed as one line
    let logged = 0; // chars already written for this sign-in, so a flush on abandonment cannot spend the budget twice
    const push = (line: string) => {
      buf.push(line);
      bufLen += line.length;
      while (buf.length > 1 && bufLen > STDERR_LOG_MAX * 32) bufLen -= buf.shift()!.length; // bounded while the CLI runs
    };
    const flush = () => {
      // The carried tail is raw text: it has not been through scrub yet, so it is scrubbed here, not pushed as-is.
      if (tail) {
        const t = this.scrub(tail, codes).trim();
        tail = '';
        if (t) push(t);
      }
      const keep: string[] = [];
      let n = 0;
      for (let i = buf.length - 1; i >= 0; i--) {
        const room = STDERR_LOG_MAX - logged - n;
        if (room <= 0) break;
        // The END of a line longer than the room: what it states is at its end, and the fragment sits nearer the newer output.
        if (buf[i].length > room) {
          keep.unshift(buf[i].slice(-room));
          break;
        }
        keep.unshift(buf[i]);
        n += buf[i].length;
      }
      buf = [];
      bufLen = 0;
      for (const line of keep) if (line) { this.log.warn(`sign-in stderr: ${line}`); logged += line.length; }
    };
    this.signIn = { child, codes, flush };
    child.stdout?.on('data', (b: Buffer) => (out += b));
    // A write after the CLI is gone (EPIPE) must not become an uncaught 'error' on the API.
    child.stdin?.on('error', (e) => this.log.warn(`sign-in stdin: ${e.message}`));
    child.stderr?.on('data', (b: Buffer) => {
      const parts = (tail + b.toString()).split(/[\r\n]+/);
      tail = parts.pop() ?? '';
      // A line the CLI never ends must not grow without bound; its END is kept, where the reason is.
      if (tail.length > STDERR_TAIL_MAX) tail = tail.slice(-STDERR_TAIL_MAX);
      // A replaced CLI that is still talking must not touch the live sign-in's status. Its output is still logged:
      // that is the failure text the user would paste into a bug report.
      if (this.child === child && /\S/.test(String(b))) this.errors++;
      for (const line of parts) {
        const t = this.scrub(line, codes).trim();
        if (t) push(t);
      }
    });
    const cap = setTimeout(() => child.kill('SIGTERM'), this.d.loginMs);
    cap.unref();
    child.once('exit', (code) => {
      exited = true;
      clearTimeout(cap);
      if (this.child === child) this.child = null;
      if (this.signIn?.child === child) this.signIn = null;
      rmSync(dir, { recursive: true, force: true });
      flush();
      this.log.log(`sign-in ended (${code})`);
      if (code === 0) this.pipeline.resumeAi({ signedIn: true });
    });
    child.once('error', (e) => {
      this.log.warn(`sign-in spawn failed: ${this.scrub(e.message, codes)}`);
      child.emit('exit', null);
    }); // spawn failed: no exit event follows

    const read = (): LoginLinks => {
      let url: string | null = null;
      try {
        const v = readFileSync(`${opener}.url`, 'utf8').trim();
        if (HTTPS.test(v)) url = v;
      } catch {
        // not written yet, or the folder is gone
      }
      // A link counts once whitespace follows it: a chunk boundary may cut it.
      const m = /https:\/\/\S+(?=\s)/.exec(out);
      return { url, manualUrl: m ? m[0] : null };
    };
    return new Promise((resolve, reject) => {
      const start = Date.now();
      let first = 0;
      const poll = setInterval(() => {
        const now = Date.now();
        // First: links from a CLI that already exited (its opener folder is gone, its output stale) are not handed on.
        if (exited) {
          clearInterval(poll);
          return reject(new BadGatewayException('The sign-in ended before it gave a link'));
        }
        const links = read();
        if ((links.url || links.manualUrl) && !first) first = now;
        if ((links.url && links.manualUrl) || (first && now - first >= this.d.graceMs)) {
          clearInterval(poll);
          return resolve(links);
        }
        if (now - start >= this.d.linkWaitMs) {
          clearInterval(poll);
          child.kill('SIGTERM');
          reject(new GatewayTimeoutException('The sign-in gave no link in time'));
        }
      }, 25);
    });
  }

  /** Hands the pasted code to the open sign-in. One line only: a newline inside would answer later prompts. */
  submitCode(code: string): void {
    const stdin = this.child?.stdin;
    if (!stdin?.writable) throw new ConflictException('No sign-in is open');
    if (typeof code !== 'string' || !/^[^\r\n]{1,2048}$/.test(code)) throw new BadRequestException('Bad code');
    // Kept for the whole sign-in: a CLI that echoes an earlier code after a later one must still have it masked.
    // Longest first: masking a short code first would cut a longer one that starts with it and leave the rest of it in the log.
    this.signIn?.codes.push(code);
    this.signIn?.codes.sort((a, b) => b.length - a.length);
    stdin.write(`${code}\n`);
  }

  /**
   * One line of CLI text made safe to log. Every code this sign-in was handed is masked FIRST, against the raw line: a
   * control character inside one would otherwise be turned into a space before the mask ever sees it. Then control
   * characters go, and any http(s) URL query or fragment is dropped.
   * What this deliberately does not cover, so the log is not a place to put a secret in the first place: a secret the
   * CLI prints outside an http(s) URL query (a path segment, a custom scheme, a Bearer or token line), a secret the
   * CLI transforms before echoing it (case, percent-encoding, a trimmed trailing space), and a code never submitted here.
   */
  private scrub(line: string, codes: string[]): string {
    let t = line;
    for (const c of codes) if (c) t = t.split(c).join('<redacted>');
    return t.replace(/\p{Cc}/gu, ' ').replace(/(https?:\/\/[^\s?#]*)[?#]\S*/gi, '$1?<redacted>');
  }

  cancel(): void {
    if (!this.child) return;
    // One that ignores SIGTERM would hold its failure text until it dies, or until the API process exits first.
    this.signIn?.flush();
    this.child.kill('SIGTERM');
  }
}
