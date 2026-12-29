import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { rememberPlan, shortcutPlan } from './plans.mjs';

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
