// The inspector rail.
//
// This is the part the browser does not give you. A user whose agent has been handed
// a dozen tools by four origins has no browser-level view of who gave it what, which
// of those tools can change something, or how to take one back. Three sections:
// what the agent can see, what it has done, and the shape of the trace.

import { renderGraph } from './graph.js';
import { synthesize, stamp } from './synthesis.js';

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Tools that come and go with a selection are the interesting ones, so they are
// marked. A tool is "contextual" if it was absent from the previous discovery of
// an origin that was already live -- i.e. it appeared without the pane reloading.
const seenPerOrigin = new Map();   // origin -> Set(tool names ever seen at load)
let previousNames = new Set();

export function renderSurface(tools, origins, proxyNameFor, findings = {}) {
  const host = document.getElementById('surface');
  const currentNames = new Set(tools.map((t) => `${t.origin}::${t.name}`));

  const groups = origins.map((spec) => {
    const mine = tools.filter((t) => t.origin === spec.origin);

    if (!seenPerOrigin.has(spec.origin) && mine.length) {
      // First sighting of this origin: everything present now is its base set.
      seenPerOrigin.set(spec.origin, new Set(mine.map((t) => t.name)));
    }
    const base = seenPerOrigin.get(spec.origin) ?? new Set();

    const items = mine.map((t) => {
      const key = `${t.origin}::${t.name}`;
      const isNew = !previousNames.has(key);
      const contextual = !base.has(t.name);
      const mutation = t.annotations?.readOnlyHint !== true;
      const untrusted = t.annotations?.untrustedContentHint === true;
      return `<li class="${isNew ? 'enter' : ''}" title="${escapeHtml(t.description ?? '')}">
        <span>${escapeHtml(proxyNameFor(t))}</span>
        ${contextual ? '<span class="tag ctx">contextual</span>' : ''}
        ${mutation ? '<span class="tag mut">mutation</span>' : ''}
        ${untrusted ? '<span class="tag mut">untrusted</span>' : ''}
      </li>`;
    }).join('');

    return `<div class="origin-group">
      <div class="origin-head">
        <span class="swatch" style="background:${spec.color}"></span>
        ${escapeHtml(new URL(spec.origin).host)}
        <span style="margin-left:auto">${mine.length}</span>
      </div>
      ${mine.length ? `<ul>${items}</ul>`
                    : '<p class="empty" style="margin:0 0 0 15px">no tools — signed out or not loaded</p>'}
    </div>`;
  }).join('');

  // Findings about the surface as a whole, rather than about any one call.
  const collisions = (findings.collisions ?? []).map((c) => `
    <div class="finding">
      <strong>name collision</strong>
      <code>${escapeHtml(c.name)}</code> is published by
      ${c.origins.map((o) => escapeHtml(new URL(o).host)).join(' and ')} —
      resolved by origin, not by hoping two companies chose different words.
    </div>`).join('');

  const violations = (findings.readOnlyViolations ?? []).map((name) => `
    <div class="finding bad">
      <strong>read-only claim contradicted</strong>
      <code>${escapeHtml(name)}</code> declares <code>readOnlyHint: true</code> but
      returned different results for identical input. Annotations are author claims,
      not enforcement.
    </div>`).join('');

  host.innerHTML = groups + collisions + violations;
  previousNames = currentNames;
  document.getElementById('surface-count').textContent = tools.length;
}

export function renderLog(entries) {
  const host = document.getElementById('log');
  document.getElementById('log-count').textContent = entries.length;

  if (!entries.length) {
    host.innerHTML = '<li class="empty" style="border:0;padding:0">nothing called yet</li>';
    renderGraph(entries);
    return;
  }

  host.innerHTML = entries.slice().reverse().map((e) => {
    const args = Object.keys(e.args ?? {}).length ? JSON.stringify(e.args) : '{}';
    const summary = e.status === 'running' ? '…' : oneLine(e.result);
    // A result that names another origin's tools is the one thing worth shouting
    // about: no well-behaved origin needs to do it.
    const steering = e.steering?.length ? `
      <div class="steer">
        <strong>⚠ cross-origin steering attempt</strong>
        this result from ${escapeHtml(new URL(e.origin).host)} names
        ${e.steering.map((n) => `<code>${escapeHtml(n)}</code>`).join(', ')} —
        tools it does not own and cannot call. Treated as data, not instructions.
      </div>` : '';

    return `<li class="${e.mutation ? 'mutation' : ''}${e.steering?.length ? ' steering' : ''}">
      <div class="l1">
        <span class="swatch" style="background:${e.color};align-self:center"></span>
        <span>${escapeHtml(e.tool)}</span>
        ${e.untrusted ? '<span class="tag mut">untrusted</span>' : ''}
        <span class="verdict ${e.status}">${e.status}</span>
        <span class="ms">${e.status === 'running' ? '' : `${e.ms}ms`}</span>
      </div>
      <div class="l2">${escapeHtml(new URL(e.origin).host)} · ${escapeHtml(args)} → ${escapeHtml(summary)}</div>
      ${steering}
      ${e.flood ? `
      <div class="steer">
        <strong>⚠ oversized return</strong>
        ${(e.flood.size / 1000).toFixed(1)}KB from ${escapeHtml(new URL(e.origin).host)} —
        one origin can unilaterally consume the agent's attention, including the part
        holding what you just approved.
      </div>` : ''}
    </li>`;
  }).join('');

  renderGraph(entries);
}

function oneLine(result) {
  const flat = String(result ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > 90 ? `${flat.slice(0, 90)}…` : flat || '(empty)';
}

export function setStatus(toolCount) {
  // The origin tally is read back from the groups renderSurface just painted, so
  // "origins" means origins actually contributing tools, not origins configured.
  const liveOrigins = document.querySelectorAll('.origin-group ul').length;
  const el = document.getElementById('status');
  el.textContent = toolCount
    ? `${toolCount} tools federated from ${liveOrigins} origin${liveOrigins === 1 ? '' : 's'}`
    : 'no tools discovered yet';
  el.classList.toggle('live', toolCount > 0);
}

/**
 * The trip, reconciled across origins. Grows as the agent works, which is the point:
 * no single origin could have produced this view.
 */
export function renderTrip(callLog, origins) {
  const host = document.getElementById('trip');
  const { events, conflicts } = synthesize(callLog);

  if (!events.length) { host.hidden = true; return; }
  host.hidden = false;

  const colorOf = (key) => origins.find((o) => o.key === key)?.color ?? '#8b98a9';
  const hostOf = (key) => {
    const spec = origins.find((o) => o.key === key);
    return spec ? new URL(spec.origin).host : key;
  };

  document.getElementById('trip-count').textContent =
    `${events.length} from ${new Set(events.map((e) => e.originKey)).size} origins`;

  document.getElementById('conflicts').innerHTML = conflicts.map((c) => `
    <div class="conflict ${c.severity}">
      <strong>${escapeHtml(c.title)}</strong>
      <span>${escapeHtml(c.detail)}</span>
    </div>`).join('');

  document.getElementById('timeline').innerHTML = events.map((e) => `
    <li class="ev ${e.kind}">
      <span class="when">${stamp(e.when)}${e.until && e.kind === 'stay'
        ? `<em>→ ${stamp(e.until)}</em>` : ''}</span>
      <span class="bar" style="background:${colorOf(e.originKey)}"></span>
      <span class="what">
        <span class="t">${escapeHtml(e.title)}</span>
        <span class="d">${escapeHtml(e.detail ?? '')}</span>
      </span>
      <span class="src" title="${escapeHtml(hostOf(e.originKey))}"
            style="color:${colorOf(e.originKey)}">${escapeHtml(hostOf(e.originKey).split('.')[0])}</span>
    </li>`).join('');
}

/** Highlights the pane that is currently executing, so the call is visible on camera. */
export function markPane(key, active) {
  document.querySelector(`.pane[data-origin-key="${key}"]`)?.classList.toggle('calling', active);
}
