import { copy, endedBy, endedWord } from './copy';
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

// The panel tests find these through copy.yours.*, so a drift from the words ui-spec section 4 gives stays green there.
describe('your scores copy, word for word from the agreed UI', () => {
  it('pins each string', () => {
    expect(copy.yours.back).toBe("Back to the AI's scores");
    expect(copy.yours.saveError).toBe("Couldn't save your scores: it did not go through.");
    expect(copy.yours.badge).toBe('yours');
    expect(copy.yours.ratedOf5(2)).toBe('2 of 6 rated by you');
    // The bar is the control, so the hint names dragging it (ui-spec :19).
    expect(copy.yours.hint).toBe('Drag or click a bar to change your rating, a whole number 0-10.');
    expect(copy.yours.scoreIt).toBe('Score it with AI');
    // The capped number is the score the job shows, rated or not: the AI's own average is capped at 2 too.
    expect(copy.yours.dealbreakerCapped('on-call, crypto')).toBe('Dealbreaker hit: on-call, crypto. The score is capped at 2.');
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
    // The app's own LinkedIn browser is logged out: the way back is the Integrations tab.
    expect(copy.errorMessage('linkedin_login')).toBe('LinkedIn asked to sign in. Log in to LinkedIn under Settings, Accounts, then Retry.');
    expect(copy.errorMessage('chrome_locked')).toBe("The app's LinkedIn browser is busy. Try again in a moment.");
    expect(copy.waiting.linkedinBusy).toBe('Waiting for the LinkedIn browser');
    expect(copy.waiting.claudePaused).toBe('Waiting: Claude paused');
  });

  it('a card names which of location and salary is missing', () => {
    expect(copy.locationNotListed).toBe('Location not listed');
    expect(copy.salaryNotListed).toBe('Salary not listed');
  });

  it('LinkedIn read note and stale-score banner are exact', () => {
    expect(copy.linkedinReadNote).toBe('read in your browser, one at a time');
    expect(copy.staleScores(9)).toBe('You changed your profile since 9 scores were computed.');
    expect(copy.staleScores(1)).toBe('You changed your profile since 1 score was computed.');
  });
});

describe('rejected copy', () => {
  it('reason names the refresh only when there was one; more and the dates read plainly', () => {
    expect(copy.rejected.reason(3, 5, false)).toBe('Fit 3.0 is below your line of 5.');
    expect(copy.rejected.reason(2.5, 5, true)).toBe('Fit 2.5 is below your line of 5, after a research refresh.');
    expect(copy.rejected.reason(3, 5, false, true)).toBe('Fit 3.0 was below your line of 5 when it moved.');
    expect(copy.rejected.reason(2.5, 5, true, true)).toBe('Fit 2.5 was below your line of 5 when it moved, after a research refresh.');
    expect(copy.rejected.more(7)).toBe('Show 7 more');
    expect(copy.rejected.movedOn('Nov 20')).toBe('Filtered Nov 20');
    expect(copy.rejected.movedBack('today')).toBe('Moved back by you today');
  });

  // The specs find these through copy.rejected.*, so a drift from the words ui-spec section 6 gives stays green there.
  it('every other string, word for word from the agreed UI', () => {
    const r = copy.rejected;
    expect(r.undoBack('Acme')).toBe('Acme is back in Filtered.');
    expect(r.undoBackAll(3)).toBe('3 jobs are back in Filtered.');
    expect(r.okToast('Acme')).toBe('Acme kept out. It stays in Finished.');
    expect(r.okAllToast(3)).toBe('Kept 3 jobs out. They stay in Finished.');
    expect(r.backToast('Acme')).toBe('Acme moved back to To decide.');
  });
});

describe('learning copy', () => {
  it('learnedFrom counts read singular at 1, plural otherwise', () => {
    expect(copy.learning.learnedFrom(1, 1, 1, 1, 1)).toBe('Learned from 1 rating, 1 applied, 1 passed, 1 rejection you confirmed and 1 you moved back.');
    expect(copy.learning.learnedFrom(25, 12, 9, 6, 0)).toBe('Learned from 25 ratings, 12 applied, 9 passed, 6 rejections you confirmed.');
    expect(copy.learning.learnedFrom(0, 0, 0, 0, 0)).toBe('Learned from 0 ratings, 0 applied, 0 passed, 0 rejections you confirmed.');
  });
});

describe('extension copy', () => {
  it('pins the lead, the already-have line and the update line', () => {
    expect(copy.extension.lead).toBe('Send a job link to Job hunt from any web page.');
    expect(copy.extension.alreadyHave('https://x')).toBe("Already have Job hunt in chrome://extensions? Replace its folder's files with the download and press its reload icon. If it is set to another address, open its settings and change App address to https://x.");
    expect(copy.extension.updateLine('1', '2')).toBe('Version 1 installed, 2 is ready.');
    expect(copy.extension.updateSameVersion('1')).toBe('A newer build of version 1 is ready.');
    // Only the two update-specific steps: the page adds the Open line and the shared reload line around them.
    expect(copy.extension.updateSteps).toEqual(['Unzip the new download and replace the files inside your old job-hunt-extension folder.', 'Press the reload icon on the Job hunt card.']);
  });
});

describe("the CLI's unrecognized-model line", () => {
  const e = copy.errorMessage;
  const line = '[claude-code:unrecognized_model] {"model":"claude-sonnet-5-6","query_source":"sdk"}';
  const failed = (...lines: string[]) => `API Error: fake 429 | stderr (tail): ${lines.join('; ')}`;

  it('is dropped with its marker when it stands alone, for each kind that shows the message', () => {
    const message = failed(line);
    expect(e('ai_quota', { message })).toBe('Claude usage limit reached. Resume when it resets. API Error: fake 429');
    expect(e('ai_billing', { message })).toBe('Claude billing problem: API Error: fake 429. Fix it, then Resume.');
    expect(e('ai_config', { message })).toBe('Claude configuration problem: API Error: fake 429. Fix it, then Resume.');
    expect(e('unknown', { message })).toBe('API Error: fake 429');
  });

  it('leaves the other stderr lines, first, middle or last', () => {
    const kept = 'API Error: fake 429 | stderr (tail): one; two';
    expect(e('unknown', { message: failed(line, 'one', 'two') })).toBe(kept);
    expect(e('unknown', { message: failed('one', line, 'two') })).toBe(kept);
    expect(e('unknown', { message: failed('one', 'two', line) })).toBe(kept);
  });

  it('leaves a message without it unchanged', () => {
    const message = failed('one; two', '', 'three | stderr (tail): four ');
    expect(e('unknown', { message })).toBe(message);
    const emptyMarker = 'Claude Code process exited with code 1. stderr: ';
    expect(e('unknown', { message: emptyMarker })).toBe(emptyMarker);
  });

  it('acts like no message when nothing is left', () => {
    const message = ` | stderr (tail): ${line}`;
    expect(e('ai_quota', { message })).toBe('Claude usage limit reached. Resume when it resets.');
    expect(e('ai_billing', { message })).toBe('Claude billing problem: unknown. Fix it, then Resume.');
    expect(e('ai_config', { message })).toBe('Claude configuration problem: unknown. Fix it, then Resume.');
    expect(e('unknown', { message })).toBe('Something went wrong.');
  });

  it("is dropped from the SDK's own text when a signal killed the CLI", () => {
    const message = `Claude Code process terminated by signal SIGKILL. stderr: ${line}`;
    expect(e('unknown', { message })).toBe('Claude Code process terminated by signal SIGKILL');
    expect(e('ai_config', { message })).toBe('Claude configuration problem: Claude Code process terminated by signal SIGKILL. Fix it, then Resume.');
    expect(e('unknown', { message: `${message} | stderr (tail): ${line}` })).toBe('Claude Code process terminated by signal SIGKILL');
  });

  it("is dropped from both the SDK's part and the provider's tail, last or first", () => {
    const kept = 'Claude Code process exited with code 1. stderr: genuine one | stderr (tail): genuine one';
    const exited = 'Claude Code process exited with code 1. stderr: ';
    expect(e('unknown', { message: `${exited}genuine one\n${line} | stderr (tail): genuine one` })).toBe(kept);
    expect(e('unknown', { message: `${exited}${line}\ngenuine one | stderr (tail): genuine one` })).toBe(kept);
  });
});

describe('how a job ended', () => {
  it('one word for each ending; a job the app put aside has none and is Filtered', () => {
    expect([endedBy('Abandoned'), endedBy('Abandoned', 'noReply'), endedBy('Abandoned', 'withdrew'), endedBy('Accepted'), endedBy('Rejected', 'noReply'), undefined].map(endedWord))
      .toEqual(['Passed', 'No reply', 'Withdrew', 'Accepted', 'Rejected', 'Filtered']);
  });
});

describe('other posts copy', () => {
  it('known_post reason text', () => {
    expect(copy.search.reason('known_post', 'Acme - Engineer')).toBe('Another post of Acme - Engineer');
    expect(copy.search.reason('known_post', null)).toBe('Another post of a job you have');
  });
  it('the section and known-copy words are the agreed ones', () => {
    const o = copy.otherPosts;
    expect([o.title, o.loading, o.error, o.tryAgain, o.employer, o.notThis, o.undo]).toEqual(['Other posts of this job', 'Looking for other posts…', "Couldn't look for other posts.", 'Try again', "Employer's site", 'Not this job', 'Undo']);
    expect([o.openOn('Ashby', true), o.openOn('LinkedIn', false)]).toEqual(["Open post on Ashby (employer's site)", 'Open post on LinkedIn']);
    expect([o.none('Dec 20'), o.notThisName('Ashby'), o.removed('Ashby'), o.undoName('Ashby')]).toEqual(['Searched Dec 20: no other posts found', 'Not this job: Ashby', 'Ashby removed.', 'Undo removing Ashby']);
    const c = copy.copies;
    expect([c.known, c.knownFound('Dec 20'), c.knownLead, c.movedKnown, c.knownHistory, c.movedPostHistory]).toEqual(['Another post of a job you have', 'Research found this post on Dec 20.', 'Another post of', 'Moved to Finished as another post of a job you have', 'Another post', 'Moved to Finished as another post']);
  });
});

describe('judge every look-alike, then ask once (backlog 200): the card words', () => {
  const l = copy.looks;
  it('the bulk button by how many are left', () => {
    expect([l.allLabel(4, 4), l.allLabel(4, 3), l.allLabel(4, 1), l.allLabel(1, 1)]).toEqual(['Different from all 4', 'Different from other 3', 'Different from last one', 'Different job']);
  });
  it('headlines: one and several, the AI named unless a known post is among them', () => {
    expect([l.toAnswer(4, 2, false), l.toAnswer(1, 1, true), l.toAnswer(4, 0, false)]).toEqual(['4 jobs to answer. AI: 2 look the same.', '1 job to answer. 1 looks the same.', '4 jobs to answer.']);
    expect([l.toCompare(6), l.toCompare(6, 3), l.toCompare(6, 0)]).toEqual(['6 jobs to compare.', '6 jobs to compare. 3 left to answer.', '6 jobs to compare. 0 left to answer.']);
  });
  it('the toast after all are Different', () => {
    expect([l.allToast(4, 3, false), l.allToast(4, 0, true), l.allToast(1, 3, false), l.allToast(1, 0, true)]).toEqual([
      'Different from all 4, and 3 others. Now scoring.', 'Different from all 4. Back in To decide.', 'Different job, and 3 others. Now scoring.', 'Different job. Back in To decide.']);
  });
  it('the other two-way words', () => {
    expect([l.youSaid(true), l.youSaid(false), l.heading(true), l.heading(false)]).toEqual(['You said Same', 'You said Different', 'Compare the two posts', 'Compare the posts']);
    expect(l.recordsToo('a "b" $&\nc')).toBe('“a "b" $&\nc” records them too.');
  });
  it('one job or one other is singular', () => {
    expect(l.notAlike(1)).toBe('1 other job checked: not alike.');
    expect(l.allToast(4, 1, false)).toBe('Different from all 4, and 1 other. Now scoring.');
    expect(l.allToast(1, 1, false)).toBe('Different job, and 1 other. Now scoring.');
    expect(l.checking(1, 0)).toBe('Checking 1 job… 0 done');
    expect(l.failedAll(1)).toBe("Couldn't check the 1 job.");
  });
  it('no string holds an em-dash, and Re-apply is the button', () => {
    for (const v of Object.values(l)) expect(typeof v === 'function' ? (v as (...a: unknown[]) => string)(2, 1, true) : v).not.toMatch(/—|undefined|NaN/);
    expect(copy.copies.applyAnyway).toBe('Re-apply');
  });
});
