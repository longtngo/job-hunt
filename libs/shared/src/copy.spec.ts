import { copy } from './copy';
import { ErrorKind } from './schemas';

describe('quick check copy', () => {
  it('names a skipped research with its reason, once-punctuated; a blank reason still reads', () => {
    expect(copy.researchSkipped('Sales role, not engineering.')).toBe('Quick check: Sales role, not engineering. Research skipped.');
    expect(copy.researchSkipped('Needs 10 years of Go')).toBe('Quick check: Needs 10 years of Go. Research skipped.');
    expect(copy.researchSkipped('  ')).toBe('Quick check: clear misfit. Research skipped.');
  });
  it('a failed quick check and a queued one have their own words', () => {
    expect(copy.runFailed('screen', 'Interrupted by restart.')).toBe('Quick check failed: Interrupted by restart.');
    expect(copy.runFailed('research', 'x')).toBe('Research failed: x');
    expect(copy.runFailed('score', 'x')).toBe('Scoring failed: x');
    expect(copy.runFailed('read', 'x')).toBe('x');
    expect(copy.waiting.queued.screen).toBe('Waiting for the quick check');
  });
});

describe('copy.errorMessage', () => {
  it.each(ErrorKind.options)('%s has a clean message, with and without ctx', (kind) => {
    for (const ctx of [undefined, { host: 'h.com', chars: 5, status: 404, prerequisite: 'read', message: 'm' }]) {
      const m = copy.errorMessage(kind, ctx);
      expect(m.length).toBeGreaterThan(0);
      expect(m).not.toMatch(/undefined|NaN|—/);
    }
  });

  it('uses exact design sentences', () => {
    const e = copy.errorMessage;
    expect(e('needs_login', { host: 'x.io' })).toBe('The page needs a login (x.io).');
    expect(e('too_little_text', { chars: 12 })).toBe('Page showed only 12 characters.');
    expect(e('removed', { status: 410 })).toBe('This posting looks removed (HTTP 410).');
    expect(e('removed', {})).toBe('This link shows no job posting; it may be closed.');
    expect(e('site_blocked')).toBe('This site blocks automated reading.');
    expect(e('blocked', { prerequisite: 'research' })).toBe('Research failed earlier; re-run it first.');
    expect(e('ai_billing', { message: 'card' })).toBe('Claude billing problem: card. Fix it, then Resume.');
    expect(e('ai_quota', { message: 'resets 5pm' })).toBe('Claude usage limit reached. Resume when it resets. resets 5pm');
    expect(e('unknown', { message: 'boom' })).toBe('boom');
    expect(e('unknown')).toBe('Something went wrong.');
    expect(copy.waiting.linkedinPacing(3)).toBe('Waiting for LinkedIn pacing (about 3 min)');
  });

  it('banners are exact', () => {
    const b = copy.banner;
    expect(b.ai_auth()).toBe('Claude is logged out. Run `claude` in a terminal and log in, then Resume.');
    expect(b.ai_quota()).toBe('Claude usage limit reached. Resume when it resets.');
    expect(b.ai_quota('x')).toBe('Claude usage limit reached. Resume when it resets. x');
    expect(b.ai_billing('card')).toBe('Claude billing problem: card. Fix it, then Resume.');
    expect(b.ai_config('bad')).toBe('Claude configuration problem: bad. Fix it, then Resume.');
    expect(b.ai_cli_missing()).toBe('Claude CLI not found. Install Claude Code, then Resume.');
    expect(b.linkedinPaused).toBe('LinkedIn needs you to log in: open Profile and run the LinkedIn import again.');
    expect(copy.errorMessage('linkedin_login')).toBe(b.linkedinPaused);
    // The button reads "Import" until a first import succeeds, then "Re-import": neither login message may name one of them.
    expect(b.linkedinPaused).not.toMatch(/Re-import/);
    expect(copy.linkedinLoginInWindow).not.toMatch(/Re-import/);
    expect(copy.waiting.linkedinLogin).toBe('Waiting for LinkedIn login');
    expect(copy.waiting.linkedinBusy).toBe('Waiting for LinkedIn (another page is loading)');
    expect(copy.waiting.claudePaused).toBe('Waiting: Claude paused');
  });

  it('LinkedIn read note and stale-score banner are exact', () => {
    expect(copy.linkedinReadNote).toBe('read in your browser, one at a time');
    expect(copy.staleScores(9)).toBe('You changed your profile since 9 scores were computed.');
    expect(copy.staleScores(1)).toBe('You changed your profile since 1 score was computed.');
  });
});
