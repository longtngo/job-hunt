import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { BrowserContext } from 'playwright';
import { APPLY_GATE } from '../apply/apply-browser';
import { ApplyService } from '../apply/apply.service';
import type { Gate } from '../apply/gate';
import { ProfileService } from '../profile/profile.service';
import { errCode } from '../reader/page-reader';
import { LoginViewer } from './linkedin-viewer';

/** Where the sign-in starts and the SSO hosts its redirect flows need (a same-page redirect; popups stay closed). */
const START = 'https://my.greenhouse.io/users/sign_in';
const SELF = 'https://my.greenhouse.io/users/self';
const HOSTS = ['my.greenhouse.io', 'accounts.google.com', 'appleid.apple.com', 'www.linkedin.com'];
/** One small GET: tens of milliseconds on a healthy connection. Past this it counts as an error. The view's own 2 s poll and its navigation checks skip while one is in flight (`checking`), so a stalled connection never stacks up requests. */
const SELF_TIMEOUT_MS = 10_000;

/** Only specs set these (the apply browser is offline under vitest, and `context.request` ignores Chrome's host rules). */
export type GreenhouseOpts = { start?: string; selfUrl?: string; hosts?: string[] };
const GREENHOUSE_OPTS = Symbol('GREENHOUSE_OPTS');
export type SelfResult = 'ok' | 'none' | 'error';
/** Why an unexpected answer was one: the HTTP status, or a coarse code for a thrown error. Never a body, a cookie or an email. */
export type SelfWhy = { status: number } | { code: string };

/**
 * Signed in? `GET <self>` with the context's cookies, no redirects, classified positively: 200 with a JSON object is
 * `ok`, 401 is `none`, anything else (302, 406, another status, a non-JSON 200, a network error or a timeout) is `error`.
 * It bypasses the gate, so it leaves no gate event.
 */
export async function selfCheck(ctx: BrowserContext, selfUrl: string, onError?: (why: SelfWhy) => void): Promise<SelfResult> {
  let status: number;
  let text: string;
  try {
    const r = await ctx.request.get(selfUrl, { headers: { accept: 'application/json' }, maxRedirects: 0, timeout: SELF_TIMEOUT_MS });
    status = r.status();
    if (status === 401) return 'none';
    text = status === 200 ? await r.text() : '';
  } catch (e) {
    onError?.({ code: errCode(e) });
    return 'error';
  }
  if (status === 200) {
    try {
      const body: unknown = JSON.parse(text);
      if (typeof body === 'object' && body !== null) return 'ok';
    } catch {
      // not JSON: logged below with the status
    }
  }
  onError?.({ status });
  return 'error';
}

/** The Greenhouse instance: the apply browser itself, in the user window while open, behind the apply service's guard. */
@Injectable()
export class GreenhouseViewer extends LoginViewer {
  readonly selfUrl: string;

  constructor(apply: ApplyService, @Inject(APPLY_GATE) gate: Gate, profile: ProfileService, @Optional() @Inject(GREENHOUSE_OPTS) opts: GreenhouseOpts = {}) {
    const selfUrl = opts.selfUrl ?? SELF;
    let checking = false;
    // The 2 s poll repeats a failing answer: log it once per view page.
    const warned = new WeakSet<object>();
    const warnOnce = (page: object, why: SelfWhy) => {
      if (warned.has(page)) return;
      warned.add(page);
      new Logger('GreenhouseViewer').warn({ event: 'greenhouse-self', ...why });
    };
    super({
      name: 'greenhouse',
      start: opts.start ?? START,
      hosts: opts.hosts ?? HOSTS,
      guard: apply.loginGuard(),
      browser: { context: () => apply.context() },
      // As runner.input does (design §4 D): the sign-in's own POSTs pass in the user window.
      onOpen: () => {
        gate.reset();
        gate.armUser();
      },
      onInput: (type) => gate.noteUserAction(type),
      onEnd: () => gate.closeUser(),
      onLogin: () => profile.setGreenhouse('ok', 'view'),
      checkLogin: async (page, ctx) => {
        if (checking) return { ok: false }; // the earlier check has not answered yet: this tick asks nothing
        checking = true;
        try {
          return { ok: (await selfCheck(ctx, selfUrl, (why) => warnOnce(page, why))) === 'ok' };
        } finally {
          checking = false;
        }
      },
    });
    this.selfUrl = selfUrl;
  }
}
