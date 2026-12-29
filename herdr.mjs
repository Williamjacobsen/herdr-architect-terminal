import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function herdr(...args) {
  const output = execFileSync(process.env.HERDR_BIN_PATH || 'herdr', args, {
    encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (args[1] === 'get' || args[1] === 'list' || args[1] === 'process-info' || args[2] === 'open') {
    return JSON.parse(output).result;
  }
}

export function openTab({data, file, workspace, target = null, focus = false, dry = false}) {
  const dir = join(data, createHash('sha256').update(file).digest('hex'));
  const args = ['plugin','pane','open','--plugin','local.architect','--entrypoint','plan',
    '--workspace',workspace,'--focus','--env',`ARCHITECT_DIR=${dir}`,
    '--env',`ARCHITECT_PLAN=${file}`,'--env',`ARCHITECT_AGENT=${JSON.stringify(target)}`];
  if (dry) return JSON.stringify(['herdr', ...args]);
  mkdirSync(dir, {recursive:true, mode:0o700});
  const state = join(dir,'pane.json');
  const prior = existsSync(state) && JSON.parse(readFileSync(state,'utf8'));
  const match = prior && herdr('pane','list').panes.find(p => p.terminal_id === prior.terminal);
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
  }
  // Pane focus alone doesn't switch the visible tab in an attached client.
  const pane = match || herdr(...args).plugin_pane.pane;
  if (focus) herdr('tab','focus',pane.tab_id);
  return match ? 'Focused the existing Plan tab.' : 'Opened the Architect Plan tab.';
}

// A suspended agent can still be listed after the shell takes the foreground.
export function identify(pane) {
  if (!pane.agent) return null;
  const info = herdr('pane', 'process-info', '--pane', pane.pane_id).process_info;
  const foreground = info.foreground_processes.find(p => p.pid === info.foreground_process_group_id);
  if (!foreground || foreground.pid === info.shell_pid || /^(bash|zsh|fish|dash|sh|nu)$/.test(foreground.name)) {
    throw new Error('Resume the agent in its original pane before sending a review.');
  }
  return { pane: pane.pane_id, terminal: pane.terminal_id, kind: pane.agent,
    session: pane.agent_session?.value, pid: foreground.pid };
}

export function deliver(target, message) {
  if (!target) return false;
  const agent = herdr('agent', 'get', target.pane).agent;
  const current = identify(agent);
  if (!current || current.terminal !== target.terminal || current.pid !== target.pid ||
      current.kind !== target.kind || (target.session && current.session !== target.session)) {
    throw new Error('The original agent changed. Close this tab and reopen the plan from the agent.');
  }
  if (!['idle', 'done'].includes(agent.agent_status)) {
    throw new Error(`The agent is ${agent.agent_status}. Wait until it is ready, then send again.`);
  }
  herdr('agent', 'prompt', target.pane, message);
  return true;
}
