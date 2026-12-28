import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parsePlan } from './vendor/architect/core/plan.js';
import { lintPlan } from './vendor/architect/core/lint.js';
import { parseSession, bumpVersion, pruneDraft, baseVersion, recordSend, sendState, planPathForAgent } from './vendor/architect/core/session.js';
import { primaryAction, composeReview, composeApproval } from './vendor/architect/core/review.js';
import { diffPlans, viewBanner, objectChangeMap } from './vendor/architect/core/diff.js';
import { assembleD2Input, d2Args, parseD2Output, postProcessSvg } from './vendor/architect/core/render.js';
import { parseHits } from './vendor/architect/core/hits.js';
import { themeFileText } from './vendor/architect/core/theme.js';
import { runSearchSync, locateFonts, locateTools } from './vendor/architect/core/tools.js';

const mod = join(import.meta.dirname, 'vendor/architect');

const theme = themeFileText({
  background: '#18191d', canvas: '#111214', raised: '#2c2d31', popover: '#242529',
  foreground: '#f2f2f3', muted: '#b3b4b8', dim: '#78797c', accent: '#aac1e5',
  ansi1: '#dc8994', ansi2: '#b3c597', ansi3: '#e6c88b',
});
const classes = readFileSync(join(mod, 'd2/classes.d2'), 'utf8');
function runTool({ command, args, timeout }) {
  const { status, stdout } = spawnSync(command, args, { encoding: 'utf8', timeout });
  return { code: status, stdout };
}
const { d2, fcMatch } = runSearchSync(locateTools(), runTool);
const fonts = runSearchSync(locateFonts({ fcMatch }), runTool);
const args = ['--allow-local-files=false', '--allow-private-network=false', '--bundle=false', '--target=',
  ...d2Args({ input: '-', output: '-', layout: 'dagre', fonts })];

// Keep D2 offline, and don't pass unbundled links or images on to the browser either.
function render(source) {
  if (!d2) throw new Error('D2 is missing. Install D2 0.11 or newer on the Herdr server PATH.');
  const blocked = 'err: External resources are disabled in terminal plans';
  if (/\b(?:icon|link)\s*:|!\[|<img\b/i.test(source)) return { stderr: blocked };
  const { text, sourceStartLine } = assembleD2Input({ theme, classes, source });
  const run = spawnSync(d2, args, {
    input: text, encoding: 'utf8', cwd: mod, env: { PATH: '/usr/bin:/bin' },
    timeout: 10000, maxBuffer: 16 * 1024 * 1024,
  });
  if (run.error) throw run.error;
  if (run.status !== 0) return { stderr: run.stderr || `err: d2 exited with code ${run.status}`, sourceStartLine };
  const svg = postProcessSvg(run.stdout, { fonts });
  if (/<(?:script|image|img|iframe|object|embed)\b|(?:href|src)\s*=\s*['"](?!#)|@import\b/i.test(svg)) return { stderr: blocked };
  return { svg, hits: parseHits(svg), stderr: run.stderr, sourceStartLine };
}

function optionalFile(path) {
  try { return readFileSync(path, 'utf8'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function readPlan(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('The plan must be a regular file.');
    return utf8.decode(readFileSync(fd));
  } finally { closeSync(fd); }
}

function atomicWrite(path, text) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

function reject(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const controls = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

function commentTarget(plan, target) {
  if (!record(target)) reject('A comment needs a target.');
  const n = Object.keys(target).length;
  if (!n) return {};
  if (n === 1 && plan.steps.some(s => s.id === target.step)) return target;
  if (n === 1 && plan.decisions.some(d => d.id === target.decision)) return target;
  const view = plan.views.find(v => v.id === target.view);
  if (view && n === 1) return target;
  const region = view?.hits?.regions.find(r => r.id === target.object);
  if (target.label != null && typeof target.label !== 'string') reject('Invalid object label.');
  if (!region || n !== (Object.hasOwn(target, 'label') ? 3 : 2)) reject('This comment target is not in the current plan.');
  return { view: view.id, object: region.id, label: region.label };
}

function validate(plan, body, hash) {
  if (!record(body) || Object.keys(body).length !== 3 || typeof body.hash !== 'string' ||
      !record(body.chosen) || !Array.isArray(body.comments)) reject('Expected hash, chosen and comments.');
  if (body.hash !== hash) reject('The plan changed. Review the latest version before continuing.', 409);
  for (const [id, index] of Object.entries(body.chosen)) {
    const decision = plan.decisions.find(d => d.id === id);
    if (!Number.isInteger(index) || !decision?.options[index]) reject('Invalid decision or option.');
  }
  const ids = new Set();
  const comments = body.comments.map(c => {
    if (!record(c) || Object.keys(c).some(k => !['id', 'at', 'target', 'text'].includes(k)) ||
        typeof c.text !== 'string' || !c.text.trim() || controls.test(c.text)) reject('Invalid comment.');
    const { id = randomUUID(), at = Date.now() } = c;
    if (typeof id !== 'string' || !id || ids.has(id) || !Number.isSafeInteger(at)) reject('Invalid comment ID or time.');
    ids.add(id);
    return { id, at, target: commentTarget(plan, c.target), text: c.text.trim() };
  });
  return { chosen: body.chosen, comments };
}

export function openPlan(file, stateDir) {
  const statePath = join(stateDir, 'state.json');
  const snapshots = join(stateDir, 'snapshots');
  const versionPath = v => join(snapshots, `v${v}.md`);
  const review = join(dirname(file), 'review.md');
  if (file === review) throw new Error('The plan cannot also be its own review.md.');
  const planPath = planPathForAgent(file, basename(dirname(file)) === '.architect' ? dirname(dirname(file)) : process.cwd());
  mkdirSync(snapshots, { recursive: true, mode: 0o700 });
  let session = parseSession(optionalFile(statePath));
  let text, hash = null, error = null, plan = null, diff = null;
  let renders = new Map();

  function save(next) {
    atomicWrite(statePath, JSON.stringify(next) + '\n');
    session = next;
  }

  function load(source) {
    const model = parsePlan(source);
    const digest = createHash('sha256').update(source).digest('hex');
    // Retain only sources used in this revision and its last sent comparison.
    const used = new Map();
    function diagram(view) {
      const result = used.get(view.source) ?? renders.get(view.source) ?? render(view.source);
      used.set(view.source, result);
      return result;
    }
    const facts = {}, afterHits = {};
    for (const view of model.views) {
      const result = view.d2BlockCount ? diagram(view) : null;
      view.hits = result?.hits ?? null;
      view.src = result?.svg ? `${view.id}.svg?h=${digest}` : null;
      if (!result) continue;
      const diagnostics = parseD2Output(result.stderr, { sourceStartLine: result.sourceStartLine, planLine: view.sourceLine });
      facts[view.id] = { diagnostics, hits: view.hits };
      if (view.hits) afterHits[view.id] = view.hits;
    }
    model.issues = lintPlan(model, facts);
    const invalid = model.issues.find(i => i.rule === 'title' || i.rule === 'missing-section');
    if (invalid) {
      text = source;
      hash = plan = diff = null;
      error = invalid.message;
      return;
    }
    const next = pruneDraft(bumpVersion(session, digest), model);
    const base = baseVersion(next);
    const prior = base === null ? null : optionalFile(versionPath(base));
    diff = null;
    if (prior) {
      const before = parsePlan(prior);
      const beforeHits = {};
      before.views.forEach((v, i) => {
        if (v.d2BlockCount && afterHits[v.id] && v.source !== model.views[i].source) beforeHits[v.id] = diagram(v).hits;
      });
      diff = diffPlans(before, model, { beforeHits, afterHits });
      for (const view of diff.views) {
        view.banner = viewBanner(view, base);
        view.marks = Object.fromEntries(objectChangeMap(view));
      }
    }
    if (next !== session) save(next);
    renders = used;
    plan = model;
    text = source;
    hash = digest;
    error = null;
  }

  function refresh() {
    try {
      const source = readPlan(file);
      if (source !== text) load(source);
    } catch (e) {
      text = undefined;
      hash = plan = diff = null;
      error = e.code === 'ENOENT' && e.path === file ? `No plan at ${file}. Save the plan to continue.` : e.message;
    }
    return { hash, error, version: session.version, sentAt: session.sent?.at ?? null };
  }

  function pending(body) {
    refresh();
    if (!plan) reject(error, 409);
    return { ...session, ...validate(plan, body, hash) };
  }

  function preview(body) {
    const next = pending(body);
    const action = primaryAction({ plan, ...next });
    const state = sendState(next, action);
    if (!state.enabled) reject(state.label, 409);
    const approval = action.kind === 'approve';
    const compose = approval ? composeApproval : composeReview;
    const message = compose({ plan, planPath, ...next });
    if (controls.test(message)) reject('The review contains unsafe terminal control characters.');
    return { next, approval, message };
  }

  function send(body, deliver) {
    const { next, approval, message } = preview(body);
    save(next);
    atomicWrite(versionPath(next.version), text);
    atomicWrite(review, message);
    if (readPlan(file) !== text) reject('The plan changed. Review the latest version before sending.', 409);
    const delivered = deliver(message);
    if (typeof delivered !== 'boolean') throw new Error('Delivery did not confirm the outcome.');
    save(recordSend(next, {
      kind: approval ? 'approval' : 'review', hash, terminal: delivered ? 'agent' : null,
      decisions: Object.keys(next.chosen).length, comments: next.comments.length,
    }));
    diff = null;
    return { ok: true, delivered };
  }

  return {
    refresh,
    snapshot() { refresh(); return { plan, planPath, session, hash, diff, error }; },
    svg(id, revision) {
      refresh();
      const view = plan?.views.find(v => v.id === id);
      return revision === hash && view?.src ? renders.get(view.source).svg : null;
    },
    preview(body) {
      const { approval, message } = preview(body);
      return { approval, message };
    },
    draft(body) { save(pending(body)); return { ok: true }; },
    send,
  };
}
