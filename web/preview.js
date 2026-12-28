'use strict';
const $ = selector => document.querySelector(selector);
const query = new URLSearchParams(location.search);
const live = query.get('live') === '1';
const example = query.get('plan') === 'demo' ? 'demo' : 'orders';
const storageKey = `architect:${example}:v2`;
let state, plan, chosen, comments, positions;
let stale = live, sending = false, dirty = false, writes = Promise.resolve();
const review = $('#review'), editor = $('#editor'), input = $('textarea');
const canvas = $('#canvas');
const stage = $('#stage');
const map = $('#map');
let index = 0, selectedStep, layout, drag, hover, editing;
let errors = 0, missingTargets = false, editingNote;
const regions = new Map();
const view = () => plan.views[index];
const changes = v => state.diff?.views.find(d => d.id === v.id);
const button = (parent, className, label, action) => {
  const b = document.createElement('button');
  b.className = className;
  b.textContent = label;
  b.onclick = action;
  parent.append(b);
  return b;
};
function span(text, className) {
  const s = document.createElement('span');
  s.className = className;
  s.textContent = text;
  return s;
}
function targetName(t) {
  if (t.decision) return t.decision;
  if (t.step != null) return `Step ${t.step}`;
  if (!t.view) return 'The plan';
  return `${t.view} · ${t.label || t.object || 'whole view'}`;
}
function missingTarget(t) {
  if (t.decision) return !plan.decisions.some(d=>d.id===t.decision);
  if (t.step!=null) return !plan.steps.some(s=>s.id===t.step);
  if (!t.view) return false;
  const v = plan.views.find(v=>v.id===t.view);
  return !v || (t.object && !v.hits?.regions.some(r=>r.id===t.object));
}
function noteIndex(target) {
  return comments.findIndex(({target:t}) => t.view === target.view && t.object === target.object && t.step === target.step && t.decision === target.decision);
}
function regionTarget(r) {
  return {view:view().id, object:r.id, label:r.label || r.id};
}
function buildRegions(marks = {}) {
  $('#regions').replaceChildren();
  regions.clear();
  for (const r of view().hits.regions) {
    if (r.kind === 'lifeline') continue;
    const el = button($('#regions'), 'region', '', e => editNote(regionTarget(r), e));
    el.setAttribute('aria-label', `Comment on ${r.label || r.id}`);
    const change = marks[r.id];
    if (change === 'new' || change === 'changed') {
      el.dataset.change = change;
      el.append(span(change, 'tag'));
    }
    el.onfocus = () => {
      const pos = positions[index];
      const b = Architect.toDisplay(r.labelBox || r.box, view().hits.viewBox, layout.image.w);
      pos.pan = {x:(layout.frame.w-b.w)/2-b.x, y:(layout.frame.h-b.h)/2-b.y};
      paint();
    };
    regions.set(r.id, el);
  }
  updatePins();
}
function updatePins() {
  for (const [id,el] of regions) {
    const i = noteIndex({view:view().id,object:id});
    el.querySelector('.pin')?.remove();
    if (i >= 0) el.append(span(i+1, 'pin'));
    el.classList.toggle('touched', !!selectedStep?.touches.includes(id));
  }
}
function place(el, x, y, w, h) {
  el.style.transform = `translate(${x}px,${y}px)`;
  el.style.width = `${w}px`;
  el.style.height = `${h}px`;
}
function paint() {
  if (stage.hidden || !plan) return;
  const hits = view().hits;
  const width = stage.clientWidth;
  const maxHeight = Math.max(300, $('main').clientHeight * .74);
  const pos = positions[index];
  const params = {width, maxHeight:innerWidth <= 690 ? innerHeight*.57 : maxHeight, fontSize:hits.fontSize};
  layout = Architect.layoutDiagram(hits.viewBox, {...params,...pos});
  if (pos.zoom < layout.minZoom) {
    pos.zoom = layout.minZoom;
    layout = Architect.layoutDiagram(hits.viewBox, {...params,...pos});
  }
  const {image, frame, more, overflow} = layout;
  stage.style.height = `${frame.h+2}px`;
  place(map,image.x,image.y,image.w,image.h);
  for (const r of hits.regions) {
    if (!regions.has(r.id)) continue;
    const b = Architect.toDisplay(r.labelBox || r.box, hits.viewBox, image.w);
    place(regions.get(r.id), image.x+b.x-3, image.y+b.y-3, b.w+6, b.h+6);
  }
  $('#scale').textContent = `${Math.round(layout.scale*100)}%`;
  $('#minus').disabled = pos.zoom <= layout.minZoom+.001;
  $('#plus').disabled = pos.zoom >= 6;
  const hint = $('#more');
  hint.hidden = !overflow.x && !overflow.y;
  hint.textContent = (overflow.y ? 'Scroll or drag for more' : 'Drag or shift-scroll for more') + (more.right?'  →':more.bottom?'  ↓':more.left?'  ←':'  ↑');
  canvas.classList.toggle('pan', !hint.hidden);
  canvas.style.maskImage = ['left','right','top','bottom'].filter(side=>more[side]).map(side=>`linear-gradient(to ${side},black calc(100% - 42px),#0003)`).join(',');
  canvas.style.maskComposite = 'intersect';
}
function zoom(factor, point) {
  if (stage.hidden) return;
  const {image,frame,minZoom} = layout;
  positions[index] = factor ? Architect.zoomAt({zoom:positions[index].zoom,pan:image}, factor, point || {x:frame.w/2,y:frame.h/2}, {min:minZoom}) : {zoom:1,pan:{x:0,y:0}};
  paint();
}
const point = e => {
  const rect = canvas.getBoundingClientRect();
  return {x:e.clientX-rect.left,y:e.clientY-rect.top};
};
function hit(e) {
  const p = point(e), img = layout.image;
  return Architect.hitAt(view().hits,{x:p.x-img.x,y:p.y-img.y},img.w);
}
function highlight(r) {
  hover?.classList.remove('active');
  hover = regions.get(r?.id);
  hover?.classList.add('active');
  canvas.classList.toggle('over',!!hover);
}
canvas.onpointerdown = e => {
  if (e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  drag = {x:e.clientX,y:e.clientY,origin:layout.image,region:hit(e)};
};
canvas.onpointermove = e => {
  if (!drag) return highlight(hit(e));
  const x = e.clientX-drag.x, y = e.clientY-drag.y;
  if (!drag.moved && Math.hypot(x,y) < 4) return;
  drag.moved = true;
  canvas.classList.add('drag');
  highlight(null);
  positions[index].pan = {x:drag.origin.x+x,y:drag.origin.y+y};
  paint();
};
canvas.onpointerleave = () => highlight(null);
canvas.onpointercancel = () => {drag=null; canvas.classList.remove('drag')};
canvas.onpointerup = e => {
  if (drag?.region && !drag.moved) editNote(regionTarget(drag.region), e);
  canvas.onpointercancel();
};
canvas.onwheel = e => {
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    zoom(Math.exp(-e.deltaY/240),point(e));
    return;
  }
  const {image,overflow} = layout;
  if (!overflow.y && !(overflow.x && (e.shiftKey || e.deltaX))) return;
  positions[index].pan = {x:image.x-(e.deltaX || (e.shiftKey?e.deltaY:0)),y:image.y-(e.shiftKey?0:e.deltaY)};
  paint();
  if (image.x!==layout.image.x || image.y!==layout.image.y) e.preventDefault();
};
$('#minus').onclick = () => zoom(1/1.4);
$('#plus').onclick = () => zoom(1.4);
$('#scale').onclick = () => zoom(0);
window.onresize = paint;

function diagramError(text) {
  stage.hidden = $('.legend').hidden = true;
  $('#diagramError').textContent = text;
  $('#diagramError').hidden = false;
  $('#regions').replaceChildren();
  regions.clear();
}
map.onerror = () => diagramError('Could not load this diagram. Reload the plan to try again.');
function show(i) {
  if (!plan.views[i]) return;
  canvas.onpointercancel();
  highlight(null);
  index = i;
  const v = view();
  $('#position').textContent = `${v.kind}  ·  View ${i+1} of ${plan.views.length}`;
  $('h1').textContent = v.title || v.heading;
  const diff = changes(v);
  const banner = $('#banner');
  banner.hidden = !diff?.banner;
  banner.textContent = diff?.banner || '';
  const removed = diff?.objects?.removed;
  if (removed?.length) banner.append(span('removed: ' + removed.map(r=>r.label || r.id).join(', '),''));
  $('#intro').textContent = v.prose.replaceAll('`','');
  $('#mobile').selectedIndex = i;
  [...$('nav').children].forEach((el,n)=>el.setAttribute('aria-current',n===i));
  $('#prev').disabled = !i;
  $('#next').disabled = i===plan.views.length-1;
  $('article').scrollTop = 0;
  if (!v.hits || (live && !v.src)) {
    const reasons = plan.issues.filter(issue => issue.where===v.id && issue.severity==='error');
    return diagramError(reasons.map(issue=>issue.message).join('\n') || 'No diagram available for this view.');
  }
  stage.hidden = $('.legend').hidden = false;
  $('#diagramError').hidden = true;
  map.src = live ? v.src : `${example}${v.id}.svg`;
  map.alt = v.title || v.heading;
  buildRegions(diff?.marks);
  paint();
}
function render(snapshot) {
  const {session, origin, planPath, pathLabel} = snapshot;
  plan = snapshot.plan;
  ({chosen, comments} = session);
  state = {plan, chosen, comments, version:session.version, sent:session.sent, planPath, origin, hash:snapshot.hash, diff:snapshot.diff};
  $('#opening').hidden = $('#waiting').hidden = true;
  $('main').hidden = $('#bottom').hidden = false;
  $('main').inert = false;
  $('#version').textContent = `v${session.version}`;
  $('#since').textContent = session.sent && session.version>session.sent.version ? `since v${session.sent.version}` : '';
  $('#title').textContent = plan.title ?? 'Untitled plan';
  document.title = `Architect · ${$('#title').textContent}`;
  $('#goal').textContent = plan.goal;
  $('#viewCount').textContent = plan.views.length;
  if (live) {
    $('#path').textContent = pathLabel;
    $('#path').title = planPath;
    $('#target').textContent = $('#target').title = origin.label;
    $('#target').classList.toggle('linked',origin.agent);
    $('#preview').title = origin.agent ? `Preview before sending to ${origin.label}` : 'Preview before saving to .architect/review.md';
    $('#download').classList.remove('primary');
    $('#send').hidden = false;
  }
  $('nav').replaceChildren();
  $('#mobile').replaceChildren();
  positions = plan.views.map(() => ({zoom:1, pan:{x:0,y:0}}));
  plan.views.forEach((v,i)=>{
    const b = button($('nav'),'',v.title || v.heading,()=>show(i));
    const kind = document.createElement('strong');
    kind.textContent = v.kind;
    const diff = changes(v);
    if (diff?.banner) kind.dataset.change = diff.status;
    b.prepend(kind);
    $('#mobile').add(new Option(v.kind));
  });
  $('.tools').hidden = $('#mobile').hidden = !plan.views.length;
  if (plan.views.length) show(Math.min(index,plan.views.length-1));
  else {
    $('h1').textContent = 'Nothing to show yet';
    $('#intro').textContent = '';
    $('#banner').hidden = true;
    diagramError('This plan has no views. See the checks below.');
  }
  selectedStep = null;
  $('#decisions').replaceChildren();
  $('#count').parentElement.hidden = $('#decisions').hidden = !plan.decisions.length;
  plan.decisions.forEach(decisionCard);
  $('#steps').replaceChildren();
  $('#stepCount').textContent = plan.steps.length;
  plan.steps.forEach(stepRow);
  $('#riskCount').textContent = plan.risks.length;
  $('#riskCount').parentElement.hidden = !plan.risks.length;
  $('ul').replaceChildren();
  for (const risk of plan.risks) {
    const li = document.createElement('li');
    li.textContent = risk.text;
    $('ul').append(li);
  }
  showChecks(plan.issues || []);
  refresh(false);
}
$('#mobile').onchange = e=>show(e.target.selectedIndex);
$('#prev').onclick = ()=>show(index-1);
$('#next').onclick = ()=>show(index+1);
$('#comment').onclick = e=>editNote({view:view().id}, e);

function decisionCard(d) {
  const card = document.createElement('section');
  card.className = 'decision';
  const question = button(card,'question',d.question,e=>editNote({decision:d.id},e));
  question.prepend(span(d.id,'pill'));
  d.options.forEach((option,i)=>{
    const b = button(card,'option','',()=>{
      if (chosen[d.id] === i) delete chosen[d.id]; else chosen[d.id]=i;
      refresh();
    });
    b.dataset.id=d.id;
    b.dataset.option=i;
    b.append(span(option.text,''));
    if (option.recommended) b.append(span('recommended','pill'));
  });
  if (d.context) {
    const p = document.createElement('p');
    p.textContent=d.context;
    card.append(p);
  }
  $('#decisions').append(card);
}
function refresh(changed = true) {
  $('#count').textContent = `${Object.keys(chosen).length} of ${plan.decisions.length}`;
  document.querySelectorAll('.option').forEach(b=>b.setAttribute('aria-pressed',chosen[b.dataset.id]===Number(b.dataset.option)));
  $('#total').textContent = comments.length || '';
  const list = $('#comments');
  list.replaceChildren();
  missingTargets = false;
  if (!comments.length) {
    const help = document.createElement('p');
    help.textContent = 'Click a box, an arrow or a decision to leave a comment; steps have a Comment button.';
    list.append(help);
  }
  comments.forEach(({text,target},i)=>{
    const card = document.createElement('div');
    card.className = 'note';
    const b = button(card,'',text,e=>editNote(target,e,comments[i]));
    const head = span(targetName(target),'row');
    head.prepend(span(i+1,'pin'));
    if (live && missingTarget(target)) {
      missingTargets = true;
      head.append(span('Target missing','pill'));
    }
    b.prepend(head);
    const remove = button(card,'','',()=>{comments.splice(i,1);refresh()});
    const icon = new Image();
    icon.src = 'icons/close.svg';
    icon.alt = 'Delete comment';
    remove.append(icon);
    list.append(card);
  });
  const action = Architect.primaryAction(state);
  const approval = action.kind === 'approve';
  const settled = approval && state.sent?.version === state.version;
  let label = action.label;
  if (settled) {
    const kind = state.sent.kind === 'approval' ? 'Approval' : 'Review';
    label = `${kind} of v${state.version} ${state.sent.terminal ? 'sent' : 'saved'}`;
  } else if (live && !state.origin.agent && !approval) label = label.replace('Send review','Save review');
  $('#preview span').textContent = label;
  $('#preview img').src = `icons/${approval?'check':'send'}.svg`;
  $('#preview img').hidden = settled;
  $('#preview').disabled = !!settled || stale || missingTargets;
  if (missingTargets && !stale) notice('A comment target is missing. Open that comment to move it to the plan or delete it.',true);
  updatePins();
  if (!changed) return;
  if (live) saveDraft();
  else {
    try {localStorage.setItem(storageKey,JSON.stringify({chosen,comments}))} catch { /* Keep this draft in memory. */ }
  }
}
function stepRow(step) {
  const row = button($('#steps'),'step',step.title,()=>{
    selectedStep = selectedStep===step ? null : step;
    document.querySelectorAll('.step').forEach(el=>{
      const active = selectedStep && el===row;
      el.setAttribute('aria-pressed',!!active);
      el.nextElementSibling.hidden=!active;
    });
    updatePins();
  });
  row.prepend(span(step.id,'number'));
  if (step.pr) row.append(span(`PR ${step.pr}`,'pill'));
  const detail = document.createElement('div');
  detail.hidden=true;
  detail.className='detail';
  detail.textContent=step.detail || (step.depends.length?`Depends on: ${step.depends.join(', ')}`:'');
  button(detail,'','Comment on step',e=>editNote({step:step.id},e));
  $('#steps').append(detail);
}
function editorStatus(changed) {
  const missing = missingTarget(editing);
  $('#editor .feedback').textContent = missing ? 'This target is missing. Save this comment on the whole plan instead?'
    : changed ? 'The plan changed. Check this comment before saving.' : '';
  $('#save').textContent = missing ? 'Save on plan' : 'Save comment';
  $('#remove').hidden = !editingNote;
}
function editNote(target,e,note=comments[noteIndex(target)]) {
  editing=target;
  editingNote=note;
  editorStatus(false);
  $('#subject').textContent=targetName(target);
  input.value=note?.text || '';
  $('#save').disabled=!input.value.trim();
  editor.showModal();
  const near = e.clientX || e.clientY;
  editor.style.margin=near?'0':'auto';
  editor.style.left=near?`${Math.max(8,Math.min(e.clientX+8,innerWidth-editor.offsetWidth-8))}px`:'';
  editor.style.top=near?`${Math.max(8,Math.min(e.clientY+8,innerHeight-editor.offsetHeight-8))}px`:'';
  input.focus();
}
input.oninput=()=>$('#save').disabled=!input.value.trim();
input.onkeydown=e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter')$('form').requestSubmit()};
$('#cancel').onclick=()=>editor.close();
$('#remove').onclick=()=>{
  const i=comments.indexOf(editingNote);
  if (i>=0) comments.splice(i,1);
  editor.close();
  refresh();
};
$('form').onsubmit=e=>{
  e.preventDefault();
  const text=input.value.trim();
  if (!text) return;
  const target = missingTarget(editing) ? {} : editing;
  if (editingNote) Object.assign(editingNote,{target,text});
  else comments.push(live ? {id:crypto.randomUUID(),target,text} : {target,text});
  editor.close();
  refresh();
};
$('#preview').onclick=()=>{
  const approval=Architect.primaryAction(state).kind==='approve';
  $('pre').textContent=approval?Architect.composeApproval(state):Architect.composeReview(state);
  if (live) {
    const {agent,label} = state.origin;
    $('#review h2').textContent = approval ? 'Approve plan' : 'Review preview';
    $('#destination').textContent = agent ? `Send to ${label} and save .architect/review.md.` : `${label}. Save to .architect/review.md only.`;
    $('#warning').hidden = !errors;
    $('#warning').textContent = `Checks found ${errors} ${errors===1?'error':'errors'}.` + (approval ? ' Approve anyway?' : '');
    $('#review .feedback').textContent = '';
    $('#send').textContent = agent ? (approval ? 'Approve and send' : 'Send review') : (approval ? 'Save approval' : 'Save review');
    $('#send').disabled = false;
  }
  review.showModal();
};
$('#close').onclick=()=>review.close();
$('#download').onclick=()=>{
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([$('pre').textContent],{type:'text/markdown'}));
  link.download='review.md';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
};
document.addEventListener('keydown',e=>{
  if (!plan || $('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey || e.target.matches('select')) return;
  if (['j',']','ArrowDown'].includes(e.key)) {e.preventDefault();show(index+1)}
  if (['k','[','ArrowUp'].includes(e.key)) {e.preventDefault();show(index-1)}
  if (['=','+'].includes(e.key)) zoom(1.4);
  if (e.key==='-') zoom(1/1.4);
  if (e.key==='0') zoom(0);
  if (e.key==='Escape') $('.step[aria-pressed=true]')?.click();
});

function toggleIssues(open) {
  $('#issues').hidden = !open;
  $('#checks').setAttribute('aria-expanded', open);
  paint();
}
$('#checks').onclick = () => toggleIssues($('#issues').hidden);
$('#hideIssues').onclick = () => toggleIssues(false);
function showChecks(issues) {
  errors = issues.filter(i=>i.severity==='error').length;
  const warnings = issues.length-errors;
  $('#checks').disabled = !issues.length;
  $('#checks img').hidden = !!issues.length;
  $('#checks').className = errors ? 'row error' : warnings ? 'row warn' : 'row';
  if (!issues.length && !$('#issues').hidden) toggleIssues(false);
  $('#checks span').textContent = !issues.length ? 'Checks pass'
    : `${errors} ${errors===1?'error':'errors'}, ${warnings} ${warnings===1?'warning':'warnings'}`;
  $('#findings').replaceChildren();
  for (const issue of issues) {
    const row = document.createElement('div');
    row.className = 'row';
    const loc = [issue.where, issue.line && `line ${issue.line}`].filter(Boolean).join(' · ');
    row.append(span(issue.severity==='error'?'error':'warning', `pill ${issue.severity}`), `${loc}: ${issue.message}`);
    $('#findings').append(row);
  }
}

function notice(text, error = false, retry = false) {
  $('#notice').hidden = !text;
  $('#notice').classList.toggle('error',error);
  $('#notice span').textContent = text;
  $('#retry').hidden = !retry;
}
function block(message) {
  stale = true;
  $('#preview').disabled = $('#send').disabled = true;
  if (!plan) $('#opening').textContent = message;
  else notice(message,true);
  if (review.open) $('#review .feedback').textContent = message;
}
async function request(route, body) {
  const response = await fetch(`./${route}`,body ? {
    method:'POST', headers:{'Content-Type':'application/json'}, body
  } : {cache:'no-store'});
  const data = await response.json();
  if (!response.ok || data.error) {
    if (response.status===409) block(data.error);
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}
const payload = () => JSON.stringify({hash:state.hash,chosen,comments});
function saveDraft() {
  dirty = true;
  if (!stale && !missingTargets) notice('');
  // Only the latest queued draft matters, but never let it overtake an in-flight write.
  const pending = writes = writes.then(async()=>{
    if (writes!==pending || stale || missingTargets) return;
    try {
      await request('draft',payload());
      if (writes===pending) dirty = false;
    } catch (e) {
      if (writes===pending && !stale) notice(`Draft not saved: ${e.message}`,true,true);
    }
  });
}
$('#retry').onclick = saveDraft;

async function reload() {
  block('Updating the plan…');
  await writes;
  const snapshot = await request('snapshot');
  if (snapshot.waiting) {
    if (plan) return block('Waiting for the plan to be saved again. Your draft is still here.');
    $('#opening').hidden = true;
    $('#waiting code').textContent = snapshot.waiting;
    $('#waiting').hidden = false;
    return;
  }
  if (dirty) {
    // Keep unsaved work, never carry an answer to a different option at the same index.
    const next = snapshot.plan.decisions;
    for (const [id,i] of Object.entries(chosen)) {
      const old = plan.decisions.find(d=>d.id===id);
      const decision = next.find(d=>d.id===id);
      if (!decision || old.question!==decision.question || old.options[i]?.text!==decision.options[i]?.text) delete chosen[id];
    }
    Object.assign(snapshot.session,{chosen,comments});
  }
  if (review.open) $('#review .feedback').textContent = 'The plan changed. Close this preview and review the latest version.';
  stale = false;
  notice('');
  render(snapshot);
  if (editor.open) {
    if (editingNote) editingNote = comments.find(c=>c===editingNote || (editingNote.id && c.id===editingNote.id));
    editorStatus(true);
  }
  if (dirty) saveDraft();
}
async function poll() {
  try {
    if (sending) return;
    if (!stale) {
      const current = state;
      const rev = await request('revision');
      if (sending || state!==current) return;
      if (!stale && rev.to===state.origin.to && rev.hash===state.hash && rev.version===state.version && rev.sentAt===(state.sent?.at ?? null)) return;
    }
    await reload();
  } catch (e) {
    if (!sending) block(`${e.message} Checking again shortly.`);
  } finally {
    setTimeout(poll,1500);
  }
}
review.oncancel = e=>{if (sending) e.preventDefault()};
$('#send').onclick = async()=>{
  if (stale || sending || !review.open) return;
  sending = $('#close').disabled = $('#send').disabled = true;
  $('#review .feedback').textContent = state.origin.agent ? 'Sending…' : 'Saving…';
  try {
    await writes;
    if (stale) return;
    const {delivered} = await request(`send?to=${encodeURIComponent(state.origin.to)}`,payload());
    dirty = false;
    $('main').inert = true;
    review.close();
    const summary = delivered ? `Sent to ${state.origin.label}.` : 'Saved to .architect/review.md. Nothing sent.';
    await reload();
    notice(summary);
  } catch (e) {
    if (review.open) $('#review .feedback').textContent = e.message;
    else block(e.message);
  } finally {
    sending = $('#close').disabled = false;
    $('#send').disabled = stale;
  }
};

if (live) {
  window.addEventListener('beforeunload',e=>{
    if (dirty || sending || (editor.open && input.value!==(editingNote?.text || ''))) {
      e.preventDefault();
      e.returnValue = true;
    }
  });
  poll();
} else {
  const gallery = example==='orders';
  let draft = gallery ? {
    chosen: {D1: 0},
    comments: [{target: {view:'V1', object:'backend.worker', label:'Export worker'}, text:'What if this crashes halfway? Show the retry path.'}]
  } : {chosen:{}, comments:[]};
  try {draft = JSON.parse(localStorage.getItem(storageKey)) || draft} catch { /* Embedded browsers can block storage. */ }
  $('#path').textContent = `${gallery?'orders-api':'async-export'} · .architect/plan.md`;
  $('#path').href = gallery?'?plan=demo':'?plan=orders';
  render({plan:plans[example],session:{...draft,version:1}});
}
