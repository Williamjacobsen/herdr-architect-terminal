import { existsSync, mkdirSync, copyFileSync, constants, readFileSync, statSync, writeFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { herdr, identify } from './herdr.mjs';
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
  const dir = join(data, createHash('sha256').update(file).digest('hex'));
  const target = demo ? null : identify(pane);
  const argsForTab = ['plugin','pane','open','--plugin','local.architect','--entrypoint','plan',
    '--workspace',pane.workspace_id,'--focus','--env',`ARCHITECT_DIR=${dir}`,
    '--env',`ARCHITECT_PLAN=${file}`,'--env',`ARCHITECT_AGENT=${JSON.stringify(target)}`];
  if (dry) return console.log(JSON.stringify(['herdr', ...argsForTab]));
  mkdirSync(dir, {recursive:true, mode:0o700});
  const state = join(dir,'pane.json');
  if (existsSync(state)) {
    const prior = JSON.parse(readFileSync(state,'utf8'));
    const match = herdr('pane','list').panes.find(p => p.terminal_id === prior.terminal);
    if (match) {
      if (target && !prior.target) {
        // A shell may open the waiting tab before the agent writes its plan.
        const tmp = `${state}.${process.pid}`;
        writeFileSync(tmp, JSON.stringify({...prior,target}), {mode:0o600,flag:'wx'});
        renameSync(tmp,state);
      } else if (target && JSON.stringify(target) !== JSON.stringify(prior.target)) {
        throw new Error('This plan is already open for a different origin. Close its Plan tab before changing agents.');
      }
      herdr('plugin','pane','focus',match.pane_id);
      if (HERDR_PLUGIN_ACTION_ID) herdr('tab','focus',match.tab_id);
      if (!demo && !HERDR_PLUGIN_ACTION_ID) rememberPlan(data, file);
      return console.log('Focused the existing Plan tab.');
    }
  }
  const { plugin_pane } = herdr(...argsForTab);
  // Pane focus alone doesn't switch the visible tab in an attached client.
  if (HERDR_PLUGIN_ACTION_ID) herdr('tab','focus',plugin_pane.pane.tab_id);
  if (!demo && !HERDR_PLUGIN_ACTION_ID) rememberPlan(data, file);
  console.log('Opened the Architect Plan tab.');
}

try { open(process.argv.slice(2)); }
catch (err) {
  const message = err.stderr?.trim() || err.message;
  console.error(message);
  if (process.env.HERDR_PLUGIN_ACTION_ID) herdr('notification','show','Architect','--body',message);
  process.exitCode = 1;
}
