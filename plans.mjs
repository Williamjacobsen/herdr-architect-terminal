import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

function repository(cwd) {
  const git = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel'],
    { cwd, encoding: 'utf8' });
  if (git.status !== 0) return null;
  const [common, root] = git.stdout.split('\n');
  return { common, root };
}

function selection(data, common) {
  return join(data, 'current', createHash('sha256').update(common).digest('hex'));
}

export function rememberPlan(data, file) {
  const repo = repository(dirname(file));
  if (!repo) return;
  const path = selection(data, repo.common);
  mkdirSync(dirname(path), {recursive:true, mode:0o700});
  const tmp = `${path}.${process.pid}`;
  writeFileSync(tmp, file, {mode:0o600, flag:'wx'});
  renameSync(tmp, path);
}

export function shortcutPlan(data, cwd) {
  const repo = repository(cwd);
  const local = join(cwd, '.architect/plan.md');
  if (!repo) return local;
  try {
    const file = readFileSync(selection(data, repo.common), 'utf8');
    if (statSync(file).isFile() && repository(dirname(file))?.common === repo.common) return file;
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }
  return statSync(local, {throwIfNoEntry:false})?.isFile() ? local : join(repo.root, '.architect/plan.md');
}
