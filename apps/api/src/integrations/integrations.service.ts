import { ConflictException, Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit, Optional } from '@nestjs/common';
import { LINKEDIN_MAX, type LinkedinIntegration } from '@jh/shared';
import { CareerService } from '../career/career.service';
import { PAGE_READER } from '../pipeline/pipeline.module';
import { ProfileService } from '../profile/profile.service';
import { errName, LinkedinBrowser } from '../reader/linkedin-browser';
import { LinkedinLane, within } from '../reader/linkedin-lane';
import { ReaderError, type PageReader } from '../reader/page-reader';
import { LinkedinViewer } from './linkedin-viewer';

type Task = NonNullable<LinkedinIntegration['task']>;

const LOGOUT = 'https://www.linkedin.com/m/logout';
const SIGN_OUT_BOUND_MS = 15_000; // a page and one LinkedIn load: a few seconds on a healthy Chrome
const PROFILE_PAGES = ['https://www.linkedin.com/in/me/', 'https://www.linkedin.com/in/me/details/experience/'];
/** Read only for the career record, and only while its switch is on. */
const CAREER_PAGES = { certifications: 'https://www.linkedin.com/in/me/details/certifications/', education: 'https://www.linkedin.com/in/me/details/education/' };
export const COPY = {
  viewOpen: 'Close the LinkedIn login first.',
  busy: 'LinkedIn is busy; try again when the current check finishes.',
  checkNetwork: "The check couldn't reach LinkedIn (network error). It will be checked on the next LinkedIn read, or click Check now.",
  checkLocked: "Couldn't start the LinkedIn browser on the server. The app's LinkedIn browser is busy. Try again in a moment.",
  checkStart: "Couldn't start the LinkedIn browser on the server. Try Check now again in a moment.",
  checkUnknown: "The check couldn't tell whether LinkedIn is logged in. Try Check now again.",
  readWall: "Couldn't read your profile: LinkedIn asked to sign in. Log in again, or upload a PDF instead.",
  readFailed: "Couldn't read your profile. Try again, or upload a PDF instead.",
  notAdded: 'Add LinkedIn first.',
  failed: 'Something went wrong. Try again.',
};

/**
 * The LinkedIn integration (I4, I7, I11): Check now and the profile read run as one background task at a time; every
 * LinkedIn navigation and every state or text write here happens inside a lane hold, and a task re-checks that the
 * integration still exists once it holds the lane, so Log out / Remove are never overtaken by a late outcome.
 */
@Injectable()
export class IntegrationsService implements OnModuleInit, OnModuleDestroy {
  private task: Task | null = null;
  private readonly stop = new AbortController();
  private readonly log = new Logger('integrations');

  constructor(
    private readonly profile: ProfileService,
    private readonly lane: LinkedinLane,
    private readonly browser: LinkedinBrowser,
    @Inject(PAGE_READER) private readonly reader: PageReader,
    private readonly viewer: LinkedinViewer,
    @Optional() private readonly career?: CareerService,
  ) {}

  // Tasks, Log out and Remove refuse while a view is starting or open; a view login drops a finished task's error.
  onModuleInit(): void {
    this.browser.onReadOutcome = (o) => this.profile.linkedinReadOutcome(o);
    this.viewer.onLogin = () => this.loginChanged();
  }

  onModuleDestroy(): void {
    this.stop.abort(new Error('shutting down'));
  }

  get(): { linkedin: LinkedinIntegration } {
    return {
      linkedin: { ...this.profile.linkedin(), task: this.task && { ...this.task }, view: this.viewer.state },
    };
  }

  /** The login changed (view login, Log out): a finished task's error no longer applies. A running task stays. */
  loginChanged(): void {
    if (!this.task?.running) this.task = null;
  }

  add(): void {
    this.profile.addLinkedin();
  }

  private refuseWhileViewOpen(): void {
    if (this.viewer.state !== 'none') throw new ConflictException(COPY.viewOpen);
  }

  startTask(kind: Task['kind']): void {
    this.refuseWhileViewOpen();
    if (this.task?.running) throw new ConflictException(COPY.busy);
    if (!this.profile.linkedin().added) throw new ConflictException(COPY.notAdded);
    const task: Task = { kind, running: true };
    this.task = task;
    void this.runTask(task);
  }

  private async runTask(task: Task): Promise<void> {
    let release: ((opts?: { stamp?: boolean }) => void) | undefined;
    try {
      release = await this.lane.acquire(task.kind === 'check' ? 'check' : 'profile read', this.stop.signal);
      // Removed while this task waited for the lane: write nothing (I11).
      if (!this.profile.linkedin().added) {
        this.task = null;
        return;
      }
      task.error = task.kind === 'check' ? await this.check() : await this.readProfile();
      this.log.log({ event: 'task', kind: task.kind, outcome: task.error ? 'failed' : 'done' });
    } catch {
      // A shutdown abort stops quietly; anything else (a failed write) still shows as a failed task.
      if (!this.stop.signal.aborted) task.error = COPY.failed;
      this.log.log({ event: 'task', kind: task.kind, outcome: this.stop.signal.aborted ? 'stopped' : 'failed' });
    } finally {
      task.running = false;
      release?.();
    }
  }

  /** Inside the hold. Returns the error copy, if any. */
  private async check(): Promise<string | undefined> {
    const before = this.profile.linkedin().login.state;
    const r = await this.browser.check(this.stop.signal);
    if (r.kind === 'error') return { network: COPY.checkNetwork, chrome_locked: COPY.checkLocked, chrome_start: COPY.checkStart, unknown: COPY.checkUnknown }[r.reason];
    if (r.kind === 'ok') this.profile.setLinkedinLogin('ok', 'check', { liAt: true });
    else if (r.kind === 'wall') this.profile.setLinkedinLogin(before === 'ok' || before === 'expired' ? 'expired' : 'none', 'check');
    return undefined;
  }

  /** Inside the hold. Both pages or nothing (I7); the career record's pages are each on their own. */
  private async readProfile(): Promise<string | undefined> {
    const texts: string[] = [];
    try {
      for (const url of PROFILE_PAGES) texts.push((await this.reader.read(url, this.stop.signal)).text);
    } catch (e) {
      return e instanceof ReaderError && e.kind === 'linkedin_login' ? COPY.readWall : COPY.readFailed;
    }
    const extra = this.career?.on() ? await this.readCareerPages() : undefined;
    // Before the profile's write clears them: a page that failed this time keeps its text.
    const kept = extra && this.career!.pages();
    // Cut like the 50,000-character limit on upload and paste.
    this.profile.setLinkedinProfile(texts.join('\n\n').slice(0, LINKEDIN_MAX), 'linkedin');
    // After the profile text, whose write clears the pages before.
    if (extra) this.career!.linkedinRead({ ...kept, ...extra.pages });
    return extra?.wall ? COPY.readWall : undefined;
  }

  /** A page that fails is left out; a login wall ends it, and is reported once the profile is stored. */
  private async readCareerPages(): Promise<{ pages: Record<string, string>; wall: boolean }> {
    const pages: Record<string, string> = {};
    for (const [page, url] of Object.entries(CAREER_PAGES)) {
      try {
        pages[page] = (await this.reader.read(url, this.stop.signal)).text.slice(0, LINKEDIN_MAX);
      } catch (e) {
        this.stop.signal.throwIfAborted();
        const kind = e instanceof ReaderError ? e.kind : 'unknown';
        this.log.warn({ event: 'career-page-skipped', page, kind });
        if (kind === 'linkedin_login') return { pages, wall: true };
      }
    }
    return { pages, wall: false };
  }

  /**
   * Signs the app's browser out of LinkedIn when it has a session (best effort: the wipe is what removes the login),
   * then deletes the browser profile. All inside the hold, so no queued task launches Chrome on the profile mid-wipe.
   */
  private async signOutAndWipe(onlyWithSession: boolean): Promise<boolean> {
    let navigated = false;
    let abandoned = false;
    const signOut = async () => {
      try {
        // No profile directory: no session to sign out of, and no Chrome start just to learn that (Log out and Remove).
        if (this.browser.hasProfileDir() && (!onlyWithSession || (await this.browser.hasSession()))) {
          // Checked after every await: an abandoned sign-out (the wipe already ran) never starts or uses Chrome again.
          if (abandoned) return;
          const page = await this.browser.page();
          try {
            if (abandoned) return;
            navigated = true;
            await page.goto(LOGOUT);
          } finally {
            await page.close().catch(() => undefined);
          }
        }
      } catch (e) {
        this.log.warn(`LinkedIn sign-out failed; wiping the browser profile anyway (${errName(e)})`);
      }
    };
    // A frozen Chrome never answers: past the bound the sign-out (best effort) is skipped and the wipe, whose close is
    // bounded and kills that Chrome, still runs, so Log out and Remove never hold the lane on it.
    if (!(await within(signOut(), SIGN_OUT_BOUND_MS))) {
      abandoned = true;
      this.log.warn('LinkedIn sign-out did not finish in 15 s; wiping the browser profile anyway');
    }
    await this.browser.wipe();
    return navigated;
  }

  /** Log out and Remove: in one lane hold, signs out, wipes, then runs `after`; the release is stamped if it navigated. */
  private async wipeInHold(label: string, onlyWithSession: boolean, after: () => void): Promise<void> {
    this.refuseWhileViewOpen();
    const release = await this.lane.acquire(label, this.stop.signal);
    let navigated = false;
    try {
      navigated = await this.signOutAndWipe(onlyWithSession);
      after();
    } finally {
      release({ stamp: navigated });
    }
  }

  logout(): Promise<void> {
    return this.wipeInHold('logout', false, () => {
      // Removed while Log out waited (or never added): wipe, but never re-add it (I11).
      if (this.profile.linkedin().added) this.profile.setLinkedinLogin('none', 'logout', { liAt: false });
      this.loginChanged();
    });
  }

  remove(): Promise<void> {
    return this.wipeInHold('remove', true, () => {
      this.profile.removeLinkedin();
      // A finished task's error belongs to the removed integration (a task queued behind Remove wakes at release and drops itself).
      this.task = null;
    });
  }

}
