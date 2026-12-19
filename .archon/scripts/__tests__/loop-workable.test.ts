import { describe, expect, it } from 'bun:test';
import {
  closes,
  references,
  dependencies,
  workability,
  reviewHistory,
  cappedBy,
  type BoardItem,
} from '../../workflows/sdlc/.shared/workable';

const now = Date.parse('2026-10-17T12:00:00Z');
const hoursAgo = (h: number): string => new Date(now - h * 3_600_000).toISOString();

function item(number: number, extra: Partial<BoardItem> = {}): BoardItem {
  return { number, title: `item ${number}`, body: '', labels: [], comments: [], ...extra };
}

const claim = (run: string, h = 1): BoardItem['comments'][number] => ({
  body: `Loop claim: run ${run}\n\nRoute: simple\nArea: a`,
  createdAt: hoursAgo(h),
});

describe('loop launch gate', () => {
  it('reads Depends on lines and closing keywords the way pick does', () => {
    expect(dependencies('Intro\nDepends on: #3, #5\n- **Depends on:** #9')).toEqual([3, 5, 9]);
    expect(dependencies('This depends on nothing; see #4')).toEqual([]);
    expect(closes('Closes #12. Also fixes #13 and Resolves #14')).toEqual([12, 13, 14]);
  });

  it('an open issue with no claim, owner label or open dependency is workable', () => {
    const result = workability({ issues: [item(1), item(2, { body: 'Depends on: #9' })], pulls: [] }, 6, now);
    // #9 is not open, so it is closed: #2 is free too.
    expect(result.workable).toEqual([
      { kind: 'issue', number: 1 },
      { kind: 'issue', number: 2 },
    ]);
  });

  it('a serial chain leaves only its head workable', () => {
    const result = workability(
      {
        issues: [item(1), item(2, { body: 'Depends on: #1' }), item(3, { body: 'Depends on: #2' })],
        pulls: [],
      },
      6,
      now
    );
    expect(result.workable).toEqual([{ kind: 'issue', number: 1 }]);
    expect(result.waiting.map(w => w.why)).toEqual(['depends on #1', 'depends on #2']);
  });

  it('live claims take items; released, withdrawn and expired claims do not', () => {
    const result = workability(
      {
        issues: [
          item(1, { comments: [claim('run-a')] }),
          item(2, { comments: [{ body: 'Loop claim released: run run-b ended.', createdAt: hoursAgo(1) }] }),
          item(3, { comments: [{ body: 'Loop claim withdrawn: run run-c', createdAt: hoursAgo(1) }] }),
          item(4, { comments: [claim('run-d', 7)] }),
        ],
        pulls: [],
      },
      6,
      now
    );
    expect(result.claims).toEqual([{ kind: 'issue', number: 1, run: 'run-a' }]);
    expect(result.workable.map(w => w.number)).toEqual([2, 3, 4]);
  });

  it('a claim held by a run the scheduler knows has ended is dead and returned for release', () => {
    const dead = { ...claim('run-gone'), url: 'https://github.com/o/r/issues/1#issuecomment-77' };
    const result = workability(
      { issues: [item(1, { comments: [dead, claim('run-live')] })], pulls: [] },
      6,
      now,
      new Set(['run-gone'])
    );
    // The next live claim holds the item; the dead one is released, not counted.
    expect(result.claims).toEqual([{ kind: 'issue', number: 1, run: 'run-live' }]);
    expect(result.ended).toEqual([{ kind: 'issue', number: 1, run: 'run-gone', url: dead.url }]);
    expect(result.workable).toEqual([]);

    const alone = workability({ issues: [item(2, { comments: [dead] })], pulls: [] }, 6, now, new Set(['run-gone']));
    expect(alone.workable).toEqual([{ kind: 'issue', number: 2 }]);
  });

  it("owner decisions and the manager's records are not work", () => {
    const result = workability(
      {
        issues: [
          item(1, { labels: ['needs-owner'] }),
          item(2, { title: 'Owner decisions needed' }),
          item(3, { title: 'Loop metrics' }),
        ],
        pulls: [],
      },
      6,
      now
    );
    expect(result.workable).toEqual([]);
  });

  it('an open pull request is the work for the issue it closes, and shares its claim', () => {
    const free = workability({ issues: [item(1)], pulls: [item(20, { body: 'Closes #1' })] }, 6, now);
    expect(free.workable).toEqual([{ kind: 'pull', number: 20 }]);

    const held = workability(
      { issues: [item(1, { comments: [claim('run-a')] })], pulls: [item(20, { body: 'Closes #1' })] },
      6,
      now
    );
    expect(held.workable).toEqual([]);

    const parked = workability(
      { issues: [item(1, { labels: ['needs-owner'] })], pulls: [item(20, { body: 'Closes #1' })] },
      6,
      now
    );
    expect(parked.workable).toEqual([]);
  });

  it('a pull request that only references its issue (Refs #n, until its final review) shares the claim too', () => {
    expect(references('Refs #1. Relates to #2; see also #3')).toEqual([1, 2]);
    const held = workability(
      { issues: [item(1, { comments: [claim('run-a')] })], pulls: [item(28, { body: 'Refs #1' })] },
      6,
      now
    );
    expect(held.workable).toEqual([]);
    const free = workability({ issues: [item(1)], pulls: [item(28, { body: 'Refs #1' })] }, 6, now);
    expect(free.workable).toEqual([{ kind: 'pull', number: 28 }]);
  });
});

describe('the cap is counted from the record, not by the dispatcher', () => {
  const review = (decision: string, h = 1): BoardItem['comments'][number] => ({
    body: `Loop review: ${decision} (route: simple)\n\nthe reason`,
    createdAt: hoursAgo(h),
  });
  const sentBack = review('sent back', 3);
  const merged = review('merging', 1);

  it('counts each decision word once, from the first line only', () => {
    const history = reviewHistory([
      review('sent back', 5),
      review('not merged', 4),
      review('no pull request', 3),
      review('needs owner', 2),
      merged,
      { body: 'Quoting: Loop review: sent back', createdAt: hoursAgo(0.5) },
    ]);
    expect(history).toEqual({
      sendBacks: 1,
      refusals: 1,
      noPullRequest: 1,
      reviews: 5,
      laps: 0,
      failedLaps: 0,
      lastTwoFailed: false,
    });
  });

  it('a lap is a claim; a lap with no review record after it failed', () => {
    const history = reviewHistory([
      claim('run-a', 9),
      review('merging', 8),
      claim('run-b', 7),
      claim('run-c', 5),
      review('sent back', 4),
      { body: 'Loop claim released: run run-d ended. Its \`Loop review:\` comment, if any, says what it did.', createdAt: hoursAgo(3) },
      { body: 'Loop claim withdrawn: run run-e', createdAt: hoursAgo(2) },
    ]);
    // run-b left no record before run-c claimed; run-d is the latest lap, its claim released.
    expect(history.laps).toBe(4);
    expect(history.failedLaps).toBe(2);
    expect(history.lastTwoFailed).toBe(false);
  });

  it('stops at the send-back cap, counting merge refusals with send-backs', () => {
    expect(cappedBy({ ...reviewHistory([sentBack]), sendBacks: 1, refusals: 1 }, { rejections: 2, attempts: 3 })).toMatch(/^at the send-back cap/);
    expect(cappedBy(reviewHistory([sentBack]))).toBeNull();
  });

  it('stops at the attempt cap: laps with no pull request and laps that failed', () => {
    const history = { ...reviewHistory([]), noPullRequest: 2, failedLaps: 1 };
    expect(cappedBy(history)).toMatch(/^at the attempt cap/);
    // Two laps with nothing to review stop the item on their own, before the attempt cap.
    expect(cappedBy({ ...history, failedLaps: 0 })).toMatch(/^2 laps with no pull request \(cap 2\)/);
    expect(cappedBy({ ...history, noPullRequest: 1, failedLaps: 1 })).toBeNull();
  });

  it('a ready item whose last two laps failed before any review goes to the owner', () => {
    const history = reviewHistory([claim('run-a', 5), claim('run-b', 2)]);
    expect(history.lastTwoFailed).toBe(true);
    expect(cappedBy(history)).toBe('its last two laps failed before a review');
    expect(cappedBy(reviewHistory([claim('run-a', 5), claim('run-b', 2), merged]))).toBeNull();
  });

  it('the launch gate keeps a capped item from starting a lap; pick labels it', () => {
    const capped = workability({ issues: [item(1, { comments: [sentBack, review('not merged', 2)] })], pulls: [] }, 6, now);
    expect(capped.workable).toEqual([]);
    expect(capped.waiting[0]?.why).toMatch(/^at the send-back cap/);
    const open = workability({ issues: [item(1, { comments: [sentBack] })], pulls: [] }, 6, now);
    expect(open.workable).toEqual([{ kind: 'issue', number: 1 }]);
    // A pull request's record includes its work item's claims.
    const pull = workability(
      { issues: [item(1, { comments: [claim('run-a', 5), claim('run-b', 2)] })], pulls: [item(20, { body: 'Refs #1' })] },
      6,
      now
    );
    expect(pull.workable).toEqual([]);
  });
});
