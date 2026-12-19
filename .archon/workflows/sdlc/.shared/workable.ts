/**
 * What a lap of the loop could start right now, read from the board without a model.
 *
 * A scheduler calls this before it starts a lap. A lap that finds nothing to do still
 * costs a pick, a worktree and a database run, and a backlog that is one long chain of
 * dependencies leaves most parallel laps with nothing. This mirrors the pick rules that
 * are facts rather than judgement: an item with a live claim is taken, an item labelled
 * `needs-owner` waits for the owner, an issue waits for its `Depends on:` items, and the
 * issues the manager keeps for itself are not work. Anything it is unsure of counts as
 * workable, so the gate can only skip laps that would have picked nothing.
 */

import { CLAIM_PREFIX } from './claims.ts';

export interface BoardComment {
  readonly body: string;
  readonly createdAt: string;
  /** The comment's web URL; its `#issuecomment-<id>` names the comment to edit. */
  readonly url?: string;
}

export interface BoardItem {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
  readonly comments: readonly BoardComment[];
}

export interface Board {
  readonly issues: readonly BoardItem[];
  readonly pulls: readonly BoardItem[];
}

export interface WorkableItem {
  readonly kind: 'issue' | 'pull';
  readonly number: number;
}

export interface LiveClaim {
  readonly kind: 'issue' | 'pull';
  readonly number: number;
  readonly run: string;
}

export interface EndedClaim extends LiveClaim {
  readonly url: string;
}

export interface Workability {
  readonly workable: WorkableItem[];
  readonly claims: LiveClaim[];
  /** Claims whose run the scheduler knows has ended: dead now, and the caller releases them. */
  readonly ended: EndedClaim[];
  readonly waiting: { readonly kind: 'issue' | 'pull'; readonly number: number; readonly why: string }[];
}

/** How a reviewer's run ends is recorded on one comment: `Loop review:` then the decision. */
export const REVIEW_PREFIX = 'Loop review: ';

/**
 * What the record says this loop already spent on one item, counted from comments
 * alone. Pick used to count these itself; a count a model keeps is not a fact the
 * scheduler can share, so this is the count, and pick reads it.
 */
export interface ReviewHistory {
  /** `sent back`: the reviewer sent the change back for another attempt. */
  readonly sendBacks: number;
  /** `not merged`: the merge gate refused a merge the reviewer decided. */
  readonly refusals: number;
  /** `no pull request`: a lap that delivered nothing the reviewer could review. */
  readonly noPullRequest: number;
  /** Every review record, whatever it decided. */
  readonly reviews: number;
  /** Laps this loop claimed the item for; a claim lost to another run is not a lap. */
  readonly laps: number;
  /** Laps that ended without leaving a review record. */
  readonly failedLaps: number;
  /** Whether the last two laps both ended without a review record. */
  readonly lastTwoFailed: boolean;
}

/** Where the loop stops retrying an item and returns it to the owner. */
export interface Caps {
  /** Send-backs plus merge-gate refusals; also how many laps with no pull request stop an item on their own. */
  readonly rejections: number;
  /** Laps that delivered nothing, counted from `no pull request` records and failed laps. */
  readonly attempts: number;
}

export const DEFAULT_CAPS: Caps = { rejections: 2, attempts: 3 };

/** The label an owner decision carries; the loop never works an item under it. */
export const OWNER_LABEL = 'needs-owner';

/** Issues the manager keeps for its own records. They hold questions and metrics, not work. */
export const MANAGER_TITLES = new Set(['Owner decisions needed', 'Loop metrics']);

/** `Depends on: #12, #14` lines, as pick reads them. */
export function dependencies(body: string): number[] {
  const found: number[] = [];
  for (const line of body.split(/\r?\n/)) {
    const match = /^\s*[-*]?\s*\**depends on\**:?\**\s*(.*)$/i.exec(line);
    if (match === null) continue;
    for (const ref of match[1].matchAll(/#(\d+)/g)) found.push(Number(ref[1]));
  }
  return found;
}

/** Issues a pull request says it delivers (`Closes #n`, `Fixes #n`, `Resolves #n`). */
export function closes(body: string): number[] {
  return [...body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi)].map(m => Number(m[1]));
}

/**
 * Issues a pull request is the work for: the ones it closes, and the ones it only references
 * (`Refs #n`, `Relates to #n`). A delivery links its issue with `Refs` until its final review
 * adds the closing keyword, and while it does, a lap holding the issue holds the pull request too.
 */
export function references(body: string): number[] {
  const refs = [...body.matchAll(/\b(?:refs?|relates? to|references?)\s+#(\d+)/gi)].map(m => Number(m[1]));
  return [...new Set([...closes(body), ...refs])];
}

/** Unexpired claim comments on an item, oldest first, with the run each names. */
export function liveClaimComments(
  comments: readonly BoardComment[],
  expiryHours: number,
  now: number
): { run: string; comment: BoardComment }[] {
  const found: { run: string; comment: BoardComment }[] = [];
  for (const comment of comments) {
    if (!comment.body.startsWith(CLAIM_PREFIX)) continue;
    const created = Date.parse(comment.createdAt);
    if (Number.isNaN(created) || now - created > expiryHours * 3_600_000) continue;
    found.push({ run: comment.body.slice(CLAIM_PREFIX.length).split(/\s/, 1)[0] ?? '', comment });
  }
  return found;
}

/**
 * Count the record on one item's comments. A lap is a claim comment (live or released;
 * a withdrawn claim lost the race and is no lap); the record it left is the `Loop review:`
 * comment posted from its claim onward, up to the next claim. A lap with none failed
 * before the review, which is what the dispatcher counts as an attempt that produced nothing.
 */
export function reviewHistory(comments: readonly BoardComment[]): ReviewHistory {
  const at = (comment: BoardComment): number => Date.parse(comment.createdAt);
  const ordered = [...comments].sort((left, right) => at(left) - at(right));
  const reviews = ordered.filter(comment => comment.body.startsWith(REVIEW_PREFIX));
  const decision = (comment: BoardComment): string =>
    (comment.body.split(/\r?\n/, 1)[0] ?? '').slice(REVIEW_PREFIX.length).trim().toLowerCase();
  const laps = ordered.filter(comment => /^Loop claim(?:: | released: )run \S/.test(comment.body));
  const failed = laps.filter((lap, index) => {
    const until = index + 1 < laps.length ? at(laps[index + 1]) : Number.POSITIVE_INFINITY;
    return !reviews.some(review => at(review) >= at(lap) && at(review) < until);
  });
  const lastTwo = laps.length >= 2 && failed.includes(laps[laps.length - 1]) && failed.includes(laps[laps.length - 2]);
  return {
    sendBacks: reviews.filter(review => decision(review).startsWith('sent back')).length,
    refusals: reviews.filter(review => decision(review).startsWith('not merged')).length,
    noPullRequest: reviews.filter(review => decision(review).startsWith('no pull request')).length,
    reviews: reviews.length,
    laps: laps.length,
    failedLaps: failed.length,
    lastTwoFailed: lastTwo,
  };
}

/**
 * Why the loop stops retrying an item, on the record alone; null while it may be worked.
 * Every rule is one the dispatcher and the reviewer already apply to their own count of
 * the same comments; here the count is not left to a reader.
 */
export function cappedBy(history: ReviewHistory, caps: Caps = DEFAULT_CAPS): string | null {
  const sendBacks = history.sendBacks + history.refusals;
  if (sendBacks >= caps.rejections) {
    return `at the send-back cap (${history.sendBacks} send-backs and ${history.refusals} merge refusals, cap ${caps.rejections})`;
  }
  const empty = history.noPullRequest + history.failedLaps;
  if (empty >= caps.attempts) {
    return `at the attempt cap (${history.noPullRequest} laps with no pull request and ${history.failedLaps} failed laps, cap ${caps.attempts})`;
  }
  // A lap that delivered nothing to review is a spent lap on its own: two such records
  // stop the item before the attempt cap, the way two failed laps before a review do.
  if (history.noPullRequest >= caps.rejections) {
    return `${history.noPullRequest} laps with no pull request (cap ${caps.rejections})`;
  }
  if (history.reviews === 0 && history.lastTwoFailed) {
    return 'its last two laps failed before a review';
  }
  return null;
}

/**
 * The board as a lap would find it. `endedRuns` are runs the scheduler knows have
 * finished, failed or been cancelled: a run killed before its release step never frees
 * its item, so its claim is treated as dead here and returned in `ended` for release.
 */
export function workability(
  board: Board,
  expiryHours: number,
  now = Date.now(),
  endedRuns: ReadonlySet<string> = new Set(),
  caps: Caps = DEFAULT_CAPS
): Workability {
  const openIssues = new Set(board.issues.map(item => item.number));
  const openPulls = new Set(board.pulls.map(item => item.number));
  const claims: LiveClaim[] = [];
  const ended: EndedClaim[] = [];
  const claimed = new Map<string, string>();
  for (const [kind, items] of [
    ['issue', board.issues],
    ['pull', board.pulls],
  ] as const) {
    for (const item of items) {
      for (const { run, comment } of liveClaimComments(item.comments, expiryHours, now)) {
        if (endedRuns.has(run)) {
          if (comment.url) ended.push({ kind, number: item.number, run, url: comment.url });
          continue;
        }
        if (claimed.has(`${kind}:${item.number}`)) continue;
        claims.push({ kind, number: item.number, run });
        claimed.set(`${kind}:${item.number}`, run);
      }
    }
  }
  // An open pull request is the work for the issues it closes or references: pick continues the
  // pull request instead of starting the issue, and claims the issue for it.
  const deliveredBy = new Map<number, number>();
  for (const pull of board.pulls) for (const issue of references(pull.body)) deliveredBy.set(issue, pull.number);

  const workable: WorkableItem[] = [];
  const waiting: Workability['waiting'] = [];
  for (const pull of board.pulls) {
    const linked = references(pull.body).filter(n => openIssues.has(n));
    const owner = pull.labels.includes(OWNER_LABEL) ||
      linked.some(n => board.issues.find(i => i.number === n)?.labels.includes(OWNER_LABEL));
    const holder = claimed.get(`pull:${pull.number}`) ?? linked.map(n => claimed.get(`issue:${n}`)).find(Boolean);
    // A pull request's record is its own comments and its work item's: laps are claimed
    // on the issue, reviews are posted on the pull request.
    const record = reviewHistory([
      ...pull.comments,
      ...board.issues.filter(issue => linked.includes(issue.number)).flatMap(issue => issue.comments),
    ]);
    const capped = cappedBy(record, caps);
    if (owner) waiting.push({ kind: 'pull', number: pull.number, why: OWNER_LABEL });
    else if (holder) waiting.push({ kind: 'pull', number: pull.number, why: `claimed by run ${holder}` });
    else if (capped !== null) waiting.push({ kind: 'pull', number: pull.number, why: capped });
    else workable.push({ kind: 'pull', number: pull.number });
  }
  for (const issue of board.issues) {
    const blockers = dependencies(issue.body).filter(n => openIssues.has(n) || openPulls.has(n));
    const holder = claimed.get(`issue:${issue.number}`);
    const capped = cappedBy(reviewHistory(issue.comments), caps);
    let why: string | null = null;
    if (MANAGER_TITLES.has(issue.title.trim())) why = "the manager's own record";
    else if (issue.labels.includes(OWNER_LABEL)) why = OWNER_LABEL;
    else if (deliveredBy.has(issue.number)) why = `delivered by pull request #${deliveredBy.get(issue.number)}`;
    else if (holder) why = `claimed by run ${holder}`;
    else if (capped !== null) why = capped;
    else if (blockers.length > 0) why = `depends on ${blockers.map(n => `#${n}`).join(', ')}`;
    if (why === null) workable.push({ kind: 'issue', number: issue.number });
    else waiting.push({ kind: 'issue', number: issue.number, why });
  }
  return { workable, claims, ended, waiting };
}
