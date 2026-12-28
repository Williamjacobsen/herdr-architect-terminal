import { execFileSync } from 'node:child_process';

export function herdr(...args) {
  const output = execFileSync(process.env.HERDR_BIN_PATH || 'herdr', args, {
    encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (args[1] === 'get' || args[1] === 'list' || args[1] === 'process-info' || args[2] === 'open') {
    return JSON.parse(output).result;
  }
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
