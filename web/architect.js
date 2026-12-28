/*! MIT License

Copyright (c) 2026 Jordy van Vorselen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
 */
(() => {

  // .config/herdr-app/mods/architect/core/viewport.js
  var MIN_ZOOM = 1;
  var MAX_ZOOM = 6;
  var MIN_TEXT_PX = 11;
  function fitScale(viewBox, { width, maxHeight, maxUpscale = 1 }) {
    if (!viewBox || !(viewBox.w > 0) || !(viewBox.h > 0) || !(width > 0))
      return 1;
    return Math.min(width / viewBox.w, maxHeight > 0 ? maxHeight / viewBox.h : Infinity, maxUpscale);
  }
  function readableScale(fontSize, minTextPx = MIN_TEXT_PX) {
    return minTextPx / (fontSize > 0 ? fontSize : 16);
  }
  function startScale(viewBox, { width, maxHeight, maxUpscale = 1, fontSize = 16, minTextPx = MIN_TEXT_PX }) {
    const fit = fitScale(viewBox, { width, maxHeight, maxUpscale });
    return Math.max(fit, Math.min(readableScale(fontSize, minTextPx), maxUpscale));
  }
  function layoutDiagram(viewBox, { width, maxHeight, zoom = 1, pan = { x: 0, y: 0 }, maxUpscale, fontSize, minTextPx }) {
    const fit = fitScale(viewBox, { width, maxHeight, maxUpscale });
    const start = startScale(viewBox, { width, maxHeight, maxUpscale, fontSize, minTextPx });
    const scale = start * zoom;
    const w = viewBox.w * scale, h = viewBox.h * scale;
    const frame = { w: width, h: Math.min(h, Math.max(maxHeight, viewBox.h * fit)) };
    const at = clampPan(pan, { w, h }, frame);
    const image = { x: at.x, y: at.y, w, h };
    const e = 0.5;
    return {
      scale,
      fit,
      start,
      minZoom: fit / start,
      frame,
      image,
      overflow: { x: w > frame.w + e, y: h > frame.h + e },
      more: { left: at.x < -e, right: at.x + w > frame.w + e, top: at.y < -e, bottom: at.y + h > frame.h + e }
    };
  }
  function clampPan(pan, image, frame) {
    const axis = (p, size, room) => size <= room ? (room - size) / 2 : Math.min(0, Math.max(room - size, p));
    return { x: axis(pan.x, image.w, frame.w), y: axis(pan.y, image.h, frame.h) };
  }
  function zoomAt({ zoom, pan }, factor, point, { min = MIN_ZOOM, max = MAX_ZOOM } = {}) {
    const next = Math.max(Math.min(min, zoom), Math.min(max, zoom * factor));
    const k = next / zoom;
    const p = point ?? { x: 0, y: 0 };
    return { zoom: next, pan: { x: p.x - (p.x - pan.x) * k, y: p.y - (p.y - pan.y) * k } };
  }

  // .config/herdr-app/mods/architect/core/hits.js
  var CONNECTION_ID = /(^|\.)\(.*(->|<-|--|<->).*\)\[\d+\]$/;
  function isConnectionId(id) {
    return CONNECTION_ID.test(id);
  }
  function connectionEnds(id) {
    const m = /^(?:(.*)\.)?\((.*?) (->|<-|--|<->) (.*?)\)\[(\d+)\]$/.exec(id);
    if (!m)
      return null;
    const scope = m[1] ? m[1] + "." : "";
    return { from: scope + m[2], to: m[4] ? scope + m[4] : null, arrow: m[3], index: +m[5] };
  }
  function toDisplay(box, viewBox, displayWidth) {
    const s = displayWidth / viewBox.w;
    return { x: (box.x - viewBox.x) * s, y: (box.y - viewBox.y) * s, w: box.w * s, h: box.h * s };
  }
  function hitAt(hits, point, displayWidth) {
    const s = displayWidth / hits.viewBox.w;
    const p = { x: point.x / s + hits.viewBox.x, y: point.y / s + hits.viewBox.y };
    const inside = (b) => b && p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
    const label = hits.regions.find((r) => r.kind === "connection" && inside(r.labelBox));
    if (label)
      return label;
    const shapes = hits.regions.filter((r) => r.kind === "shape" && inside(r.box)).sort((a, b) => a.box.w * a.box.h - b.box.w * b.box.h);
    if (shapes.length)
      return shapes[0];
    return hits.regions.find((r) => r.kind === "connection" && inside(r.box)) ?? null;
  }

  // .config/herdr-app/mods/architect/core/review.js
  function describeTarget(plan, target = {}) {
    if (target.step != null) {
      const step = plan.steps.find((s) => s.id === Number(target.step));
      return step ? `step ${step.id} "${step.title}"` : `step ${target.step}`;
    }
    if (target.decision) {
      const d = plan.decisions.find((x) => x.id === target.decision);
      return d ? `${d.id} "${d.question}"` : target.decision;
    }
    if (target.view) {
      const v = plan.views.find((x) => x.id === target.view);
      const viewText = v ? `${v.id} "${v.kind}: ${v.title}"` : target.view;
      if (!target.object)
        return viewText;
      const label = target.label ? ` "${target.label}"` : "";
      if (isConnectionId(target.object)) {
        const ends = connectionEnds(target.object);
        const arrow = ends ? `${ends.from} ${ends.arrow} ${ends.to}` : target.object;
        return `${viewText}, arrow \`${arrow}\`${label}`;
      }
      return `${viewText}, node \`${target.object}\`${label}`;
    }
    return "the plan as a whole";
  }
  function quote(text) {
    return String(text).trim().split(`
`).map((l) => l ? "> " + l : ">").join(`
`);
  }
  function answeredDecisions(plan, chosen = {}) {
    return plan.decisions.filter((d) => Number.isInteger(chosen[d.id]) && d.options[chosen[d.id]]).map((d) => ({ decision: d, option: d.options[chosen[d.id]], index: chosen[d.id] }));
  }
  function composeReview({ plan, version, chosen = {}, comments = [], planPath = ".architect/plan.md" }) {
    const answers = answeredDecisions(plan, chosen);
    const unanswered = plan.decisions.filter((d) => !answers.some((a) => a.decision === d));
    const notes = comments.filter((c) => String(c.text ?? "").trim());
    const out = [`# Review of "${plan.title ?? "Untitled plan"}" (v${version})`, ""];
    out.push(`The person reviewed v${version} of ${planPath}: ${answers.length} of ${plan.decisions.length} decisions answered, ${notes.length} ${notes.length === 1 ? "comment" : "comments"}.`);
    if (answers.length || unanswered.length) {
      out.push("", "## Decisions", "");
      for (const { decision, option } of answers) {
        const recommended = decision.options.find((o) => o.recommended);
        const note = option.recommended ? " (your recommendation)" : recommended ? ` (instead of your recommendation: ${recommended.text})` : "";
        out.push(`- ${decision.id} ${decision.question} **${option.text}**${note}`);
      }
      for (const d of unanswered)
        out.push(`- ${d.id} ${d.question} Not answered yet: keep it open.`);
    }
    if (notes.length) {
      out.push("", "## Comments");
      notes.forEach((c, i) => {
        out.push("", `${i + 1}. On ${describeTarget(plan, c.target)}:`, "", quote(c.text));
      });
    }
    out.push("", "## What to do", "", `Revise ${planPath} to settle the decisions and address every comment, then run \`architect check\` and fix what it reports. Keep the view, step and decision ids stable where their meaning did not change.`);
    return out.join(`
`) + `
`;
  }
  function composeApproval({ plan, version, planPath = ".architect/plan.md" }) {
    return `Plan "${plan.title ?? "Untitled plan"}" v${version} (${planPath}) is approved. Go ahead and implement it, step by step.`;
  }
  function primaryAction({ plan, chosen = {}, comments = [] }) {
    const decisions = answeredDecisions(plan, chosen).length;
    const notes = comments.filter((c) => String(c.text ?? "").trim()).length;
    if (!decisions && !notes)
      return { kind: "approve", label: "Approve plan" };
    return {
      kind: "send",
      label: `Send review · ${decisions} ${decisions === 1 ? "decision" : "decisions"}, ${notes} ${notes === 1 ? "comment" : "comments"}`
    };
  }

  // architect:core
  window.Architect = { layoutDiagram, zoomAt, hitAt, toDisplay, composeReview, composeApproval, primaryAction };
})();
