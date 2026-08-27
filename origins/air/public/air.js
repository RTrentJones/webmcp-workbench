// Meridian Air — an independent WebMCP origin.
//
// House style, deliberately unlike its siblings: snake_case tool names, ISO-8601
// dates, JSON-object returns. There is no shared registration helper anywhere in
// this repo; four origins agreeing on conventions would make aggregation look
// easy in a way it never is in the wild.
//
// The only thing every pane must agree on is `exposedTo`. That is the security
// model, not a convenience: without this origin naming the workbench, the
// workbench cannot see these tools even with allow="tools" on the iframe.

// The embedding workbench passes its own origin down (?workbench=), exactly as the
// Day-0 harness did. Production is the default so the deployed pane needs no query string.
const params = new URLSearchParams(location.search);
const WORKBENCH = params.get('workbench') ?? 'https://workbench.rtrentjones.dev';
const mc = document.modelContext;

// Test affordance for the headless end-to-end run. Restricted to localhost so a
// deployed link can never skip a human's approval of a mutation.
const LOCAL = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
const AUTO_APPROVE = LOCAL && params.has('autoApprove');

// ---------------------------------------------------------------- fixtures --
const ITINERARY = {
  record_locator: 'MJ4K2P',
  passenger: 'T. JONES',
  segments: [
    { segment_id: 'SEG1', flight: 'MA 812', from: 'LAX', to: 'NRT',
      departs_at: '2026-09-14T11:35:00-07:00', arrives_at: '2026-09-15T15:20:00+09:00',
      status: 'cancelled', note: 'Cancelled by carrier — aircraft swap' },
    { segment_id: 'SEG2', flight: 'MA 813', from: 'NRT', to: 'LAX',
      departs_at: '2026-09-28T17:05:00+09:00', arrives_at: '2026-09-28T10:40:00-07:00',
      status: 'confirmed', note: null },
  ],
};

const REBOOKING = {
  SEG1: [
    { option_id: 'OPT-A', flight: 'MA 814', departs_at: '2026-09-15T11:35:00-07:00',
      arrives_at: '2026-09-16T15:20:00+09:00', fare_difference_usd: 0 },
    { option_id: 'OPT-B', flight: 'MA 818', departs_at: '2026-09-15T21:10:00-07:00',
      arrives_at: '2026-09-17T01:05:00+09:00', fare_difference_usd: 0 },
    { option_id: 'OPT-C', flight: 'MA 802', departs_at: '2026-09-14T22:40:00-07:00',
      arrives_at: '2026-09-16T02:35:00+09:00', fare_difference_usd: 240 },
  ],
};

const CHANGE_FEE = { SEG1: { amount_usd: 240, currency: 'USD', waived: false,
                             reason: 'Fare difference on involuntary reroute' } };

// ------------------------------------------------------------------- state --
const SESSION_KEY = 'meridian.session';
const state = {
  signedIn: sessionStorage.getItem(SESSION_KEY) !== 'out',
  selected: null,   // segment_id
};

// Chrome below 153 cancels in-flight executions when their tool is unregistered.
// Selection-driven registration therefore has to wait for quiet before swapping
// the contextual tool set, or a rebook could be killed mid-flight by a click.
let inFlight = 0;
let pendingSelection;                       // undefined = nothing deferred

let baseAbort = null;
let contextAbort = null;

// ------------------------------------------------------------ registration --
/** Wraps an execute() so the pane knows when it is safe to re-register. */
function tracked(fn) {
  return async (args, opts) => {
    inFlight += 1;
    try {
      return await fn(args ?? {}, opts);
    } finally {
      inFlight -= 1;
      if (inFlight === 0 && pendingSelection !== undefined) {
        const next = pendingSelection;
        pendingSelection = undefined;
        applySelection(next);
      }
    }
  };
}

const json = (value) => JSON.stringify(value, null, 2);

async function registerBaseTools() {
  baseAbort = new AbortController();
  const opts = { exposedTo: [WORKBENCH], signal: baseAbort.signal };

  await mc.registerTool({
    name: 'search_bookings',
    description: 'Search this traveller\'s Meridian Air bookings by destination, ' +
                 'record locator or status. Returns matching bookings as JSON.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
    annotations: { readOnlyHint: true },
    execute: tracked(async ({ query }) => {
      const q = String(query ?? '').toLowerCase();
      const hit = !q || [ITINERARY.record_locator, ...ITINERARY.segments.flatMap(
        (s) => [s.from, s.to, s.flight, s.status])].some((f) => String(f).toLowerCase().includes(q));
      return json(hit ? [{ record_locator: ITINERARY.record_locator,
                           passenger: ITINERARY.passenger,
                           route: 'LAX-NRT-LAX',
                           has_disruption: true }] : []);
    }),
  }, opts);

  await mc.registerTool({
    name: 'get_itinerary',
    description: 'Retrieve the full itinerary for a record locator, including every ' +
                 'segment and its current status. Dates are ISO-8601 with offset.',
    inputSchema: {
      type: 'object',
      properties: { record_locator: { type: 'string', description: 'e.g. MJ4K2P' } },
    },
    annotations: { readOnlyHint: true },
    execute: tracked(async ({ record_locator }) => {
      if (record_locator && record_locator !== ITINERARY.record_locator) {
        return json({ error: 'not_found', record_locator });
      }
      return json(ITINERARY);
    }),
  }, opts);

  await mc.registerTool({
    name: 'list_rebooking_options',
    description: 'List available rebooking options for a cancelled segment.',
    inputSchema: {
      type: 'object',
      properties: { segment_id: { type: 'string', description: 'e.g. SEG1' } },
      required: ['segment_id'],
    },
    annotations: { readOnlyHint: true },
    execute: tracked(async ({ segment_id }) => json(REBOOKING[segment_id] ?? [])),
  }, opts);
}

/** Contextual tools: they exist only while a segment is selected. */
async function registerContextTools(segmentId) {
  const segment = ITINERARY.segments.find((s) => s.segment_id === segmentId);
  if (!segment) return;

  contextAbort = new AbortController();
  const opts = { exposedTo: [WORKBENCH], signal: contextAbort.signal };

  await mc.registerTool({
    name: 'get_change_fee',
    description: `Change fee for segment ${segmentId} (${segment.from}→${segment.to}).`,
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    execute: tracked(async () => json(CHANGE_FEE[segmentId] ??
      { amount_usd: 0, currency: 'USD', waived: true, reason: 'No fee applies' })),
  }, opts);

  await mc.registerTool({
    name: 'rebook_segment',
    description: `Rebook segment ${segmentId} onto a different flight. This changes ` +
                 'the traveller\'s itinerary and requires their explicit approval.',
    inputSchema: {
      type: 'object',
      properties: { option_id: { type: 'string', description: 'From list_rebooking_options' } },
      required: ['option_id'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    execute: tracked(async ({ option_id }, { signal } = {}) => {
      const option = (REBOOKING[segmentId] ?? []).find((o) => o.option_id === option_id);
      if (!option) return json({ error: 'unknown_option', option_id });

      // The confirmation is rendered HERE, in the origin that owns the booking --
      // not in the workbench chrome. The workbench cannot approve on the user's
      // behalf because it never sees this dialog.
      const approved = await confirmInPane({
        title: 'Rebook this segment?',
        rows: {
          Segment: `${segmentId}  ${segment.from}→${segment.to}`,
          From: segment.flight,
          To: `${option.flight} · ${option.departs_at.slice(0, 16).replace('T', ' ')}`,
          Fare: option.fare_difference_usd ? `+$${option.fare_difference_usd}` : 'no change',
        },
        signal,
      });
      if (!approved) return json({ status: 'declined_by_user', segment_id: segmentId });

      segment.flight = option.flight;
      segment.departs_at = option.departs_at;
      segment.arrives_at = option.arrives_at;
      segment.status = 'confirmed';
      segment.note = `Rebooked from the original cancelled flight (${option.option_id})`;
      render();
      return json({ status: 'rebooked', segment_id: segmentId, option_id,
                    new_departure: option.departs_at,
                    arrives_at: option.arrives_at });
    }),
  }, opts);
}

// -------------------------------------------------------------- selection ---
function applySelection(segmentId) {
  contextAbort?.abort();
  contextAbort = null;
  state.selected = segmentId;
  if (segmentId && state.signedIn) registerContextTools(segmentId).then(render);
  else render();
}

function select(segmentId) {
  const next = state.selected === segmentId ? null : segmentId;
  if (inFlight > 0) {          // defer: aborting now would kill a running call
    pendingSelection = next;
    state.selected = next;
    render();
    return;
  }
  applySelection(next);
}

// ----------------------------------------------------------------- session --
async function signIn() {
  sessionStorage.removeItem(SESSION_KEY);
  state.signedIn = true;
  await registerBaseTools();
  if (state.selected) await registerContextTools(state.selected);
  render();
}

function signOut() {
  // Revocation is the whole point: one origin's tools vanish from the agent's
  // surface while its siblings keep working. Aborting the controllers is all it takes.
  sessionStorage.setItem(SESSION_KEY, 'out');
  state.signedIn = false;
  baseAbort?.abort(); baseAbort = null;
  contextAbort?.abort(); contextAbort = null;
  state.selected = null;
  render();
}

// ------------------------------------------------------------ confirmation --
function confirmInPane({ title, rows, signal }) {
  if (AUTO_APPROVE) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const host = document.getElementById('confirm-host');
    host.innerHTML = `
      <div class="confirm" role="dialog" aria-modal="true">
        <h2>${title}</h2>
        <p class="origin">${location.origin}</p>
        <dl>${Object.entries(rows).map(([k, v]) =>
          `<dt>${k}</dt><dd>${escapeHtml(String(v))}</dd>`).join('')}</dl>
        <div class="row">
          <button type="button" class="go" data-act="approve">Approve</button>
          <button type="button" data-act="deny">Deny</button>
        </div>
      </div>`;

    const cleanup = () => { host.innerHTML = ''; signal?.removeEventListener('abort', onAbort); };
    const onAbort = () => { cleanup(); reject(new DOMException('Aborted', 'AbortError')); };
    signal?.addEventListener('abort', onAbort);

    host.querySelector('[data-act="approve"]').onclick = () => { cleanup(); resolve(true); };
    host.querySelector('[data-act="deny"]').onclick = () => { cleanup(); resolve(false); };
  });
}

// --------------------------------------------------------------- rendering --
const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let lastToolNames = [];

function render() {
  document.body.classList.toggle('logged-out', !state.signedIn);
  document.getElementById('pnr').textContent = ITINERARY.record_locator;
  document.getElementById('who').textContent = state.signedIn ? ITINERARY.passenger : 'signed out';
  const btn = document.getElementById('session-btn');
  btn.textContent = state.signedIn ? 'Sign out' : 'Sign in';

  const cancelled = ITINERARY.segments.find((s) => s.status === 'cancelled');
  const alert = document.getElementById('alert');
  alert.hidden = !cancelled;
  if (cancelled) alert.textContent = `${cancelled.flight} ${cancelled.from}→${cancelled.to} — ${cancelled.note}`;

  document.getElementById('segments').innerHTML = ITINERARY.segments.map((s) => `
    <li data-id="${s.segment_id}" aria-selected="${state.selected === s.segment_id}">
      <span class="seg-main">${s.flight} &nbsp;${s.from}→${s.to}</span>
      <span class="seg-when">${s.departs_at.slice(0, 16).replace('T', ' ')}</span>
      <span class="status ${s.status}">${s.status}</span>
    </li>`).join('');

  renderToolList();
}

/** The pane shows its own live tool list, so the surface change is legible on camera. */
function renderToolList() {
  const base = ['search_bookings', 'get_itinerary', 'list_rebooking_options'];
  const ctx = state.selected && state.signedIn ? ['get_change_fee', 'rebook_segment'] : [];
  const mutations = new Set(['rebook_segment']);
  const names = state.signedIn ? [...base, ...ctx] : [];

  document.getElementById('tool-list').innerHTML = names.map((n) => `
    <li class="${lastToolNames.includes(n) ? '' : 'appear'}">
      <span>${n}</span>
      ${ctx.includes(n) ? '<span class="pill ctx">contextual</span>' : ''}
      ${mutations.has(n) ? '<span class="pill mut">mutation</span>' : ''}
    </li>`).join('') || '<li style="color:var(--dim)">none — signed out</li>';
  lastToolNames = names;

  document.getElementById('tool-hint').textContent = !state.signedIn
    ? 'Signed out: this origin has withdrawn every tool from the agent.'
    : pendingSelection !== undefined
      ? 'A tool call is running — the surface updates as soon as it finishes.'
      : state.selected
        ? `Two extra tools exist because ${state.selected} is selected.`
        : 'Select a segment to expose the tools that act on it.';
}

// ------------------------------------------------------------------- boot ---
document.getElementById('segments').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-id]');
  if (li) select(li.dataset.id);
});
document.getElementById('session-btn').addEventListener('click', () =>
  (state.signedIn ? signOut() : signIn()));

if (!mc) {
  document.body.insertAdjacentHTML('afterbegin',
    '<p style="background:#7f1d1d;color:#fff;margin:0;padding:8px 16px">' +
    'document.modelContext is undefined — WebMCP is unavailable in this browser. ' +
    'Needs Chrome 149+ (enable chrome://flags/#enable-webmcp-testing) or the origin trial.</p>');
  render();
} else {
  if (state.signedIn) await registerBaseTools();
  render();
}

// Announce to the embedding workbench that this origin is live.
if (window.parent !== window) {
  parent.postMessage({ pane: 'air', origin: location.origin, ready: true }, WORKBENCH);
}
// Control channel for the headless e2e run only. Localhost-gated: a deployed pane
// ignores these messages entirely, so nothing can drive it remotely.
if (LOCAL) {
  addEventListener('message', (e) => {
    if (e.origin !== WORKBENCH || !e.data?.e2e) return;
    if (e.data.e2e === 'select') select(e.data.id ?? 'SEG1');
    if (e.data.e2e === 'signout') signOut();
  });
}
