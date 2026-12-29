import { existsSync, mkdirSync, copyFileSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { herdr, identify, openTab } from './herdr.mjs';
import { rememberPlan, shortcutPlan } from './plans.mjs';

function open(args) {
  const { HERDR_PANE_ID, HERDR_PLUGIN_ACTION_ID } = process.env;
  if (!HERDR_PANE_ID) throw new Error('Run architect open inside a Herdr pane.');
  const pane = herdr('pane', 'get', HERDR_PANE_ID).pane;
  const demo = args[0] === '--demo';
  if (HERDR_PLUGIN_ACTION_ID && !demo && pane.cwd === import.meta.dirname) {
    const info = herdr('pane','process-info','--pane',pane.pane_id).process_info;
    if (info.foreground_processes.some(p => p.argv.includes(join(import.meta.dirname,'serve.mjs')))) return;
  }
  const dry = args.includes('--dry-run');
  const paths = args.filter(a => a !== '--dry-run');
  if (paths.length > 1 || (!demo && paths[0]?.startsWith('-'))) throw new Error('Usage: architect open [plan.md] [--dry-run]');
  const data = join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'architect-terminal');
  const cwd = HERDR_PLUGIN_ACTION_ID ? pane.foreground_cwd || pane.cwd : process.cwd();
  const file = demo ? join(data, 'demo/.architect/plan.md')
    : HERDR_PLUGIN_ACTION_ID ? shortcutPlan(data, cwd) : resolve(cwd, paths[0] || '.architect/plan.md');
  if (demo && !existsSync(file)) {
    mkdirSync(dirname(file), {recursive:true, mode:0o700});
    copyFileSync(join(import.meta.dirname,'vendor/architect/examples/async-export/plan.md'), file, constants.COPYFILE_EXCL);
  }
  if (!HERDR_PLUGIN_ACTION_ID && (!existsSync(file) || !statSync(file).isFile())) {
    throw new Error(`No plan at ${file}. Start with architect init or try architect demo.`);
  }
  // Recalling a different worktree's plan must not redirect its review to this agent.
  const foreign = HERDR_PLUGIN_ACTION_ID && file !== resolve(cwd, '.architect/plan.md');
  const target = demo || foreign ? null : identify(pane);
  const result = openTab({data, file, workspace:pane.workspace_id, target, focus:!!HERDR_PLUGIN_ACTION_ID, dry});
  if (!dry && !demo && !HERDR_PLUGIN_ACTION_ID) rememberPlan(data, file);
  console.log(result);
}

try { open(process.argv.slice(2)); }
catch (err) {
  const message = err.stderr?.trim() || err.message;
  console.error(message);
  if (process.env.HERDR_PLUGIN_ACTION_ID) herdr('notification','show','Architect','--body',message);
  process.exitCode = 1;
}
