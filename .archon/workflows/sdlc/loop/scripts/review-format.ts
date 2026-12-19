/**
 * Deterministic parser for the reviewer's verdict.
 *
 * The review agent writes `review-verdict.json` into the run's artifacts directory
 * (the way the app check writes its report). This node validates the shape and emits
 * the object the merge gate and the claim release read, so a verdict that is missing,
 * malformed or outside the vocabulary fails the node before anything acts on it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { artifactsDir, emit } from '../../.shared/io.ts';

const path = join(artifactsDir(), 'review-verdict.json');
if (!existsSync(path)) {
  throw new Error(`review verdict missing: ${path}`);
}

let raw = readFileSync(path, 'utf8').trim();
if (raw.startsWith('```')) {
  raw = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
}

let verdict: unknown;
try {
  verdict = JSON.parse(raw);
} catch (error) {
  throw new Error(`review verdict is not valid JSON: ${String(error)}`);
}
if (!verdict || typeof verdict !== 'object') {
  throw new Error('review verdict must be a JSON object');
}
const root = verdict as Record<string, unknown>;

const fail = (message: string): never => {
  throw new Error(`review verdict: ${message}`);
};
const text = (value: unknown, field: string): string => {
  if (typeof value !== 'string') fail(`${field} must be a string`);
  return value as string;
};
const emptyOrText = (value: unknown, field: string): string =>
  value === null || value === undefined ? '' : text(value, field);
const array = (value: unknown, field: string): unknown[] => {
  if (!Array.isArray(value)) fail(`${field} must be an array`);
  return value as unknown[];
};
const oneOf = (value: unknown, field: string, allowed: string[]): string => {
  const named = text(value, field);
  if (!allowed.includes(named)) fail(`${field} must be one of ${allowed.join(', ')}`);
  return named;
};

const outcome = oneOf(root.outcome, 'outcome', ['merge', 'sent-back', 'needs-owner', 'approved', 'nothing']);
if (outcome === 'merge' && emptyOrText(root.sha, 'sha').trim() === '') fail('a merge decision names the commit it reviewed in sha');

const dispositions = array(root.dispositions, 'dispositions').map((entry, index) => {
  if (!entry || typeof entry !== 'object') fail(`dispositions[${index}] must be an object`);
  const source = entry as Record<string, unknown>;
  return {
    line: emptyOrText(source.line, `dispositions[${index}].line`),
    action: oneOf(source.action, `dispositions[${index}].action`, ['blocks', 'rechecked', 'pre-existing', 'issue', 'accepted']),
    file: emptyOrText(source.file, `dispositions[${index}].file`),
    issue: emptyOrText(source.issue, `dispositions[${index}].issue`),
    reason: emptyOrText(source.reason, `dispositions[${index}].reason`),
  };
});

const judgeChanges = array(root.judge_changes, 'judge_changes').map((entry, index) => {
  if (!entry || typeof entry !== 'object') fail(`judge_changes[${index}] must be an object`);
  const source = entry as Record<string, unknown>;
  return {
    file: emptyOrText(source.file, `judge_changes[${index}].file`),
    change: emptyOrText(source.change, `judge_changes[${index}].change`),
    approval: emptyOrText(source.approval, `judge_changes[${index}].approval`),
  };
});

emit({
  outcome,
  pr: emptyOrText(root.pr, 'pr'),
  sha: emptyOrText(root.sha, 'sha'),
  delivers: oneOf(root.delivers, 'delivers', ['all', 'part', 'none']),
  dispositions,
  judge_changes: judgeChanges,
  reason: emptyOrText(root.reason, 'reason'),
});
