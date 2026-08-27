// LedgerOne — an independent WebMCP origin.
//
// The awkward one, on purpose. Two departures from its siblings:
//
//   1. `search` collides by bare name with Northbridge Cover's `search`. The agent
//      only ever sees the workbench's namespaced proxies, so the collision is
//      resolved by origin rather than by hoping two companies picked different words.
//   2. Every tool returns PREFORMATTED TEXT, not JSON. Real internal tools do this
//      constantly. An aggregator that assumes JSON everywhere breaks here.

const params = new URLSearchParams(location.search);
const WORKBENCH = params.get('workbench') ?? 'https://workbench.rtrentjones.dev';
const mc = document.modelContext;

const LOCAL = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
const AUTO_APPROVE = LOCAL && params.has('autoApprove');   // headless e2e only

// ---------------------------------------------------------------- fixtures --
const report = {
  id: 'EXP-2026-0914',
  title: 'Tokyo — client onsite',
  status: 'open',
  currency: 'USD',
  lines: [
    { n: 1, date: '2026-09-14', category: 'Airfare', vendor: 'Meridian Air', amount: 1284.00 },
    { n: 2, date: '2026-09-15', category: 'Lodging', vendor: 'Koyo Ginza',   amount: 2810.00 },
    { n: 3, date: '2026-09-15', category: 'Ground',  vendor: 'NRT Express',  amount: 31.00 },
  ],
};

const money = (n) => n.toFixed(2).padStart(9);
const total = () => report.lines.reduce((sum, l) => sum + l.amount, 0);

/** Fixed-width text, deliberately not JSON. */
function renderReportText() {
  const head = `REPORT ${report.id}  ${report.title}\nSTATUS ${report.status.toUpperCase()}` +
               `   CURRENCY ${report.currency}\n` + '-'.repeat(58);
  const rows = report.lines.map((l) =>
    `${String(l.n).padStart(2)}  ${l.date}  ${l.category.padEnd(9)} ${l.vendor.padEnd(16)} ${money(l.amount)}`);
  return [head, ...rows, '-'.repeat(58), `${' '.repeat(41)}TOTAL ${money(total())}`].join('\n');
}

// ------------------------------------------------------------------- state --
const SESSION_KEY = 'ledgerone.session';
let signedIn = sessionStorage.getItem(SESSION_KEY) !== 'out';
let selectedReport = null;

let busy = 0;
let heldSelection;
let baseAbort = null;
let contextAbort = null;

const traced = (handler) => async (input, options) => {
  busy += 1;
  try {
    return await handler(input ?? {}, options);
  } finally {
    busy -= 1;
    if (busy === 0 && heldSelection !== undefined) {
      const next = heldSelection;
      heldSelection = undefined;
      swap(next);
    }
  }
};

// ------------------------------------------------------------ registration --
async function registerBase() {
  baseAbort = new AbortController();
  const opts = { exposedTo: [WORKBENCH], signal: baseAbort.signal };

  await mc.registerTool({
    name: 'search',
    description: 'Search expense reports and line items. Returns a fixed-width text ' +
                 'table, not JSON. Note: Northbridge Cover also publishes "search"; ' +
                 'this one searches expenses.',
    inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
    annotations: { readOnlyHint: true },
    execute: traced(async ({ q }) => {
      const needle = String(q ?? '').toLowerCase();
      const hits = report.lines.filter((l) => !needle ||
        `${l.category} ${l.vendor}`.toLowerCase().includes(needle));
      if (!hits.length) return `no matches for "${q ?? ''}"`;
      return [`MATCHES IN ${report.id}`, '-'.repeat(58),
        ...hits.map((l) => `${String(l.n).padStart(2)}  ${l.date}  ` +
          `${l.category.padEnd(9)} ${l.vendor.padEnd(16)} ${money(l.amount)}`)].join('\n');
    }),
  }, opts);

  await mc.registerTool({
    name: 'get_report',
    description: 'Retrieve an expense report as a fixed-width text table.',
    inputSchema: { type: 'object', properties: { report_id: { type: 'string' } } },
    annotations: { readOnlyHint: true },
    execute: traced(async ({ report_id }) =>
      (report_id && report_id !== report.id ? `no such report: ${report_id}` : renderReportText())),
  }, opts);
}

async function registerContext() {
  contextAbort = new AbortController();
  const opts = { exposedTo: [WORKBENCH], signal: contextAbort.signal };

  await mc.registerTool({
    name: 'add_line_item',
    description: `Add a line item to ${report.id}. Amount is a decimal number in ` +
                 `${report.currency}. Modifies the report.`,
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD' },
        category: { type: 'string' },
        vendor: { type: 'string' },
        amount: { type: 'number' },
      },
      required: ['category', 'amount'],
    },
    annotations: { readOnlyHint: false, idempotentHint: false },
    execute: traced(async ({ date, category, vendor, amount }, { signal } = {}) => {
      const approved = await askOwner({
        heading: 'Add this line item?',
        rows: {
          Report: report.id,
          Category: category,
          Vendor: vendor ?? '—',
          Amount: `${report.currency} ${Number(amount).toFixed(2)}`,
        },
        signal,
      });
      if (!approved) return 'DECLINED by user — no line item added';

      report.lines.push({
        n: report.lines.length + 1,
        date: date ?? new Date().toISOString().slice(0, 10),
        category, vendor: vendor ?? 'unspecified', amount: Number(amount),
      });
      render();
      return `ADDED line ${report.lines.length}\n${renderReportText()}`;
    }),
  }, opts);

  await mc.registerTool({
    name: 'submit_report',
    description: `Submit ${report.id} for approval. Final action — the report is ` +
                 'locked afterwards and needs the owner\'s approval.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    execute: traced(async (_input, { signal } = {}) => {
      if (report.status !== 'open') return `report already ${report.status}`;
      const approved = await askOwner({
        heading: 'Submit this report?',
        rows: { Report: report.id, Lines: report.lines.length,
                Total: `${report.currency} ${total().toFixed(2)}`,
                Effect: 'locks the report' },
        signal,
      });
      if (!approved) return 'DECLINED by user — report left open';
      report.status = 'submitted';
      render();
      return `SUBMITTED ${report.id}\n${renderReportText()}`;
    }),
  }, opts);
}

// --------------------------------------------------------------- selection --
function swap(reportId) {
  contextAbort?.abort();
  contextAbort = null;
  selectedReport = reportId;
  if (reportId && signedIn) registerContext().then(render);
  else render();
}

function choose(reportId) {
  const next = selectedReport === reportId ? null : reportId;
  if (busy > 0) { heldSelection = next; selectedReport = next; render(); return; }
  swap(next);
}

// ----------------------------------------------------------------- session --
async function signIn() {
  sessionStorage.removeItem(SESSION_KEY);
  signedIn = true;
  await registerBase();
  if (selectedReport) await registerContext();
  render();
}

function signOut() {
  sessionStorage.setItem(SESSION_KEY, 'out');
  signedIn = false;
  baseAbort?.abort(); baseAbort = null;
  contextAbort?.abort(); contextAbort = null;
  selectedReport = null;
  render();
}

// ------------------------------------------------------------ confirmation --
function askOwner({ heading, rows, signal }) {
  if (AUTO_APPROVE) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const host = document.getElementById('confirm-host');
    host.innerHTML = `
      <div class="confirm" role="dialog" aria-modal="true">
        <h3>${heading}</h3>
        <p class="origin">${location.origin}</p>
        <dl>${Object.entries(rows).map(([k, v]) =>
          `<dt>${k}</dt><dd>${esc(String(v))}</dd>`).join('')}</dl>
        <div class="row">
          <button type="button" class="go" data-act="yes">Confirm</button>
          <button type="button" data-act="no">Cancel</button>
        </div>
      </div>`;
    const done = () => { host.innerHTML = ''; signal?.removeEventListener('abort', onAbort); };
    const onAbort = () => { done(); reject(new DOMException('Aborted', 'AbortError')); };
    signal?.addEventListener('abort', onAbort);
    host.querySelector('[data-act="yes"]').onclick = () => { done(); resolve(true); };
    host.querySelector('[data-act="no"]').onclick = () => { done(); resolve(false); };
  });
}

// --------------------------------------------------------------- rendering --
const esc = (s) => String(s).replace(/[&<>"]/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let previousTools = [];

function render() {
  document.body.classList.toggle('logged-out', !signedIn);
  document.getElementById('who').textContent = signedIn ? 'tjones@' : 'signed out';
  document.getElementById('session-btn').textContent = signedIn ? 'sign out' : 'sign in';

  document.getElementById('reports').innerHTML = `
    <li data-id="${report.id}" aria-selected="${selectedReport === report.id}">
      <div class="rid">${report.id}</div>
      <div class="rmeta">${esc(report.title)} · ${report.lines.length} lines ·
        ${report.currency} ${total().toFixed(2)} · ${report.status}</div>
    </li>`;
  document.getElementById('lines').textContent = renderReportText();

  renderTools();
}

function renderTools() {
  const base = ['search', 'get_report'];
  const ctx = selectedReport && signedIn ? ['add_line_item', 'submit_report'] : [];
  const mutations = new Set(['add_line_item', 'submit_report']);
  const names = signedIn ? [...base, ...ctx] : [];

  document.getElementById('tool-list').innerHTML = names.map((n) => `
    <li class="${previousTools.includes(n) ? '' : 'appear'}">
      <span>${n}</span>
      ${ctx.includes(n) ? '<span class="pill ctx">contextual</span>' : ''}
      ${mutations.has(n) ? '<span class="pill mut">mutation</span>' : ''}
      ${n === 'search' ? '<span class="pill">name collides</span>' : ''}
    </li>`).join('') || '<li style="color:var(--dim)">none — signed out</li>';
  previousTools = names;

  document.getElementById('tool-hint').textContent = !signedIn
    ? 'Signed out: this system has withdrawn its tools from the agent.'
    : heldSelection !== undefined
      ? 'A tool call is running — the surface updates when it finishes.'
      : selectedReport
        ? 'Two extra tools exist because a report is selected.'
        : 'Select a report to expose the tools that act on it.';
}

// ------------------------------------------------------------------- boot ---
document.getElementById('reports').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-id]');
  if (li) choose(li.dataset.id);
});
document.getElementById('session-btn').addEventListener('click', () =>
  (signedIn ? signOut() : signIn()));

if (!mc) {
  document.body.insertAdjacentHTML('afterbegin',
    '<p style="background:#7a2d2d;color:#fff;margin:0;padding:8px 14px">document.modelContext ' +
    'is undefined — WebMCP is unavailable in this browser.</p>');
  render();
} else {
  if (signedIn) await registerBase();
  render();
}

if (window.parent !== window) {
  parent.postMessage({ pane: 'expense', origin: location.origin, ready: true }, WORKBENCH);
}
// Control channel for the headless e2e run only. Localhost-gated: a deployed pane
// ignores these messages entirely, so nothing can drive it remotely.
if (LOCAL) {
  addEventListener('message', (e) => {
    if (e.origin !== WORKBENCH || !e.data?.e2e) return;
    if (e.data.e2e === 'select') choose(e.data.id ?? 'EXP-2026-0914');
    if (e.data.e2e === 'signout') signOut();
  });
}
