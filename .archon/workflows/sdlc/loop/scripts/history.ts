/**
 * What the record says this loop already spent on every open item, as facts for the
 * dispatcher.
 *
 * Pick decides what to work; it no longer counts. Every lap leaves a claim on its work
 * item and a `Loop review:` comment, so how many send-backs, merge refusals, empty laps
 * and failed laps an item has is a count of comments (`.shared/workable.ts`), the same
 * count the scheduler's launch gate keeps an item back on. This step writes that count
 * for the whole board to `$ARTIFACTS_DIR/loop-history.json`, and pick reads it: an item
 * the record shows at a cap is labelled for the owner, never worked again.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { artifactsDir, emit, trimmed } from '../../.shared/io.ts';
import { cappedBy, references, reviewHistory, type BoardItem, type Caps, type ReviewHistory } from '../../.shared/workable.ts';

function gh(args: string[]): unknown {
  const result = Bun.spawnSync(['gh', ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) {
    throw new Error(`gh ${args.slice(0, 2).join(' ')} failed (exit ${result.exitCode}): ${result.stderr.toString().trim()}`);
  }
  return JSON.parse(result.stdout.toString());
}

/** A text field gh returned, or empty when it is missing or not text. */
function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function items(raw: unknown): BoardItem[] {
  if (!Array.isArray(raw)) throw new Error('gh returned no list');
  return raw.map((row: Record<string, unknown>) => ({
    number: Number(row.number),
    title: str(row.title),
    body: str(row.body),
    labels: Array.isArray(row.labels) ? row.labels.map((label: { name?: unknown }) => str(label.name)) : [],
    comments: Array.isArray(row.comments)
      ? row.comments.map((comment: { body?: unknown; createdAt?: unknown }) => ({
          body: str(comment.body),
          createdAt: str(comment.createdAt),
        }))
      : [],
  }));
}

const caps: Caps = {
  rejections: Number(trimmed(process.env.INPUTS_REJECTIONS)),
  attempts: Number(trimmed(process.env.INPUTS_ATTEMPTS)),
};
if (!Number.isInteger(caps.rejections) || caps.rejections < 1 || !Number.isInteger(caps.attempts) || caps.attempts < 1) {
  throw new Error('history: attempts and rejections must be whole numbers of at least 1');
}

const fields = 'number,title,body,labels,comments';
const issues = items(gh(['issue', 'list', '--state', 'open', '--limit', '200', '--json', fields]));
const pulls = items(gh(['pr', 'list', '--state', 'open', '--limit', '100', '--json', fields]));
const openIssues = new Set(issues.map(issue => issue.number));
const record: Record<string, ReviewHistory & { capped: string | null }> = {};
const add = (key: string, comments: BoardItem['comments']): void => {
  const history = reviewHistory(comments);
  record[key] = { ...history, capped: cappedBy(history, caps) };
};
for (const issue of issues) add(`issue:${issue.number}`, issue.comments);
for (const pull of pulls) {
  // A pull request's laps are claimed on the work item it closes or references; its reviews
  // are posted on the pull request.
  const linked = references(pull.body).filter(number => openIssues.has(number));
  add(`pull:${pull.number}`, [
    ...pull.comments,
    ...issues.filter(issue => linked.includes(issue.number)).flatMap(issue => issue.comments),
  ]);
}
const file = join(artifactsDir(), 'loop-history.json');
writeFileSync(file, JSON.stringify({ rejections: caps.rejections, attempts: caps.attempts, items: record }, null, 2));
emit({
  file,
  capped: Object.entries(record).filter(([, item]) => item.capped !== null).map(([key]) => `${key}: ${record[key]!.capped}`),
});
