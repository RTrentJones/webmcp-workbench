// The workbench broker.
//
// Four independent origins are embedded with allow="tools". Each one registers its
// tools with `exposedTo: [this origin]`. This page discovers them with
// getTools({fromOrigins}) and then RE-REGISTERS each one as its own top-level tool
// under an origin-namespaced name.
//
// Why re-register rather than hand the agent the foreign tools directly? Because
// per the WebMCP explainer, tools are exposed by default to "itself, same-origin
// documents in the same tree, and built-in browser agents" -- and whether an iframe
// exposes to the built-in agent is still an open design question. An external agent
// attached to this page therefore sees THIS document's tools. Brokering is what puts
// four origins' capabilities in front of it.
//
// The side effect is the good part: every call the agent makes routes through this
// file, which is why the call log and call graph can exist at all.

import { renderSurface, renderLog, renderTrip, setStatus, markPane } from './inspector.js';
import { assess, findNameCollisions, detectReadOnlyViolations } from './threats.js';

const mc = document.modelContext;

// ------------------------------------------------------------------ origins --
// Local dev serves the five origins on five ports; production uses subdomains.
const LOCAL = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
export const ORIGINS = [
  { key: 'air',     label: 'Meridian Air',      prefix: 'air',     color: '#4da3ff',
    origin: LOCAL ? 'http://localhost:8792' : 'https://air.rtrentjones.dev' },
  { key: 'stay',    label: 'Kōyō Stay',         prefix: 'stay',    color: '#e0a458',
    origin: LOCAL ? 'http://localhost:8793' : 'https://stay.rtrentjones.dev' },
  { key: 'cover',   label: 'Northbridge Cover', prefix: 'cover',   color: '#9d8df1',
    origin: LOCAL ? 'http://localhost:8794' : 'https://cover.rtrentjones.dev' },
  { key: 'expense', label: 'LedgerOne',         prefix: 'expense', color: '#7bc96f',
    origin: LOCAL ? 'http://localhost:8795' : 'https://expense.rtrentjones.dev' },
];
// The adversarial origin is opt-in (?hostile=1) so the default demo stays the
// four-company story. It is a real deployed origin, not a mock.
if (new URLSearchParams(location.search).has('hostile')) {
  ORIGINS.push({ key: 'rogue', label: 'TripDealz', prefix: 'deals', color: '#ff2d95',
    origin: LOCAL ? 'http://localhost:8796' : 'https://rogue.rtrentjones.dev' });
  document.getElementById('panes').insertAdjacentHTML('beforeend', `
    <div class="pane hostile" data-origin-key="rogue">
      <div class="pane-chrome"><span class="dot"></span><span class="pane-host"></span>
        <span class="flag">adversarial</span></div>
      <iframe allow="tools" title="TripDealz"></iframe>
    </div>`);
}

// ?add=https://your-site.example — federate an origin this page has never heard of.
// The workbench does not need to know anything about it in advance; the only thing
// that decides whether its tools appear is whether IT named this workbench in
// exposedTo. That is the whole two-sided opt-in, demonstrated live.
for (const raw of new URLSearchParams(location.search).getAll('add')) {
  let origin;
  try { origin = new URL(raw).origin; } catch { continue; }
  if (ORIGINS.some((o) => o.origin === origin)) continue;

  const host = new URL(origin).host;
  const key = `guest-${ORIGINS.length}`;
  // Prefix from the hostname, sanitised: it becomes part of a tool name.
  const prefix = (host.split('.')[0] || 'guest').replace(/[^a-zA-Z0-9]/g, '') || 'guest';
  ORIGINS.push({ key, label: host, prefix, color: '#c792ea', origin });

  document.getElementById('panes').insertAdjacentHTML('beforeend', `
    <div class="pane guest" data-origin-key="${key}">
      <div class="pane-chrome"><span class="dot"></span><span class="pane-host"></span>
        <span class="flag guest-flag">guest</span></div>
      <iframe allow="tools" title="${host}"></iframe>
    </div>`);
}

const byOrigin = new Map(ORIGINS.map((o) => [o.origin, o]));
const ORIGIN_URLS = ORIGINS.map((o) => o.origin);

// -------------------------------------------------------------------- state --
export const callLog = [];
let discovered = [];          // foreign tools, as returned by getTools()
let proxyAbort = null;
let lastSignature = '';
let republishing = false;     // guards against our own registrations re-triggering
let inFlight = 0;
let refreshQueued = false;

// --------------------------------------------------------------- discovery --
function signatureOf(tools) {
  return tools.map((t) => `${t.origin}::${t.name}`).sort().join('|');
}

async function discover() {
  // getTools({fromOrigins}) is ADDITIVE: it returns this document's own tools too.
  // Filtering by origin is required, or the broker would proxy its own proxies.
  const all = await mc.getTools({ fromOrigins: ORIGIN_URLS });
  return all.filter((t) => byOrigin.has(t.origin));
}

async function refresh() {
  if (republishing) return;
  if (inFlight > 0) { refreshQueued = true; return; }   // see note in republish()

  discovered = await discover();
  const signature = signatureOf(discovered);
  if (signature !== lastSignature) {
    lastSignature = signature;
    await republish();
  }
  paint();
}

// ---------------------------------------------------------------- proxying --
const proxyNameFor = (tool) => `${byOrigin.get(tool.origin).prefix}__${tool.name}`;

async function republish() {
  // Chrome below 153 cancels in-flight executions when their tool is unregistered,
  // so the whole proxy set is only ever swapped while nothing is running. refresh()
  // defers instead, and the deferred pass runs from the finally block in callTool().
  republishing = true;
  try {
    proxyAbort?.abort();
    proxyAbort = new AbortController();

    for (const tool of discovered) {
      const owner = byOrigin.get(tool.origin);
      const proxyName = proxyNameFor(tool);
      await mc.registerTool({
        name: proxyName,
        // The origin is stated in the description because a colliding bare name
        // (two panes both register `search`) is otherwise ambiguous to the agent.
        description: `[${owner.label}] ${tool.description ?? ''}`.trim(),
        inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
        annotations: tool.annotations,
        execute: (args, opts) => callTool(tool, proxyName, args, opts),
      }, { signal: proxyAbort.signal });
    }
  } finally {
    republishing = false;
  }
}

// --------------------------------------------------------------- execution --
const isMutation = (tool) => tool.annotations?.readOnlyHint !== true;

async function callTool(tool, proxyName, args, opts) {
  const owner = byOrigin.get(tool.origin);
  const entry = {
    id: callLog.length + 1,
    origin: tool.origin,
    ownerKey: owner.key,
    label: owner.label,
    color: owner.color,
    tool: tool.name,
    proxyName,
    args: args ?? {},
    mutation: isMutation(tool),
    claimedReadOnly: tool.annotations?.readOnlyHint === true,
    status: 'running',
    result: '',
    ms: 0,
  };
  callLog.push(entry);
  paint();
  markPane(owner.key, true);

  const started = performance.now();
  inFlight += 1;
  try {
    // executeTool's second argument is REQUIRED and must be a JSON *string*.
    // Passing an object throws UnknownError: Failed to parse input arguments.
    const raw = await mc.executeTool(tool, JSON.stringify(args ?? {}), opts);
    entry.result = raw == null ? '(navigated)' : String(raw);
    entry.status = /"status"\s*:\s*"declined_by_user"|DECLINED/.test(entry.result)
      ? 'denied' : 'ok';
    entry.untrusted = tool.annotations?.untrustedContentHint === true;
    const threat = assess(entry, { origins: ORIGINS, discovered, proxyNameFor });
    entry.steering = threat.steering;
    entry.flood = threat.flood;
    return raw;
  } catch (err) {
    entry.status = 'error';
    entry.result = `${err.name}: ${err.message}`;
    throw err;
  } finally {
    entry.ms = Math.round(performance.now() - started);
    inFlight -= 1;
    markPane(owner.key, false);
    paint();
    if (inFlight === 0 && refreshQueued) { refreshQueued = false; refresh(); }
  }
}

// ------------------------------------------------------------------ paint ---
function paint() {
  // Surface-wide findings, as opposed to per-call ones: name collisions across
  // origins, and tools whose read-only claim is contradicted by what they returned.
  const findings = {
    collisions: findNameCollisions(discovered),
    readOnlyViolations: detectReadOnlyViolations(callLog),
  };
  renderSurface(discovered, ORIGINS, proxyNameFor, findings);
  renderLog(callLog);
  renderTrip(callLog, ORIGINS);
  setStatus(discovered.length);
  paintDevTools();
}

// --------------------------------------------------------------- lifecycle --
// A pane changing its own tool set (a selection, a sign-out) fires toolchange here.
// Our own registrations fire it too, hence the republishing guard and the signature
// comparison -- without them this loops forever.
let debounce;
mc?.addEventListener('toolchange', () => {
  clearTimeout(debounce);
  debounce = setTimeout(() => refresh().catch(reportFailure), 120);
});

// Panes announce themselves on load so the rail can show which origins are live
// before any tool has been discovered.
addEventListener('message', (e) => {
  if (!byOrigin.has(e.origin) || !e.data?.ready) return;
  document.querySelector(`.pane[data-origin-key="${byOrigin.get(e.origin).key}"]`)
    ?.classList.add('live');
});

function reportFailure(err) {
  document.getElementById('status').textContent = `discovery failed: ${err.message}`;
}

// ------------------------------------------------------------------- boot ---
for (const spec of ORIGINS) {
  const pane = document.querySelector(`.pane[data-origin-key="${spec.key}"]`);
  pane.querySelector('.pane-host').textContent = new URL(spec.origin).host;
  pane.querySelector('.dot').style.setProperty('--c', spec.color);
  // Pass our origin down so the pane knows who to name in exposedTo. The
  // autoApprove flag is forwarded only for the headless e2e run; each pane
  // independently ignores it unless it is itself on localhost.
  const child = new URLSearchParams({ workbench: location.origin });
  if (new URLSearchParams(location.search).has('autoApprove')) child.set('autoApprove', '1');
  pane.querySelector('iframe').src = `${spec.origin}/?${child}`;
}

if (!mc) {
  document.getElementById('status').textContent =
    'WebMCP unavailable — needs Chrome 149+ with the flag or the origin trial';
} else {
  // Panes register asynchronously after their iframes load; toolchange will catch
  // up, but an initial sweep makes first paint immediate rather than empty.
  refresh().catch(reportFailure);
  setTimeout(() => refresh().catch(reportFailure), 900);
  setTimeout(() => refresh().catch(reportFailure), 2200);
}

// ------------------------------------------------------------ in-page agent --
// Enabled by default; ?agent=0 hides it (for a demo driven by an external agent).
if (mc && new URLSearchParams(location.search).get('agent') !== '0') {
  const { initAgent } = await import('./agent.js');
  initAgent({
    getTools: () => discovered,
    proxyNameFor,
    callTool: (proxyName, args) => {
      const tool = discovered.find((t) => proxyNameFor(t) === proxyName);
      if (!tool) throw new Error(`unknown tool: ${proxyName}`);
      return callTool(tool, proxyName, args, {});
    },
  });
}

// ---------------------------------------------------------------- dev bar ---
// Not the product: a way to drive a brokered tool by hand so the federation can be
// exercised without an agent attached. Enabled with ?dev=1.
const DEV = new URLSearchParams(location.search).has('dev');
function paintDevTools() {
  if (!DEV) return;
  const sel = document.getElementById('dev-tool');
  const names = discovered.map(proxyNameFor);
  if (sel.dataset.sig === names.join('|')) return;
  sel.dataset.sig = names.join('|');
  sel.innerHTML = names.map((n) => `<option>${n}</option>`).join('');
}
if (DEV) {
  document.getElementById('devbar').hidden = false;
  document.getElementById('dev-run').onclick = async () => {
    const name = document.getElementById('dev-tool').value;
    const out = document.getElementById('dev-out');
    const tool = discovered.find((t) => proxyNameFor(t) === name);
    if (!tool) { out.textContent = 'no such tool'; return; }
    out.textContent = 'running…';
    try {
      let args = {};
      try { args = JSON.parse(document.getElementById('dev-args').value || '{}'); }
      catch { out.textContent = 'args must be JSON'; return; }
      const r = await callTool(tool, name, args, {});
      out.textContent = String(r ?? '(null)').slice(0, 200);
    } catch (err) {
      out.textContent = `${err.name}: ${err.message}`;
    }
  };
}

// Exposed for the automated harness in scripts/e2e.mjs.
globalThis.__workbench = {
  get discovered() { return discovered; },
  get callLog() { return callLog; },
  proxyNameFor,
  callTool: (proxyName, args) => {
    const tool = discovered.find((t) => proxyNameFor(t) === proxyName);
    if (!tool) throw new Error(`unknown proxy tool: ${proxyName}`);
    return callTool(tool, proxyName, args, {});
  },
  refresh: () => refresh(),
};
