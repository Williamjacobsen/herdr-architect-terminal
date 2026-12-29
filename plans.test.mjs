import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listPlans, planNames, rememberPlan, shortcutPlan } from './plans.mjs';

function plan(root, title) {
  mkdirSync(join(root, '.architect'));
  const file = join(root, '.architect/plan.md');
  writeFileSync(file, `# ${title}\n`);
  return file;
}

test('the shortcut follows an explicit open across worktrees but not unrelated repositories', t => {
  const dir = mkdtempSync(join(tmpdir(), 'architect-test-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const data = join(dir, 'data');
  const main = join(dir, 'main');
  const linked = join(dir, 'linked tree');
  const other = join(dir, 'other');
  for (const root of [main, other]) execFileSync('git', ['init', '-q', root]);
  execFileSync('git', ['-C', main, 'worktree', 'add', '-q', '--orphan', '-b', 'feature', linked]);
  const first = plan(main, 'First');
  const second = plan(linked, 'Second');
  const unrelated = plan(other, 'Unrelated');
  const src = join(main, 'src');
  mkdirSync(src);
  assert.equal(shortcutPlan(data, src), first);
  rememberPlan(data, second);
  assert.equal(shortcutPlan(data, main), second);
  assert.equal(shortcutPlan(data, src), second);
  assert.equal(shortcutPlan(data, other), unrelated);
  rememberPlan(data, first);
  assert.equal(shortcutPlan(data, linked), first);
  unlinkSync(first);
  assert.equal(shortcutPlan(data, linked), second);
});

test('picker lists titles across worktrees, skips missing plans and never follows links outside the project', t => {
  const main = mkdtempSync(join(tmpdir(), 'architect-picker-'));
  t.after(() => rmSync(main, {recursive:true, force:true}));
  const linked = join(main, 'other phase');
  execFileSync('git', ['init', '-q', main]);
  execFileSync('git', ['-C', main, 'worktree', 'add', '-q', '--orphan', '-b', 'phase2', linked]);
  const first = plan(main, 'Registry');
  const second = plan(linked, 'Hjemmesider · Ø');
  assert.deepEqual(listPlans(second).map(p => [p.title, p.current]), [['Registry', false], ['Hjemmesider · Ø', true]]);
  assert.equal(listPlans(first)[1].worktree, 'other phase');
  const config = join(main, 'names.json');
  writeFileSync(config, JSON.stringify({[second]: 'Plan 2 · Websites'}));
  assert.deepEqual(listPlans(first, planNames(main)).map(p => p.title), ['Registry', 'Plan 2 · Websites']);
  writeFileSync(second, '# Updated heading\n');
  assert.equal(listPlans(second, planNames(main))[1].title, 'Plan 2 · Websites');
  writeFileSync(config, JSON.stringify({[second]: 'Bad\nlabel'}));
  assert.throws(() => planNames(main), /single-line/);
  if (process.getuid() !== 0) {
    chmodSync(linked, 0o000);
    try { assert.deepEqual(listPlans(first).map(p => p.file), [first]); }
    finally { chmodSync(linked, 0o700); }
  }
  unlinkSync(second);
  assert.deepEqual(listPlans(second).map(p => p.file), [first]);
  symlinkSync(first, second);
  assert.deepEqual(listPlans(first).map(p => p.file), [first]);
});
