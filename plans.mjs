import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parsePlan } from './vendor/architect/core/plan.js';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function readPlan(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('The plan must be a regular file.');
    return utf8.decode(readFileSync(fd));
  } finally { closeSync(fd); }
}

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

export function planNames(dir) {
  const names = new Map();
  let config;
  try {
    config = JSON.parse(readFileSync(join(dir, 'names.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return names;
    throw error;
  }
  for (const [file, name] of Object.entries(config)) {
    if (typeof name !== 'string' || !name.trim() || /\p{Cc}/u.test(name)) {
      throw new Error('Plan names must be nonempty, single-line strings.');
    }
    names.set(file, name.trim());
  }
  return names;
}

export function listPlans(current, names = new Map()) {
  const folder = dirname(current);
  const root = basename(folder) === '.architect' ? dirname(folder) : folder;
  const repo = repository(root);
  const files = new Map();
  if (repo) {
    const git = spawnSync('git', ['worktree', 'list', '--porcelain', '-z'], {cwd:root, encoding:'utf8'});
    if (git.status !== 0) throw new Error('Could not list Git worktrees.');
    for (const entry of git.stdout.split('\0\0')) {
      if (!entry.startsWith('worktree ')) continue;
      const tree = entry.slice(9, entry.indexOf('\0'));
      files.set(join(tree, '.architect', 'plan.md'), tree);
    }
  }
  files.set(current, root);
  const plans = [];
  for (const [file, tree] of files) {
    try {
      if (!lstatSync(dirname(file)).isDirectory() || !lstatSync(file).isFile()) continue;
      if (tree !== root && repository(tree)?.common !== repo.common) continue;
      const source = readPlan(file);
      const title = names.get(file) || parsePlan(source).title || basename(file);
      plans.push({file, title, worktree:basename(tree), current:file === current});
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'ELOOP', 'ERR_ENCODING_INVALID_ENCODED_DATA'].includes(error.code)) throw error;
    }
  }
  return plans;
}
