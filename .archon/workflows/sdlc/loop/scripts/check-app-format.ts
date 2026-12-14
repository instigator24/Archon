/**
 * Deterministic parser for the freeform check-app report.
 *
 * The check-app agent writes `check-app-report.json` into the run's artifacts
 * directory. This node validates the shape and emits the same object the old
 * structured-output node produced, so the evidence gate and merge gate are
 * unchanged.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { artifactsDir, emit } from '../../.shared/io.ts';

const path = join(artifactsDir(), 'check-app-report.json');
if (!existsSync(path)) {
  throw new Error(`check-app report missing: ${path}`);
}

let raw = readFileSync(path, 'utf8').trim();
if (raw.startsWith('```')) {
  raw = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
}

let report: unknown;
try {
  report = JSON.parse(raw);
} catch (error) {
  throw new Error(`check-app report is not valid JSON: ${String(error)}`);
}
if (!report || typeof report !== 'object') {
  throw new Error('check-app report must be a JSON object');
}
const root = report as Record<string, unknown>;

const fail = (message: string): never => {
  throw new Error(`check-app report: ${message}`);
};
const text = (value: unknown, field: string): string => {
  if (typeof value !== 'string') fail(`${field} must be a string`);
  return value as string;
};
const array = (value: unknown, field: string): unknown[] => {
  if (!Array.isArray(value)) fail(`${field} must be an array`);
  return value as unknown[];
};

const pr = root.pr === null || root.pr === undefined ? '' : text(root.pr, 'pr');
const head = root.head === null || root.head === undefined ? '' : text(root.head, 'head');
const mergedWith = root.merged_with === null || root.merged_with === undefined
  ? ''
  : text(root.merged_with, 'merged_with');
const summary = text(root.summary, 'summary');
const overall = text(root.overall, 'overall');
if (!['PASS', 'FAIL', 'NO PR'].includes(overall)) fail('overall must be PASS, FAIL or NO PR');

const lines = array(root.lines, 'lines').map((line, index) => {
  if (!line || typeof line !== 'object') fail(`lines[${index}] must be an object`);
  const source = line as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const field of ['id', 'kind', 'verdict', 'text', 'pre_existing', 'defect', 'carried_from']) {
    out[field] = source[field] === null || source[field] === undefined
      ? ''
      : text(source[field], `lines[${index}].${field}`);
  }
  out.evidence = array(source.evidence, `lines[${index}].evidence`).map((entry: unknown) =>
    text(entry, `lines[${index}].evidence[]`));
  if (!['criterion', 'holdout', 'probe', 'defect'].includes(String(out.kind))) {
    fail(`lines[${index}].kind is invalid`);
  }
  if (!['PASS', 'FAIL', 'INCOMPLETE', 'OK', 'SURPRISE', 'DEFECT', 'QUESTION'].includes(String(out.verdict))) {
    fail(`lines[${index}].verdict is invalid`);
  }
  return out;
});

const noticed = array(root.noticed, 'noticed').map((entry: unknown, index: number) =>
  text(entry, `noticed[${index}]`));

emit({ pr, head, merged_with: mergedWith, lines, noticed, overall, summary });
