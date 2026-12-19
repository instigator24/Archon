/**
 * Name what the app check tests, without handing it the builder's account of the change.
 *
 * Given the builder's report or the pull request's description first, the app check anchored
 * on them and tested what they said. So this step reads those only to find the pull request,
 * and passes on facts: the pull request, its head, its base and the files it changes. It also
 * records when the check began, so the evidence check can tell evidence written during the
 * check from files that were already there. An empty `pr` means nothing was delivered.
 *
 * It also names the files among them that only the owner may change. The merge gate refuses
 * such a pull request after the whole lap; naming them here lets the reviewer return the
 * item to the owner in this lap instead of spending check-app and review on it first.
 */

import { emit, text, trimmed } from '../../.shared/io.ts';
import { protectedFiles } from '../../.shared/protected-paths.ts';
import { closes } from '../../.shared/workable.ts';

const started = String(Date.now());
const protectedPaths = text(process.env.INPUTS_PROTECTED_PATHS);
const target = trimmed(process.env.INPUTS_TARGET);
const chosen = trimmed(process.env.INPUTS_PR);
const reports = `${trimmed(process.env.INPUTS_BUILDER)}\n${trimmed(process.env.INPUTS_SHIP)}`;

function gh(args: string[]): unknown {
  const result = Bun.spawnSync(['gh', ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${result.stderr.toString().trim()}`);
  return JSON.parse(result.stdout.toString());
}

function run(args: string[]): string {
  const result = Bun.spawnSync(args, { stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) {
    throw new Error(`${args.join(' ')} failed: ${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString().trim();
}

function findPr(): string {
  if (chosen !== '') return chosen;
  const named = [...reports.matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g)].map(m => m[0]);
  if (named.length > 0) return named[named.length - 1];
  const issue = /\/issues\/(\d+)\/?$/.exec(target)?.[1];
  if (issue === undefined) return '';
  const open = gh(['pr', 'list', '--state', 'open', '--search', issue, '--json', 'url,body,updatedAt']) as {
    url: string;
    body: string;
    updatedAt: string;
  }[];
  const closing = open.filter(pr => closes(pr.body ?? '').includes(Number(issue)));
  return closing.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]?.url ?? '';
}

function ensurePr(): string {
  const branch = run(['git', 'rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch === 'main' || branch === 'master') {
    throw new Error(`builder left the work on ${branch}; refusing to deliver without a feature branch`);
  }
  const issue = /\/issues\/(\d+)\/?$/.exec(target)?.[1];
  if (issue === undefined) return '';
  const ahead = Number(run(['git', 'rev-list', '--count', `origin/main..${branch}`]));
  if (!Number.isFinite(ahead) || ahead < 1) {
    const dirty = run(['git', 'status', '--porcelain']);
    if (dirty === '') {
      throw new Error(`branch ${branch} has no commits ahead of origin/main; nothing to deliver`);
    }
    run(['git', 'add', '-A']);
    run(['git', 'commit', '-m', `Deliver #${issue}: automated commit from archon-loop`]);
    const committed = Number(run(['git', 'rev-list', '--count', `origin/main..${branch}`]));
    if (!Number.isFinite(committed) || committed < 1) {
      throw new Error(`branch ${branch} still has no commits after auto-commit`);
    }
  }
  const existing = run(['gh', 'pr', 'list', '--head', branch, '--state', 'open', '--json', 'url', '--jq', '.[0].url']);
  if (existing !== '') return existing;
  const title = run(['gh', 'issue', 'view', issue, '--json', 'title', '--jq', '.title']);
  run(['git', 'push', '-u', 'origin', branch]);
  return run([
    'gh', 'pr', 'create',
    '--base', 'main',
    '--head', branch,
    '--title', title,
    '--body', `Closes #${issue}\n\nCreated by archon-loop after the builder left the branch without a pull request.`,
  ]);
}

const pr = findPr() || ensurePr();
if (pr === '') {
  emit({ pr: '', head: '', base: '', files: '', protected: '', started });
} else {
  const view = gh(['pr', 'view', pr, '--json', 'number,headRefOid,baseRefName,files']) as {
    number: number;
    headRefOid: string;
    baseRefName: string;
    files: { path: string }[];
  };
  // The API's head can lag a push made moments ago; git's view of the pull request's ref does not.
  const ref = `refs/remotes/origin/loop-subject-${view.number}`;
  Bun.spawnSync(['git', 'fetch', '--quiet', 'origin', `+refs/pull/${view.number}/head:${ref}`]);
  const fetched = Bun.spawnSync(['git', 'rev-parse', '--verify', '--quiet', ref], { stdout: 'pipe' });
  const head = fetched.exitCode === 0 ? fetched.stdout.toString().trim() : view.headRefOid;
  const files = view.files.map(f => f.path);
  const owned = protectedFiles(protectedPaths, files);
  emit({
    pr,
    head: head || view.headRefOid,
    base: view.baseRefName,
    files: files.join('\n'),
    // `invalid` when the declaration cannot be read: the reviewer treats it as unknown, not as none.
    protected: owned === 'invalid' ? 'protected_paths cannot be read' : owned.join('\n'),
    started,
  });
}
