import { createServer } from 'node:http';
import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join, relative } from 'node:path';
import { spawn } from 'node:child_process';
import { herdr, deliver, openTab } from './herdr.mjs';
import { listPlans, planNames, rememberPlan } from './plans.mjs';
import { openPlan } from './engine.mjs';

const { ARCHITECT_PLAN: file, ARCHITECT_DIR: dir, HERDR_PANE_ID: id } = process.env;
const root = basename(dirname(file)) === '.architect' ? dirname(dirname(file)) : dirname(file);
const pathLabel = `${basename(root)} · ${relative(root, file)}`;
const plan = openPlan(file, dir);
const token = `/${randomBytes(24).toString('hex')}/`;
const pane = herdr('pane','get',id).pane;
let names;
try {
  names = planNames(process.env.HERDR_PLUGIN_CONFIG_DIR);
} catch (error) {
  herdr('notification','show','Architect','--body',`Cannot load names.json: ${error.message}`);
  names = new Map();
}
const marker = join(dir,'pane.json');
const host = '127.0.0.1';
let address;

function recipient() {
  return JSON.parse(readFileSync(marker,'utf8')).target;
}

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 512 * 1024) throw Object.assign(new Error('Review too large'), {status:413});
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const server = createServer(async (req,res) => {
  function reply(status, data, mime = 'application/json') {
    res.writeHead(status, {'Content-Type':mime, 'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer',
      'X-Content-Type-Options':'nosniff', 'Cross-Origin-Resource-Policy':'same-origin',
      'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"});
    res.end(mime === 'application/json' ? JSON.stringify(data) : data);
  }
  try {
    const url = new URL(req.url, address);
    if (req.headers.host !== address.slice(7) || !url.pathname.startsWith(token)) return reply(404, {error:'Not found'});
    const route = url.pathname.slice(token.length);
    if (req.method === 'POST' && ['draft','preview','send','switch'].includes(route)) {
      if (req.headers.origin !== address || req.headers['content-type']?.split(';')[0] !== 'application/json') {
        return reply(403, {error:'Untrusted request'});
      }
      const input = await body(req);
      if (route === 'switch') {
        const selected = listPlans(file, names).find(p => p.file === input?.file);
        if (!selected) return reply(409, {error:'Plan unavailable. Reopen Plans to refresh the list.'});
        const data = dirname(dir);
        if (!selected.current) {
          openTab({data, file:selected.file, workspace:pane.workspace_id, focus:true});
        }
        rememberPlan(data, selected.file);
        return reply(200,{ok:true});
      }
      if (route === 'draft') { plan.draft(input); return reply(200,{ok:true}); }
      if (route === 'preview') return reply(200,plan.preview(input));
      const target = recipient();
      if (url.searchParams.get('to') !== (target?.terminal ?? 'local')) {
        return reply(409,{error:'Review destination changed. Check the recipient and confirm again.'});
      }
      return reply(200,plan.send(input, message => deliver(target, message)));
    }
    if (req.method !== 'GET') return reply(405,{error:'Method not allowed'});
    if (route === 'plans') return reply(200,{plans:listPlans(file, names)});
    if (route === 'revision' || route === 'snapshot') {
      const target = recipient();
      const to = target?.terminal ?? 'local';
      if (route === 'revision') return reply(200,{...plan.refresh(),to});
      const origin = {to, agent: !!target, label: target ? `${target.kind} · ${target.pane}` : 'No agent linked · Save locally'};
      const snapshot = plan.snapshot();
      if (snapshot.error && snapshot.error.startsWith('No plan at ')) return reply(200,{waiting:file});
      return reply(200,{...snapshot,origin,pathLabel});
    }
    if (/^V\d+\.svg$/.test(route)) {
      const svg = plan.svg(route.slice(0,-4),url.searchParams.get('h'));
      if (svg) return reply(200,svg,'image/svg+xml');
    }
    return reply(404, {error:'Not found'});
  } catch (e) {
    const status = e instanceof SyntaxError ? 400 : Number.isInteger(e.status) && e.status >= 400 ? e.status : 500;
    reply(status,{error:e.stderr !== undefined ? 'Herdr could not reach the original agent. Check its pane before retrying.' : e.message});
  }
});

server.listen(0,host,() => {
  address = `http://${host}:${server.address().port}`;
  herdr('tab','rename',pane.tab_id,names.get(file) || 'Plan');
  const target = JSON.parse(process.env.ARCHITECT_AGENT);
  writeFileSync(marker+'.tmp',JSON.stringify({terminal:pane.terminal_id,target}),{mode:0o600});
  renameSync(marker+'.tmp',marker);
  process.on('exit',() => unlinkSync(marker));
  const ui = spawn('python3', ['-B',join(import.meta.dirname,'tui.py')],
    {stdio:'inherit',env:{...process.env,ARCHITECT_URL:address+token}});
  for (const sig of ['SIGINT','SIGTERM','SIGHUP']) process.on(sig,() => ui.kill('SIGTERM'));
  ui.on('exit',code => process.exit(code ?? 1));
});
