import { createServer } from 'node:http';
import { accessSync, constants, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join, relative } from 'node:path';
import { spawn } from 'node:child_process';
import { herdr, deliver } from './herdr.mjs';
import { openPlan } from './engine.mjs';

const { ARCHITECT_PLAN: file, ARCHITECT_DIR: dir, HERDR_PANE_ID: id } = process.env;
const root = basename(dirname(file)) === '.architect' ? dirname(dirname(file)) : dirname(file);
const pathLabel = `${basename(root)} · ${relative(root, file)}`;
const plan = openPlan(file, dir);
const token = `/${randomBytes(24).toString('hex')}/`;
const assets = join(import.meta.dirname, 'web');
const pane = herdr('pane','get',id).pane;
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
      'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
    res.end(mime === 'application/json' ? JSON.stringify(data) : data);
  }
  try {
    const url = new URL(req.url, address);
    if (req.headers.host !== address.slice(7) || !url.pathname.startsWith(token)) return reply(404, {error:'Not found'});
    const route = url.pathname.slice(token.length);
    if (req.method === 'POST' && ['draft','preview','send'].includes(route)) {
      if (req.headers.origin !== address || req.headers['content-type']?.split(';')[0] !== 'application/json') {
        return reply(403, {error:'Untrusted request'});
      }
      const input = await body(req);
      if (route === 'draft') { plan.draft(input); return reply(200,{ok:true}); }
      if (route === 'preview') return reply(200,plan.preview(input));
      const target = recipient();
      if (url.searchParams.get('to') !== (target?.terminal ?? 'local')) {
        return reply(409,{error:'Review destination changed. Check the recipient and confirm again.'});
      }
      return reply(200,plan.send(input, message => deliver(target, message)));
    }
    if (req.method !== 'GET') return reply(405,{error:'Method not allowed'});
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
    if (/^(?:index\.html|plan\.css|(?:architect|plans|preview)\.js|icons\/[a-z-]+\.svg)?$/.test(route)) {
      const name = route || 'index.html';
      const type = {html:'text/html; charset=utf-8',js:'text/javascript',css:'text/css',svg:'image/svg+xml'};
      return reply(200,readFileSync(join(assets,name)),type[name.split('.').pop()]);
    }
    reply(404,{error:'Not found'});
  } catch (e) {
    const status = e instanceof SyntaxError ? 400 : Number.isInteger(e.status) && e.status >= 400 ? e.status : 500;
    reply(status,{error:e.stderr !== undefined ? 'Herdr could not reach the original agent. Check its pane before retrying.' : e.message});
  }
});

server.listen(0,host,() => {
  address = `http://${host}:${server.address().port}`;
  herdr('tab','rename',pane.tab_id,'Plan');
  const target = JSON.parse(process.env.ARCHITECT_AGENT);
  writeFileSync(marker+'.tmp',JSON.stringify({terminal:pane.terminal_id,target}),{mode:0o600});
  renameSync(marker+'.tmp',marker);
  process.on('exit',() => unlinkSync(marker));
  const url = `${address}${token}`;
  const browser = process.env.KITTY_WINDOW_ID && !process.env.VTE_VERSION &&
    (process.env.PATH ?? '').split(':').filter(dir => dir.startsWith('/'))
      .map(dir => join(dir, 'terminal-browser')).find(path => {
        try { accessSync(path, constants.X_OK); return true; } catch { return false; }
      });
  const ui = browser
    ? spawn(browser, ['open',`${url}?live=1`], {stdio:'inherit',env:{...process.env,DO_NOT_TRACK:'1'}})
    : spawn('python3', ['-B',join(import.meta.dirname,'tui.py')],
        {stdio:'inherit',env:{...process.env,ARCHITECT_URL:url}});
  for (const sig of ['SIGINT','SIGTERM','SIGHUP']) process.on(sig,() => ui.kill('SIGTERM'));
  ui.on('exit',code => process.exit(code ?? 1));
});
