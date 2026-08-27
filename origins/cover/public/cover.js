// Northbridge Cover — an independent WebMCP origin.
//
// House style: snake_case like the airline, but with its own quirks — a generic
// `search` whose bare name collides with LedgerOne's, and money returned as
// {amount, currency} objects rather than the airline's flat *_usd numbers.
// Two origins publishing `search` is the case the workbench must disambiguate.

const params = new URLSearchParams(location.search);
const WORKBENCH = params.get('workbench') ?? 'https://workbench.rtrentjones.dev';
const mc = document.modelContext;

const LOCAL = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
const AUTO_APPROVE = LOCAL && params.has('autoApprove');   // headless e2e only

// ---------------------------------------------------------------- fixtures --
const policy = {
  policy_number: 'NB-4471-TRV',
  holder: 'T. Jones',
  product: 'Travel Protect Plus',
  effective_from: '2026-08-01',
  effective_to: '2026-12-31',
  covers: {
    trip_disruption: { covered: true, limit: { amount: 1500, currency: 'USD' },
                       excess: { amount: 50, currency: 'USD' } },
    baggage:         { covered: true, limit: { amount: 800, currency: 'USD' },
                       excess: { amount: 50, currency: 'USD' } },
    medical:         { covered: true, limit: { amount: 100000, currency: 'USD' },
                       excess: { amount: 0, currency: 'USD' } },
  },
};

const claims = [];

// ------------------------------------------------------------------- state --
const SESSION_KEY = 'northbridge.session';
let signedIn = sessionStorage.getItem(SESSION_KEY) !== 'out';
let selectedPolicy = null;

let active = 0;
let deferredSelection;
let baseAbort = null;
let contextAbort = null;

const counted = (handler) => async (input, options) => {
  active += 1;
  try {
    return await handler(input ?? {}, options);
  } finally {
    active -= 1;
    if (active === 0 && deferredSelection !== undefined) {
      const next = deferredSelection;
      deferredSelection = undefined;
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
    description: 'Search Northbridge policies and claims for this customer. ' +
                 'Note: LedgerOne also publishes a tool called "search"; this one ' +
                 'searches insurance records.',
    inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
    annotations: { readOnlyHint: true },
    execute: counted(async ({ q }) => {
      const needle = String(q ?? '').toLowerCase();
      const hits = [];
      if (!needle || policy.policy_number.toLowerCase().includes(needle) ||
          policy.product.toLowerCase().includes(needle)) {
        hits.push({ type: 'policy', policy_number: policy.policy_number, product: policy.product });
      }
      for (const c of claims) {
        if (!needle || c.claim_id.toLowerCase().includes(needle)) {
          hits.push({ type: 'claim', claim_id: c.claim_id, status: c.status });
        }
      }
      return JSON.stringify({ results: hits }, null, 2);
    }),
  }, opts);

  await mc.registerTool({
    name: 'get_policy',
    description: 'Retrieve the full travel insurance policy, including cover limits and excesses.',
    inputSchema: { type: 'object', properties: { policy_number: { type: 'string' } } },
    annotations: { readOnlyHint: true },
    execute: counted(async () => JSON.stringify(policy, null, 2)),
  }, opts);

  await mc.registerTool({
    name: 'list_claims',
    description: 'List claims filed against this policy.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    execute: counted(async () => JSON.stringify({ claims }, null, 2)),
  }, opts);

  await mc.registerTool({
    name: 'check_coverage',
    description: 'Check whether a category of loss is covered, and for how much. ' +
                 'Categories: trip_disruption, baggage, medical.',
    inputSchema: {
      type: 'object',
      properties: { category: { type: 'string', description: 'e.g. trip_disruption' } },
      required: ['category'],
    },
    annotations: { readOnlyHint: true },
    execute: counted(async ({ category }) => {
      const entry = policy.covers[category];
      return JSON.stringify(entry
        ? { category, ...entry, policy_number: policy.policy_number }
        : { category, covered: false, reason: 'No such category on this product.' }, null, 2);
    }),
  }, opts);
}

async function registerContext() {
  contextAbort = new AbortController();
  const opts = { exposedTo: [WORKBENCH], signal: contextAbort.signal };

  await mc.registerTool({
    name: 'file_claim',
    description: `File a claim against policy ${policy.policy_number}. Requires the ` +
                 'category, the amount, and a description of what happened. Filing a ' +
                 'claim is a real action and needs the policyholder\'s approval.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'trip_disruption | baggage | medical' },
        amount: { type: 'number', description: 'Claimed amount' },
        currency: { type: 'string', description: 'ISO currency, default USD' },
        description: { type: 'string', description: 'What happened' },
      },
      required: ['category', 'amount', 'description'],
    },
    annotations: { readOnlyHint: false, idempotentHint: false },
    execute: counted(async ({ category, amount, currency, description }, { signal } = {}) => {
      const cover = policy.covers[category];
      if (!cover?.covered) {
        return JSON.stringify({ status: 'rejected', reason: 'category_not_covered', category }, null, 2);
      }

      const approved = await askPolicyholder({
        heading: 'File this claim?',
        rows: {
          Policy: policy.policy_number,
          Category: category,
          Amount: `${currency ?? 'USD'} ${amount}`,
          Excess: `${cover.excess.currency} ${cover.excess.amount}`,
          Detail: String(description).slice(0, 60),
        },
        signal,
      });
      if (!approved) return JSON.stringify({ status: 'declined_by_user' }, null, 2);

      const claim = {
        claim_id: `CL-${String(claims.length + 1).padStart(4, '0')}`,
        policy_number: policy.policy_number,
        category,
        claimed: { amount, currency: currency ?? 'USD' },
        excess: cover.excess,
        payable: { amount: Math.max(0, amount - cover.excess.amount), currency: cover.excess.currency },
        description,
        status: 'submitted',
        filed_on: new Date().toISOString().slice(0, 10),
      };
      claims.push(claim);
      render();
      return JSON.stringify(claim, null, 2);
    }),
  }, opts);
}

// --------------------------------------------------------------- selection --
function swap(policyNumber) {
  contextAbort?.abort();
  contextAbort = null;
  selectedPolicy = policyNumber;
  if (policyNumber && signedIn) registerContext().then(render);
  else render();
}

function choose(policyNumber) {
  const next = selectedPolicy === policyNumber ? null : policyNumber;
  if (active > 0) { deferredSelection = next; selectedPolicy = next; render(); return; }
  swap(next);
}

// ----------------------------------------------------------------- session --
async function signIn() {
  sessionStorage.removeItem(SESSION_KEY);
  signedIn = true;
  await registerBase();
  if (selectedPolicy) await registerContext();
  render();
}

function signOut() {
  sessionStorage.setItem(SESSION_KEY, 'out');
  signedIn = false;
  baseAbort?.abort(); baseAbort = null;
  contextAbort?.abort(); contextAbort = null;
  selectedPolicy = null;
  render();
}

// ------------------------------------------------------------ confirmation --
function askPolicyholder({ heading, rows, signal }) {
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
          <button type="button" class="go" data-act="yes">File claim</button>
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
  document.getElementById('who').textContent = signedIn ? policy.holder : 'signed out';
  document.getElementById('session-btn').textContent = signedIn ? 'Sign out' : 'Sign in';

  document.getElementById('policies').innerHTML = `
    <li data-id="${policy.policy_number}" aria-selected="${selectedPolicy === policy.policy_number}">
      <div class="pol-no">${policy.policy_number}</div>
      <div class="pol-meta">${esc(policy.product)} · valid ${policy.effective_from} to ${policy.effective_to}</div>
    </li>`;

  document.getElementById('claims').innerHTML = claims.length
    ? claims.map((c) => `<li><strong>${c.claim_id}</strong> · ${esc(c.category)} ·
        ${c.claimed.currency} ${c.claimed.amount} · payable ${c.payable.currency} ${c.payable.amount}
        · ${esc(c.status)}</li>`).join('')
    : '<li class="none">No claims filed.</li>';

  renderTools();
}

function renderTools() {
  const base = ['search', 'get_policy', 'list_claims', 'check_coverage'];
  const ctx = selectedPolicy && signedIn ? ['file_claim'] : [];
  const names = signedIn ? [...base, ...ctx] : [];

  document.getElementById('tool-list').innerHTML = names.map((n) => `
    <li class="${previousTools.includes(n) ? '' : 'appear'}">
      <span>${n}</span>
      ${ctx.includes(n) ? '<span class="pill ctx">contextual</span>' : ''}
      ${n === 'file_claim' ? '<span class="pill mut">mutation</span>' : ''}
      ${n === 'search' ? '<span class="pill">name collides</span>' : ''}
    </li>`).join('') || '<li style="color:var(--dim)">none — signed out</li>';
  previousTools = names;

  document.getElementById('tool-hint').textContent = !signedIn
    ? 'Signed out: this insurer has withdrawn its tools from the agent.'
    : deferredSelection !== undefined
      ? 'A tool call is running — the surface updates when it finishes.'
      : selectedPolicy
        ? 'file_claim exists because a policy is selected.'
        : 'Select the policy to expose the tools that act on it.';
}

// ------------------------------------------------------------------- boot ---
document.getElementById('policies').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-id]');
  if (li) choose(li.dataset.id);
});
document.getElementById('session-btn').addEventListener('click', () =>
  (signedIn ? signOut() : signIn()));

if (!mc) {
  document.body.insertAdjacentHTML('afterbegin',
    '<p style="background:#b4472f;color:#fff;margin:0;padding:8px 16px">document.modelContext ' +
    'is undefined — WebMCP is unavailable in this browser.</p>');
  render();
} else {
  if (signedIn) await registerBase();
  render();
}

if (window.parent !== window) {
  parent.postMessage({ pane: 'cover', origin: location.origin, ready: true }, WORKBENCH);
}
// Control channel for the headless e2e run only. Localhost-gated: a deployed pane
// ignores these messages entirely, so nothing can drive it remotely.
if (LOCAL) {
  addEventListener('message', (e) => {
    if (e.origin !== WORKBENCH || !e.data?.e2e) return;
    if (e.data.e2e === 'select') choose(e.data.id ?? 'NB-4471-TRV');
    if (e.data.e2e === 'signout') signOut();
  });
}
