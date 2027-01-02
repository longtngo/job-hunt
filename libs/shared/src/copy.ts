import type { SearchReason } from './search';
import { JOBS_BATCH_MAX, LEARN_MIN, LOOK_CAP, MANUAL_MAX, type BreakdownKey, type Ended, type Ending, type ErrorKind, type Outcome, type PipelineKind } from './schemas';
import type { ClosedReason } from './post-check';

/** `notRun`: the blocking prerequisite never ran (or archive cut it), rather than failed. */
export interface ErrorCtx { host?: string; chars?: number; status?: number; prerequisite?: string; notRun?: boolean; message?: string; minutes?: number }

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** `3 jobs`, `1 job`. */
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const banner = {
  ai_auth: () => 'Claude is logged out. Run `claude` in a terminal and log in, then Resume.',
  ai_quota: (message?: string) => ['Claude usage limit reached. Resume when it resets.', message].filter(Boolean).join(' '),
  ai_billing: (message?: string) => `Claude billing problem: ${message ?? 'unknown'}. Fix it, then Resume.`,
  ai_config: (message?: string) => `Claude configuration problem: ${message ?? 'unknown'}. Fix it, then Resume.`,
  ai_cli_missing: () => 'Claude CLI not found. Install Claude Code, then Resume.',
};

const waiting = {
  linkedinPacing: (min: number) => `Waiting for LinkedIn pacing (about ${min} min)`,
  linkedinBusy: 'Waiting for the LinkedIn browser',
  claudePaused: 'Waiting: Claude paused',
  /** A queued run nothing user-visible holds: it waits its turn behind the runs ahead of it. */
  queued: { read: 'Waiting to read the post', match: 'Waiting to check for copies', screen: 'Waiting for the quick check', research: 'Waiting to research the company', score: 'Waiting to score the fit' },
};

const SYSTEM_LABEL: Record<string, string> = { initialized: 'Being read', ingested: 'Inbox', done: 'Finished' };
/** A status in the user's words, everywhere one is shown: the system statuses are "Being read" and "Inbox". */
export const statusLabel = (status: string) => SYSTEM_LABEL[status] ?? status.charAt(0).toUpperCase() + status.slice(1);

// The bundled Claude CLI writes this stderr line on every call to a model id it does not know; remove once the bundled SDK knows claude-sonnet-5-6.
// The Agent SDK's own exit text holds it too (newline-split), ahead of the provider's tail ('; '-split).
const MODEL_LINE = /(?:; |\n)\[claude-code:unrecognized_model\] \{[^{}]*\}|\[claude-code:unrecognized_model\] \{[^{}]*\}(?:; |\n)?/g;
const EMPTY_MARKER = /(?:\. stderr: | \| stderr \(tail\): )(?=$| \| stderr \(tail\): )/g;
function withoutModelLine(message: string): string {
  const rest = message.replace(MODEL_LINE, '');
  return rest === message ? message : rest.replace(EMPTY_MARKER, '');
}

const ENDED: Record<Ended, string> = { passed: 'Passed', noReply: 'No reply', withdrew: 'Withdrew', accepted: 'Accepted', rejected: 'Rejected' };
/** How a job the user finished ended: the outcome, then what they said about an Abandoned one, else a pass. */
export const endedBy = (outcome: Outcome | null, ending?: Ending | null): Ended => (outcome === 'Accepted' ? 'accepted' : outcome === 'Rejected' ? 'rejected' : (ending ?? 'passed'));
/** The one word for how a Done job ended; a job with none is one the app put aside. */
export const endedWord = (ended?: Ended) => (ended ? ENDED[ended] : 'Filtered');

export function errorMessage(kind: ErrorKind, ctx: ErrorCtx = {}): string {
  switch (kind) {
    case 'needs_login': return ctx.host ? `The page needs a login (${ctx.host}).` : 'The page needs a login.';
    case 'too_little_text': return `Page showed only ${ctx.chars ?? 0} characters.`;
    case 'removed': return ctx.message ?? (ctx.status ? `This posting looks removed (HTTP ${ctx.status}).` : 'This link shows no job posting; it may be closed.');
    case 'linkedin_login': return 'LinkedIn asked to sign in. Log in to LinkedIn under Settings, Accounts, then Retry.';
    case 'chrome_locked': return "The app's LinkedIn browser is busy. Try again in a moment.";
    case 'site_blocked': return 'This site blocks automated reading.';
    case 'blocked': return `${cap(ctx.prerequisite ?? 'previous step')} ${ctx.notRun ? 'has not run yet; run it first.' : 'failed earlier; re-run it first.'}`;
    case 'interrupted': return 'Interrupted by restart.';
    case 'ai_timeout': return `Timed out after ${ctx.minutes ?? 5} minutes.`;
    case 'ai_auth': case 'ai_cli_missing': return banner[kind]();
    case 'ai_quota': case 'ai_billing': case 'ai_config': return banner[kind](withoutModelLine(ctx.message ?? '') || undefined);
    case 'unknown': return withoutModelLine(ctx.message ?? '') || 'Something went wrong.';
  }
}

const FAILED: Record<Exclude<PipelineKind, 'read'>, string> = { match: 'Copy check failed', screen: 'Quick check failed', research: 'Research failed', score: 'Scoring failed' };
/** A failed quick check, research or scoring run; a failed read keeps the reader's own message. */
const runFailed = (run: PipelineKind, message: string): string => (run === 'read' ? message : `${FAILED[run]}: ${message}`);
/** The note on a job whose quick check skipped research; the reason's own closing full stop is dropped so it reads once. */
const researchSkipped = (reason: string): string => `Quick check: ${reason.trim().replace(/\.+$/, '') || 'clear misfit'}. Research skipped.`;

/** An adjustment with its sign: −1, +0.5. */
const signed = (n: number) => `${n < 0 ? '−' : '+'}${Number.isInteger(n) ? Math.abs(n) : Math.abs(n).toFixed(1)}`;
const move = (criterion: BreakdownKey, net: number) => `${criterion} ${signed(net)}`;

export const copy = {
  /** The API's refusal of a note written over words it did not start from, and the box's own line. */
  notesClash: 'This note was changed somewhere else. Yours is not saved.',
  copies: {
    checking: 'Checking for copies',
    lead: 'Looks like the same role as',
    aiLead: 'Looks like the same opening as',
    aiTail: 'The title is different; the AI check matched the rest.',
    off: 'You applied, or may have applied, to a copy of this job.',
    scoresIt: 'Different scores it and lets you apply.',
    overridden: 'You chose to apply again.',
    same: 'Same',
    different: 'Different',
    /** `what` is the job the link went to: "{title}, {company} ({standing})". */
    sameToast: (what: string) => `Link added to ${what}.`,
    /** Under Compare, on a copy with one look-alike, before it is answered. */
    sameOrDifferent: 'Same job adds this link to that job. Different job has it scored.',
    rejectedYouOn: (company: string, date: string) => `${company} rejected you on ${date}`,
    failedBold: "Couldn't check for reworded copies.",
    failedRest: 'The exact-title check ran and found none, so this job went on to scoring. Look it over before you apply.',
    checkAgain: 'Check again',
    listChanged: "Couldn't save the answer. The list changed.",
    /** A link research found as another post of a job already here (backlog 85). */
    known: 'Another post of a job you have',
    knownFound: (date: string) => `Research found this post on ${date}.`,
    knownLead: 'Another post of',
    movedKnown: 'Added as another post of a job you have',
    knownHistory: 'Another post',
    movedPostHistory: 'Added as another post',
    /** Confident duplicates (design 2026-12-16): the notes and Settings. */
    movedByAi: (c?: number) => `Added to a job you have by the AI${c === undefined ? '' : `, ${c}% sure`}`,
    movedHistory: 'Added by the AI to a job you have',
    sameAs: (exact: boolean) => (exact ? 'Same title and same job as' : 'Same job as'),
    notSure: 'Not sure this is the same job as',
    looksSame: 'Looks like the same job as',
    thinksDifferent: 'The AI thinks this is a different job than',
    belowYours: (min: number) => `Below your ${min}%, so it waits for you.`,
    compare: 'Compare posts',
    failedThisCopy: "Couldn't check this copy.",
    failedThisCopyRest: 'The AI review did not finish, so it waits here. Look it over before you apply.',
    settingsNote: 'Less sure, or a review that fails, waits in To decide.',
    settingsOff: 'Off. Every possible copy waits in To decide.',
    notEnough: (k: number, of: number) => `Not enough answers yet: ${k} of ${of} answered`,
    record: (n: number, right: number) => `${n} checked, ${right} right`,
    answerLine: (c: number, date: string) => `AI said the same job, ${c}% sure · ${date}`,
    showingAll: (n: number) => `Showing all ${n}`,
    answersKept: 'Your Same and Different answers are kept and shown to the AI as examples.',
  },
  /** The card, bar, rows and Compare of a post with several look-alikes (backlog 200): judged first, then asked once. `d` is a shortDate. */
  looks: {
    toAnswer: (k: number, m: number, known: boolean) => `${plural(k, 'job')} to answer.${m ? ` ${known ? '' : 'AI: '}${m} ${m === 1 ? 'looks' : 'look'} the same.` : ''}`,
    toCompare: (n: number, left?: number) => `${n} jobs to compare.${left !== undefined ? ` ${left} left to answer.` : ''}`,
    sameMoves: 'Same adds this link to that job.',
    sameKeeps: 'Same keeps this link on that job.',
    notAlike: (m: number) => `${plural(m, 'other job')} checked: not alike.`,
    recordsToo: (label: string) => `“${label}” records them too.`,
    capped: `Checked the ${LOOK_CAP} closest jobs.`,
    checking: (n: number, done: number) => `Checking ${plural(n, 'job')}… ${done} done`,
    failedSome: (f: number, n: number) => `Couldn't check ${f} of ${n} jobs.`,
    failedAll: (n: number) => `Couldn't check the ${plural(n, 'job')}.`,
    // the card with no flag lists no job, so its line says which jobs it means
    uncheckedAll: (n: number) => `Couldn't check ${plural(n, 'similar job')} at this company.`,
    uncheckedSome: (f: number, n: number) => `Couldn't check ${f} of ${plural(n, 'similar job')} at this company.`,
    waitsHere: 'This post waits here.',
    lookOver: 'Look it over before you re-apply.',
    aiSame: (p?: number) => `AI: same${p === undefined ? '' : `, ${p}%`}`,
    aiDifferent: (p?: number) => `AI: different${p === undefined ? '' : `, ${p}%`}`,
    aiUnsure: 'AI: not sure',
    checkingRow: 'Checking…',
    notChecked: 'Not checked',
    knownRow: (d: string) => `Another post of this job · found ${d}`,
    knownAnswered: (d: string) => `Research matched it · ${d}`,
    skills: (s: number, t: number) => `Skills: ${s} of ${t} match`,
    answerOnce: 'Answer once checked',
    compareYourself: 'Compare it yourself',
    youSaid: (same: boolean) => `You said ${same ? 'Same' : 'Different'}`,
    undo: 'Undo',
    undoOn: (name: string) => `Undo answer on ${name}`,
    sameAs: (name: string) => `Same job as ${name}`,
    differentFrom: (name: string) => `Different job from ${name}`,
    compare: 'Compare',
    removeFromTable: 'Remove from table',
    showInTable: 'Show in table',
    allLabel: (n: number, k: number) => (n === 1 ? 'Different job' : k === n ? `Different from all ${n}` : k === 1 ? 'Different from last one' : `Different from other ${k}`),
    notCheckedN: (u: number) => `${u} not checked.`,
    maybe: 'Maybe a job you already have',
    sameTitle: 'Same title as a job you have',
    left: (k: number) => `${k} left to answer`,
    lookAlike: (n: number) => `${n} jobs look alike`,
    checkingCopies: 'Checking for copies',
    notFinished: 'Copy check did not finish',
    tipSure: (p: number) => `${p}% sure it is a job you have`,
    tipDifferent: (p: number) => `AI: different, ${p}% sure`,
    tipStill: 'Still to answer',
    finishedAs: 'Another post of',
    allStatus: (n: number, moved: boolean) => `Different from all ${n} jobs. ${moved ? 'Back in To decide.' : 'Now being scored.'}`,
    answeredOf: (k: number, n: number) => `${k} of ${n} answered.`,
    stillToAnswer: 'Still to answer:',
    looksLike: 'Looks like the same job as:',
    andMore: (n: number) => `And ${n} more.`,
    filteredSure: (p: number) => `The AI is ${p}% sure, so it was added to that job.`,
    allToast: (n: number, others: number, moved: boolean) =>
      `${n > 1 ? `Different from all ${n}${others ? `, and ${plural(others, 'other')}` : ''}.` : others ? `Different job, and ${plural(others, 'other')}.` : 'Different job.'} ${moved ? 'Back in To decide.' : 'Now scoring.'}`,
    // Compare
    heading: (one: boolean) => (one ? 'Compare the two posts' : 'Compare the posts'),
    inTable: (k: number, max: number) => `${k} of ${max} in table.`,
    replaced: (s: string) => ` Replaced ${s}.`,
    finishedCopy: 'Another post',
    addJob: 'Add a job to the table',
    chipRemove: (label: string) => `${label}: remove from table`,
    chipOnly: (label: string) => `${label}: in table`,
    swapInto: 'Swap into table…',
    addTo: 'Add to table…',
    replaces: (s: string) => `, replaces ${s}`,
    swap: 'Swap',
    add: 'Add',
    removeCol: (label: string) => `Remove from table: ${label}`,
    skillsOwn: (n: number) => plural(n, 'skill'),
    skillsOf: (s: number, t: number) => `${s} of ${t} match`,
    matches: ', matches',
    why: 'Why',
    yourAnswer: 'Your answer',
    answerFor: (name: string) => `Answer for ${name}`,
    researchFound: (d: string) => `Research found this post ${d}`,
    different: 'Different',
    notAnswered: 'Not answered',
    /** A look-alike no answer can name: its post closed since, or it is itself flagged a copy of this post. */
    closedRow: 'Closed',
    notAsked: 'Not asked',
  },
  runFailed,
  /** What failed, by run; a failed read keeps the reader's own message. */
  failed: FAILED,
  researchSkipped,
  /** The first Timeline entry of a job: read from a link, or typed by hand. Also the activity log's creation event. */
  linkAdded: 'Link added',
  addedByHand: 'Added by hand',
  /** The reason on the follow-up a move to Applied sets. */
  followUpDefault: 'No reply yet?',
  /** JobSummary.company when the research done since the read found no client (the card adds "· posted by <posters>"). */
  clientNotNamed: 'Client not named',
  /** A company that is one of the post's posters (companySource 'poster'), wherever the job is named: the posters it came through. */
  postedBy: (chain: string[]) => `posted by ${chain.join(' → ')}`,
  /** The research step's running label: the employer it settled on, else the poster it searches behind, else neither known. */
  researching: {
    client: (name: string) => `Researching ${name}`,
    finding: (poster: string) => `Looking for the client ${poster} is hiring for`,
    company: 'Researching the company',
  },
  /** A detail save that fails once its card is gone (the panel closed, its section collapsed): the toast that says so. */
  lost: {
    roundAdd: (job: string) => `Couldn't add the round to ${job}. Nothing was changed.`,
    roundSave: (n: number, job: string) => `Couldn't save round ${n} on ${job}. Nothing was changed.`,
    roundDelete: (n: number, job: string) => `Couldn't delete round ${n} on ${job}. It is still there.`,
    source: (job: string) => `Couldn't read the post you gave for ${job}. Nothing was changed.`,
  },
  /** The still-open check. */
  closedPost: {
    /** The note on the move that closed a job. */
    note: (r: ClosedReason) => `Post closed: ${r.code === 'gone' ? `page not found${r.status ? ` (${r.status})` : ''}` : r.said}.`,
    running: 'A check is already running.',
    turnOnFirst: 'Turn the check on first.',
    /** Check now started on no job: all were read too lately, or their site rests. */
    nothingAgain: 'Nothing to check again yet.',
    /** A closed job's row: why, short; `alone` when closed posts are all Filtered holds. */
    row: (r: ClosedReason) => (r.code === 'gone' ? `Page not found${r.status ? ` (${r.status})` : ''}` : { not_accepting: 'Not accepting applications', removed: 'Job was removed', unavailable: 'No longer available' }[r.code]),
    alone: (r: ClosedReason) => `Closed: ${copy.closedPost.row(r).replace(/^./, (c) => c.toLowerCase())}`,
    /** The whole reason, as its site puts it. */
    said: (site: string, r: ClosedReason) => (r.code === 'gone' ? `${site}: page not found${r.status ? ` (${r.status})` : ''}.` : `${site}: "${r.said}".`),
    /** The line above To decide. */
    line: (n: number) => `${n === 1 ? '1 post' : `${n} posts`} closed.`,
    see: (n: number) => (n === 1 ? 'See it' : 'See them'),
    dismiss: 'Dismiss notice',
    unchecked: (n: number) => `${n === 1 ? '1 job' : `${n} jobs`} not checked.`,
    signIn: 'Sign in to LinkedIn',
    /** Filtered's groups, and its one line when closed posts are all it holds. */
    group: 'Post closed',
    /** The job page: the note on a closed job, the facts line of a waiting one, the note on one moved back, the timeline's other jobs. */
    closed: 'Post closed.',
    checked: (on: string) => `Checked ${on}.`,
    open: (on: string) => `Post open, checked ${on}`,
    signedOut: 'Not checked: LinkedIn is signed out',
    blocked: (site: string) => `Not checked: ${site} blocked it`,
    saidClosed: (site: string, on: string) => `${site} said it closed on ${on}.`,
    movedBack: 'You moved it back. Not checked again.',
    /** The note on the move that brought a copy back. */
    back: 'Back because the post it copied has closed.',
    /** Its row until it is first opened, its facts line, and the link to the closed job. */
    backRow: 'Original post closed',
    backOn: (on: string) => `Back ${on}`,
    seeClosed: 'See the closed post',
    history: (on: string) => `Its post closed on ${on}`,
    /** Spoken once when the open job's post closes. */
    announce: 'Check done. This post closed.',
    copies: 'Copies',
    below: (line: number) => `Below your line of ${line}`,
    belowShort: (line: number) => `Below ${line}`,
    count: (n: number) => (n === 1 ? '1 closed post' : `${n} closed posts`),
    /** The empty Filtered list: only the filters that are on. */
    empty: (on: string[]) => (on.length ? `${[on.slice(0, -1).join(', '), on.at(-1)].filter(Boolean).join(' and ').replace(/^./, (c) => c.toUpperCase())} appear here.` : 'Nothing is filtered out automatically.'),
  },
  /** Links folded into jobs you have (backlog 289): Filtered's first group. */
  /** Several follow-ups closed at once (backlog 279). `who`: one job's name; `more`: how many others go with it. */
  closeMany: {
    button: (n: number) => (n ? `Close ${n}` : 'Close'),
    closed: (who: string, n: number, why: string) => `Closed ${n === 1 ? who : `${n} jobs`}: ${why}.`,
    none: 'No job was closed.',
    stays: (who: string, more: number) => (more ? `${who} and ${more} more changed in another window and stay.` : `${who} changed in another window and stays.`),
    already: (who: string, more: number) => `${who}${more ? ` and ${more} more were` : ' was'} already closed.`,
    failed: (who: string, n: number) => `Couldn't close ${n === 1 ? who : `${n} jobs`}.`,
    back: (who: string, n: number) => `${n === 1 ? `${who} is` : `${n} jobs are`} back in Follow up.`,
    notBack: (who: string, more: number) => `${who}${more ? ` and ${more} more have` : ' has'} changed since.`,
    undoFailed: (who: string, n: number) => `Couldn't bring back ${n === 1 ? who : `${n} jobs`}.`,
    left: (who: string, n: number, still: number) => `${n === 1 ? who : `${n} jobs`} left Follow up.${still ? ` ${still} still selected.` : ''}`,
  },
  folded: {
    group: (n: number) => (n === 1 ? 'Links added to a job you have' : 'Links added to jobs you have'),
    line: (site: string, sure: number | undefined, standing: string) => `${site} link${sure === undefined ? '' : `, ${sure}% sure`}. Job ${standing}`,
    different: 'Different job',
    /** A link you add yourself: what the Add jobs box says of one already a post of a job, and what the app says when reading finds it out. */
    already: (what: string) => `Already a post of ${what}`,
    linksAdded: (n: number) => `${n} links added to jobs you have.`,
    seeThem: 'See them',
    /** What a link no longer waiting in Filtered is, after "Now: ". */
    anotherPost: 'another post of a job you have',
    /** The Compare page of one folded link, and its row among the job's other posts. */
    noteLead: 'This link is another post of',
    noteSure: (sure: number) => `The app was ${sure}% sure, so it was added to that job.`,
    noteSaid: 'You said it is the same job.',
    thisLink: 'This link',
    yourJob: 'Your job',
    backToJob: 'Back to the job',
    sameJob: 'Same job',
    stays: (what: string) => `Cleared. The link stays on ${what}.`,
    /** Undo of Different job, said of a link that was not waiting in Filtered. */
    linkBack: 'The link is back on its job.',
    added: (day: string, sure: number | undefined) => `Added ${day}${sure === undefined ? '' : `, ${sure}% sure`}`,
    compare: 'Compare',
    compareName: (site: string) => `Compare: ${site}`,
    differentName: (what: string) => `Different job: ${what}`,
    own: (what: string) => `${what} is its own job now. It goes to To decide once scored.`,
    clear: (n: number) => (n === 1 ? 'Clear it: it stays on its job' : `Clear all ${n}: they stay on their jobs`),
    cleared: (n: number) => (n === 1 ? 'Cleared. The link stays on its job.' : `Cleared. The ${n} links stay on their jobs.`),
    clearedBack: (n: number) => (n === 1 ? 'The link is back in Filtered.' : `${n} links are back in Filtered.`),
    clearFailed: (n: number) => `Couldn't undo clearing the ${n === 1 ? 'link' : 'links'}.`,
    /** Where the job stands, after "Job ". */
    standing: {
      passed: (on: string) => `you passed ${on}`,
      noReply: (on: string) => `got no reply ${on}`,
      withdrew: (on: string) => `you withdrew ${on}`,
      accepted: (on: string) => `accepted ${on}`,
      rejected: (on: string) => `rejected ${on}`,
      applied: (on: string) => `you applied ${on}`,
      filtered: (on: string) => `filtered ${on}`,
      closed: (on: string) => `post closed ${on}`,
      archived: (on: string) => `archived ${on}`,
      in: (place: string) => `in ${place}`,
    },
  },
  /** The Inbox's Filtered list and the answers on its jobs. */
  rejected: {
    undoRefused: "Can't undo: this job has moved on",
    dupOff: 'Adding copies to jobs you have is off.',
    // `moved`: the line has changed since, so the line it fell below is past.
    reason: (score: number, below: number, refresh: boolean, moved = false) =>
      `Fit ${score.toFixed(1)} ${moved ? 'was' : 'is'} below your line of ${below}${moved ? ' when it moved' : ''}${refresh ? ', after a research refresh' : ''}.`,
    movedOn: (at: string) => `Filtered ${at}`,
    movedBack: (at: string) => `Moved back by you ${at}`,
    ruleLead: 'Learned rule:',
    ruleWhy: (why: string) => ` (${why})`,
    ruleDeleted: ' (rule since deleted)',
    capped: '. Score capped at 2.',
    ruleBacked: (n: number, k: number, min: number) => `Backed by ${n} ${n === 1 ? 'comment' : 'comments'}. Moved back ${k} of ${min}.`,
    userDealbreaker: (t: string) => `Your dealbreaker: ${t}. Score capped at 2.`,
    okToast: (company: string) => `${company} kept out. It stays in Finished.`,
    okAllToast: (n: number) => (n === 1 ? `Kept 1 job out. It stays in Finished.` : `Kept ${n} jobs out. They stay in Finished.`),
    backToast: (company: string) => `${company} moved back to To decide.`,
    more: (k: number) => `Show ${k} more`,
    undoBack: (what: string) => `${what} is back in Filtered.`,
    undoBackAll: (n: number) => (n === 1 ? '1 job is back in Filtered.' : `${n} jobs are back in Filtered.`),
  },
  /** The user's own fit scores; `Label` is a SCORE_LABEL. */
  yours: {
    captionAi: "The AI's overall. Set any criterion and the overall is recomputed.",
    captionNone: 'No score yet.',
    hint: 'Drag or click a bar to change your rating, a whole number 0-10.',
    back: "Back to the AI's scores",
    saveError: "Couldn't save your scores: it did not go through.",
    // The note's own in-flight line: `saving` above says "score", and a note is not one (ui-spec: the state has no note copy).
    noteSaving: (label: string) => `Saving your note for ${label}…`,
    // The note's own failure line: a note has no number and no score, so `saveError` above does not fit it.
    noteError: (label: string) => `Couldn't save your note for ${label}: it did not go through.`,
    // Toasts for a save that failed once its panel was gone: nothing will retry it, so they name the job and say nothing changed.
    lostSaveError: (job: string) => `Couldn't save your scores on ${job}: it did not go through. Nothing was changed.`,
    lostNoteError: (label: string, job: string) => `Couldn't save your note for ${label} on ${job}: it did not go through. Nothing was changed.`,
    badge: 'yours',
    ratedOf5: (n: number) => `${n} of 6 rated by you`,
    ai: (n: string) => `AI ${n}`,
    handNoAi: 'No AI score yet: this job was added by hand. Your scores below are the only ones.',
    scoreIt: 'Score it with AI',
    // The capped number is the score the job shows, rated or not: the AI's own average is capped at 2 too.
    dealbreakerCapped: (list: string) => `Dealbreaker hit: ${list}. The score is capped at 2.`,
    learnedCapped: (list: string) => `Learned rule hit: ${list}. The score is capped at 2.`,
  },
  /** Settings > Extension tab: installs and connects the Chrome extension. */
  extension: {
    tab: 'Extension',
    heading: 'Extension',
    lead: 'Send a job link to Job hunt from any web page.',
    checking: 'Looking for the extension...',
    stepDownload: 'Download',
    stepLoad: 'Load it in Chrome',
    stepConnect: 'Connect',
    stepReady: 'Ready',
    doneDownload: 'Downloaded and unzipped.',
    doneLoad: 'Installed in Chrome.',
    doneConnect: 'Connected to this app.',
    download: 'Download job-hunt-extension.zip',
    downloadIntro: 'Download the extension, then unzip it. You get a folder named job-hunt-extension. Keep that folder: Chrome loads the extension from it every time it starts.',
    openExtensions: 'Open',
    extensionsUrl: 'chrome://extensions',
    noLink: 'Chrome does not allow a link to this page. Copy it and paste it into a new tab.',
    devMode: 'Turn on Developer mode (top right).',
    loadUnpacked: "Click Load unpacked and pick the job-hunt-extension folder. The extension's settings open by themselves: press Test there.",
    reloadStep: 'Reload this page, or press Check again.',
    devNotice: 'Chrome may show a "Disable developer mode extensions" notice when it starts. That is expected. Keep the extension.',
    alreadyHave: (origin: string) => `Already have Job hunt in chrome://extensions? Replace its folder's files with the download and press its reload icon. If it is set to another address, open its settings and change App address to ${origin}.`,
    connectIntro: "Open the extension's settings, make sure App address reads this, then press Test.",
    connectButton: 'Connect',
    checkAgain: 'Check again',
    copyButton: 'Copy',
    copied: 'Copied',
    ready: (version: string) => `Version ${version} installed.`,
    ways: ['Drag a link onto the Job hunt button in the corner.', 'Click the plus next to a job link.', 'Right-click a link and choose Send link to Job hunt.'],
    updateBadge: 'Update available',
    updateLine: (installed: string, available: string) => `Version ${installed} installed, ${available} is ready.`,
    updateSameVersion: (version: string) => `A newer build of version ${version} is ready.`,
    updateSteps: ['Unzip the new download and replace the files inside your old job-hunt-extension folder.', 'Press the reload icon on the Job hunt card.'],
    downloadNew: 'Download new zip',
    noZip: 'The download exists only in the built app. Build it, then open the app from the build (for example with vite preview):',
    noZipCommand: 'pnpm nx build web',
    unsupported: 'The extension needs Chrome on a computer. Open this address there:',
    /** The desktop app's screen: the code the extension pairs with. */
    pairing: {
      lead: 'Send a job link from Chrome.',
      title: 'Pairing code',
      notUsed: 'Not used yet. Paste it in the extension.',
      notUsedShort: 'Not used yet.',
      lastUsed: (when: string) => `Last used ${when}.`,
      copyLabel: 'Copy pairing code',
      copyTip: 'Copy',
      whereOptions: 'In Chrome: puzzle icon, ⋮ beside Job hunt, Options.',
      newCode: 'New code',
      newArmed: 'The old code stops at once. Confirm?',
      newDone: ['New code made. The old one stopped.', 'Paste the new one in the extension.'],
      newFailed: "Couldn't make a new code. The old one still works. Try again.",
      loading: 'Loading your code...',
      loadError: ["Couldn't load your code.", 'Job hunt did not answer. Try again, or restart the app.'],
      tryAgain: 'Try again',
      setup: 'Set up the extension',
      stepPaste: 'Paste the code',
      unzip: 'Unzip it. You get this folder:',
      folder: 'job-hunt-extension',
      keep: "Don't delete it: Chrome loads the extension from it each time it starts.",
      openAddress: 'Open this address in Chrome:',
      pick: 'Click Load unpacked and pick that folder.',
      opensItself: 'Its Options page opens by itself. Paste the code there.',
      already: "Already have it? Replace the folder's files with the new download, then press its reload icon.",
      copyAgain: 'Copy code again',
      howOptions: ["In Chrome, open the extension's Options.", 'Click the puzzle icon, then ⋮ beside Job hunt, then Options.', 'Paste the code. It tests itself.'],
      loadFirst: 'Load your code above first.',
      waysTitle: 'Three ways to send a job',
      noteNotUsed: 'Not used yet',
      noteConnected: 'Connected',
    },
  },
  /** Item 5: the detail line under the score (design section 4), the Profile section (ui-spec section 5) and the run states (design section 11). */
  learning: {
    noAdjust: {
      done: "Not adjusted for this job, at your request. The AI's own score shows.",
      live: 'Not adjusted for this job, at your request. Re-scoring without your preferences…',
      rescore: "Not adjusted for this job, at your request. Re-score to show the AI's own score.",
    },
    adjustAgain: 'Adjust it again',
    rescore: 'Re-score',
    // One criterion's move, as the detail line's reasons list it.
    move,
    seeLearned: 'See what the scorer learned',
    dontAdjust: "Don't adjust this job",
    deletedShaped: 'A preference you deleted shaped this score. Re-score to drop it.',
    matchedOnly: (n: number) => `On only ${n} of your last 10 rated jobs were the AI's scores within 1 point of yours on average.`,
    nothing: 'Not adjusted: nothing the scorer learned changes this job.',
    below: (n: number) => (n === 0 ? 'Not adjusted. Rate this job yourself to start teaching the scorer.' : `Not adjusted yet: the scorer has learned from ${n} of ${LEARN_MIN} jobs. Rate or comment on ${LEARN_MIN - n} more ${LEARN_MIN - n === 1 ? 'job' : 'jobs'} before they change scores.`),
    off: 'Not adjusted: Use these when scoring is off.',
    noPrefs: 'Not adjusted: the scorer has nothing learned to use yet.',
    scoredBefore: 'Scored before the scorer learned from your ratings. Re-score to adjust it.',
    deletedGone: (criterion: BreakdownKey) => `The ${criterion} preference you deleted no longer applies here.`,
    lineError: "Couldn't change this job's score. Try again.",
    // Profile section.
    title: 'How the scorer learns from you',
    hint: 'Every job you rate or comment on yourself is a lesson. The scorer turns them into plain-word preferences, which it reads before scoring.',
    zeroTitle: 'Rate or comment on a few jobs to teach the scorer.',
    zeroBody: 'Set your own score on a job, or pass on one with a short reason. After 5 jobs, it starts learning.',
    ratingsOf5: (n: number) => `${n} of 5 jobs rated or commented on`,
    few: (n: number) => `${n} ${n === 1 ? 'job' : 'jobs'} rated or commented on. Not enough to learn from yet.`,
    fewMore: (n: number) => `${5 - n} more and the scorer starts using them.`,
    /** Learn now refused below 5 lessons (rated or commented jobs): it says what to do, where `few` is the Profile's status line. */
    tooFew: (n: number) => `Rate or comment on at least 5 jobs first: ${n} so far.`,
    jobsRated: 'Jobs rated or commented on',
    sinceLearning: (n: number) => `${n} since it started learning`,
    agreementLabel: 'Agreement',
    agreementValue: (within: number, of: number) => `${within} of ${of}`,
    agreement: (within: number, of: number, allWithin: number, allOf: number) =>
      `On ${within} of your last ${of} rated jobs, the AI's scores for what you rated were within 1 point of yours on average (${allWithin} of all ${allOf}).`,
    trendTitle: 'Agreement by week',
    trend: 'Share of jobs within 1 point of your ratings on average, by week, last 7 weeks',
    trendLabel: (from: number, to: number) => `Agreement by week, from ${Math.round(from * 100)}% to ${Math.round(to * 100)}%`,
    switchError: "Couldn't save. Your change was undone.",
    switchLost: "Couldn't save Use these when scoring. Your change was undone.",
    // When the section is gone by the time a write fails, a toast says it (its inline error has nowhere to show).
    learnLost: "Couldn't start learning from your ratings.",
    addLost: (text: string) => `Couldn't add your preference "${text}". Nothing was changed.`,
    saveLost: (text: string) => `Couldn't save your edit of "${text}". Nothing was changed.`,
    deleteLost: (text: string) => `Couldn't delete "${text}". It is still used.`,
    droppedTitle: 'The scorer is matching you less well lately:',
    dropped: (within: number, of: number, wasWithin: number, wasOf: number) =>
      `within 1 point of your ratings on average on ${within} of your last ${of} rated jobs, down from ${wasWithin} of ${wasOf}.`,
    review: 'Review the preferences',
    learnAgain: (n: number) => `Learn again from all ${n} ratings`,
    signalsTitle: 'What it learns from',
    learnedFrom: (rated: number, applied: number, passed: number, ok: number, back: number) =>
      `Learned from ${rated} ${rated === 1 ? 'rating' : 'ratings'}, ${applied} applied, ${passed} passed, ${ok} ${ok === 1 ? 'rejection' : 'rejections'} you confirmed${back ? ` and ${back} you moved back` : ''}.`,
    weighted: (w: number) => `Weighted, that is ${w} lessons.`,
    notYet: 'These count once you have rated or commented on 5 jobs yourself.',
    signalHead: { signal: 'Signal', counts: 'Counts as', soFar: 'So far', why: 'Why' },
    signals: {
      own: { label: 'Your own score', why: 'per job you rate; the strongest lesson' },
      moved_back: { label: 'Not right, move back', why: 'you overruled a rejection: the line was wrong for this one' },
      applied: { label: 'I applied', why: 'you liked it enough to apply' },
      pass: { label: 'Pass', why: 'you did not, with the reason you chose' },
      ok: { label: 'OK on a rejection', why: 'you agreed it was below your line' },
    },
    differHigher: 'You rate higher than the AI by',
    differLower: 'You rate lower than the AI by',
    differBy: (delta: number) => `${Math.abs(delta).toFixed(1)} points`,
    use: 'Use these when scoring',
    useOn: 'Fed to the scorer with your preferences. Edit any line in your own words, or add your own. A deleted line may come back if new ratings point that way.',
    useOff: 'Off: jobs are scored on your profile alone. Your ratings are still kept.',
    fromRated: (n: number) => `from ${n} rated ${n === 1 ? 'job' : 'jobs'}`,
    writtenByYou: 'written by you',
    editLabel: 'Edit preference',
    ruleMinLabel: 'Comments needed before a learned rule filters jobs',
    ruleMinHelp: 'A rule only filters jobs once this many of your comments agree. Below that it waits.',
    ruleMinInvalid: 'Enter a whole number from 1 to 10.',
    ruleMinLost: "Couldn't save the number of comments. Your change was undone.",
    ruleSwitch: 'Filter jobs with this rule',
    ruleSwitchLost: (t: string) => `Couldn't switch "${t}". Nothing was changed.`,
    ruleTitle: {
      waiting: (k: number, n: number) => `Needs ${n} agreeing comments before it can filter jobs (has ${k})`,
      paused: 'Paused until the next learn run rewrites or drops this rule',
      on: 'Filtering jobs. Switch off to stop',
      off: 'Off. Switch on to filter jobs',
    },
    chip: {
      rejecting: 'Filters jobs',
      waiting: (k: number, n: number) => `Waiting for more comments (${k} of ${n})`,
      paused: (n: number) => `Paused: you moved back ${n} ${n === 1 ? 'job' : 'jobs'} it filtered`,
      ignored: (w: 'note' | 'dealbreaker') => `Ignored: conflicts with your ${w}`,
      newer: 'Turned off: a newer rule disagrees',
      offByYou: 'Turned off by you',
    },
    warn: {
      ignored: (w: 'note' | 'dealbreaker', q: string) => `Ignored because it conflicts with your ${w}: "${q}". Your words win. Switch it on if you want it anyway.`,
      ignoredUnverified: (why: string) => `Ignored. ${why}. Switch it on if you want it anyway.`,
      newer: (t: string) => `Turned off because a newer comment says "${t}". You may have changed your mind. Switch it on if this one still holds.`,
      onDespiteConflict: (w: 'note' | 'dealbreaker') => `Turned on by you, despite conflict with your ${w}.`,
      onDespiteNewer: 'Turned on by you, despite a newer comment that disagrees.',
      paused: (n: number) => `You moved back ${n} ${n === 1 ? 'job' : 'jobs'} this rule filtered. It stays paused until the next learn run rewrites or drops it.`,
    },
    fromComments: (n: number) => `From ${n} ${n === 1 ? 'comment' : 'comments'}`,
    source: (title: string, company: string, comment: string) => `${title} @ ${company} - "${comment}"`,
    sourceRated: (title: string, company: string, v: number) => `${title} @ ${company} - rated ${v}`,
    deleteRule: 'Delete rule',
    deletePref: 'Delete preference',
    noRulesYet: 'No learned dealbreaker has enough comments yet. Rules appear here once they have agreeing comments, and start filtering jobs when they reach the number above.',
    nothingYet: 'Nothing learned yet. Pass on a few jobs with a short reason ("low salary", "no ruby experience") and the scorer will turn repeated reasons into rules.',
    save: 'Save',
    cancel: 'Cancel',
    add: 'Add',
    addPref: 'Add a preference',
    addPlaceholder: 'Say it in your words, e.g. Early-stage startups are fine if the pay is right',
    // Run states and errors (design sections 4, 9, 11).
    learning: 'Learning from your ratings…',
    ready: 'Ready to learn from your ratings.',
    justLearned: 'Learned from your ratings just now.',
    learnNow: 'Learn now',
    // A reason with words in it is given; none (or only dots) leaves the plain line.
    failed: (message: string) => { const m = message.trim().replace(/\.+$/, ''); return m ? `Couldn't learn from your ratings: ${m}.` : "Couldn't learn from your ratings."; },
    tryAgain: 'Try again',
    learnError: "Couldn't start learning. Try again.",
    loadError: "Couldn't load what the scorer learned.",
    restarted: 'The app restarted while learning.',
    already: 'Already learning. Try again when it finishes.',
    full: 'You have 8 preferences, the most the scorer reads. Delete one first.',
    changed: 'That preference changed meanwhile. Reload to see it.',
    notRule: 'Only a learned rule can be switched on or off.',
    ruleNoEdit: 'A learned rule cannot be edited. Switch it off or delete it.',
    ruleWaiting: 'This rule is waiting for more comments, so it cannot be switched yet.',
    rulePaused: 'This rule is paused until the next learn run.',
    rulesFull: 'You have 8 learned rules, the most the scorer reads. Delete one first.',
    ruleTwin: 'You already have this rule.',
    /** The Activity feed's line for a finished learn run: `n` jobs the run learned from (rated or commented). */
    learnedJobs: (n: number) => `Learned from ${n} rated or commented ${n === 1 ? 'job' : 'jobs'}`,
    notFound: (id: number) => `Preference ${id} not found`,
    textLength: 'A preference is 1 to 200 characters.',
    saveError: "Couldn't save. Your text is still here.",
    deleteError: "Couldn't delete that preference.",
  },
  search: {
    already: 'A search is already running.',
    running: 'This search is running. Wait for it to finish.',
    restarted: 'Stopped when the app closed.',
    noQuery: 'Nothing to search for. Add a line under What to search for, or set target titles or locations in Settings.',
    payOff: 'Pay filter off: your minimum pay was not read.',
    privateRedirect: 'Redirects to a private address',
    privateAddress: 'Private address',
    hostUnchecked: 'Its address could not be checked in time',
    redirectUnchecked: 'Could not be checked in time',
    /** A search's link whose page, a redirect hop, a refresh or a frame leads to a private address (the read fails as removed). */
    privateLink: 'This link leads to a private address.',
    cantAdd: 'This link cannot be added.',
    cantAddPrivate: 'This link points to a private address, so it cannot be added.',
    /** A Pass, or its Undo, refused: the row is no longer over the cap, or is already added anyway. */
    cantPass: 'This link cannot be passed.',
    notFound: (what: 'Search' | 'Link' | 'Run', id: number) => `${what} ${id} not found`,
    added: 'Added',
    overCap: 'Over the cap',
    archived: 'Archived',
    reason: (r: SearchReason, detail: string | null): string => {
      const d = detail?.trim() || null;
      const paren = (s: string) => (d ? `${s} (${d})` : s);
      return {
        not_a_post: d ?? 'Not a single job post', // the host check's own words when it dropped the link
        repeated: 'Listed twice in this search',
        in_app: d ? `Already in the app: ${d}` : 'Already in the app',
        seen: d ? `Dropped by an earlier search: ${d}` : 'Dropped by an earlier search',
        not_remote: paren('Not remote'),
        pay: paren('Pay below your minimum'),
        gone: paren('Post is gone'),
        same_role: d ? `Same role as ${d}` : 'Same role as another job',
        known_post: d ? `Another post of ${d}` : 'Another post of a job you have',
        passed: 'Passed', // the person's own: "I do not want this one" (backlog 86), and the group it moves to
      }[r];
    },
  },
  /** The job page's other posts of the same opening (backlog 85). */
  otherPosts: {
    title: 'Other posts of this job',
    loading: 'Looking for other posts…',
    none: (date: string) => `Searched ${date}: no other posts found`,
    error: "Couldn't look for other posts.",
    tryAgain: 'Try again',
    employer: "Employer's site",
    notThis: 'Not this job',
    notThisName: (site: string) => `Not this job: ${site}`,
    removed: (site: string) => `${site} removed.`,
    undo: 'Undo',
    undoName: (site: string) => `Undo removing ${site}`,
    openOn: (site: string, employer: boolean) => `Open post on ${site}${employer ? " (employer's site)" : ''}`,
  },
  /** A page or a job made another post of a job you have (backlog 69). */
  links: {
    add: 'Add a link',
    label: 'Link to another post of this job',
    addIt: 'Add',
    cancel: 'Cancel',
    adding: 'Adding...',
    notALink: 'That is not a web link. Copy it from the address bar.',
    here: 'This link is already here.',
    onAnother: 'This link is on another job: ',
    move: 'Move it here',
    leave: 'Leave it there',
    aJob: 'This link is already a job of yours: ',
    same: 'Same job',
    different: 'Different job',
    notAdded: 'Link not added. It stays a job of its own.',
    failed: "Couldn't add the link. It is still in the box. Try again.",
    added: (site: string) => `${site} added.`,
    addedSame: (site: string, title: string) => `${site} added. ${title} is now another post of this job.`,
    moved: (title: string) => `Moved here from ${title}.`,
    undone: 'Undone.',
    undoFailed: "Couldn't undo the link.",
    undoRefused: "That changed since, so it can't be undone.",
    /** "Same job as another..." in a job's menu. */
    menu: 'Same job as another...',
    which: 'Which job is the same?',
    becomes: 'This one becomes another post of the job you pick.',
    now: (what: string) => `Now another post of ${what}.`,
    back: (what: string) => `${what} is a job of its own again.`,
    loading: 'Getting your jobs...',
    search: 'Title or company',
    searchName: 'Find by title or company',
    near: (company: string) => `At ${company}, closest title first`,
    noneNear: (company: string | null) => `No jobs of yours at ${company ?? 'this company'}.`,
    rest: 'Other jobs, newest first',
    noMatch: (text: string) => `No job of yours matches "${text}". Try fewer words.`,
    count: (n: number) => (n === 0 ? 'No job matches' : `${n} ${n === 1 ? 'job' : 'jobs'}`),
    listFailed: "Couldn't get your jobs.",
    saveFailed: "Couldn't save that. Nothing changed.",
    /** Why `what` stays a job of its own; `reverse` then offers the other way round. */
    kept: {
      applied: (what: string) => `You applied to ${what}, so it stays a job of its own.`,
      hand: (what: string) => `You typed ${what} by hand, so it stays a job of its own.`,
      work: (what: string) => `${what} has your notes, chat, scores or resume, so it stays a job of its own.`,
      waiting: (what: string) => `${what} waits for your answer on whether it is a copy. Answer that first.`,
    },
    reverseAsk: (what: string) => `Make ${what} another post of it instead?`,
    reverse: 'Yes, that one',
  },
  staleProfile: 'This score used an older version of your profile.',
  fitNeedsProfile: 'Scores need your resume and what you want in a job.',
  errorMessage,
  banner,
  waiting,
  notListed: 'Not listed',
  // The card meta line: two bare "Not listed" side by side would not say which is missing.
  locationNotListed: 'Location not listed',
  salaryNotListed: 'Salary not listed',
  variesByLocation: 'Varies by location',
  tooManyLinks: (n: number) => `${n} links: paste up to ${JOBS_BATCH_MAX} at a time`,
  notAJobLink: 'Not a job link',
  /** a refused Enter by hand save, by the field it fails on; `other` for a request the form never sends (an unknown field). */
  manualInvalid: {
    company: `Type the company, up to ${MANUAL_MAX.company} characters`,
    title: `Type the job title, up to ${MANUAL_MAX.title} characters`,
    url: `The link is at most ${MANUAL_MAX.url.toLocaleString('en-US')} characters`,
    location: `The location is at most ${MANUAL_MAX.location} characters`,
    workMode: 'Work mode is Remote, Hybrid or On-site',
    salary: `The salary is at most ${MANUAL_MAX.salary} characters`,
    description: `The description is at most ${MANUAL_MAX.description.toLocaleString('en-US')} characters`,
    notes: `Notes are at most ${MANUAL_MAX.notes.toLocaleString('en-US')} characters`,
    other: 'The app could not read this job. Reload the page and try again',
  },
  repeatedAbove: 'Repeated above',
  linkedinReadNote: 'read in your browser, one at a time',
  notScored: 'Not scored yet.',
  unscoredJobs: (n: number) => `${n} ${n === 1 ? 'job has' : 'jobs have'} no score yet.`,
  wokeDismiss: { aria: 'Dismiss woke' },
  staleOk: { aria: 'Dismiss score stale', done: 'Stale label dismissed', failed: 'Could not dismiss - try again', undoFailed: "Couldn't undo the dismissal.", undone: 'The stale label is back', none: 'Nothing to dismiss', all: 'Dismiss all' },
  staleScores: (n: number) => `You changed your profile since ${n} ${n === 1 ? 'score was' : 'scores were'} computed.`,
};
