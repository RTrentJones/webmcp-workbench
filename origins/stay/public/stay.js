// Kōyō Stay — an independent WebMCP origin.
//
// House style, deliberately at odds with Meridian Air: camelCase tool names,
// MM/DD/YYYY dates, and returns whose keys are camelCase too. Reconciling this with
// the airline's snake_case + ISO-8601 is the workbench's problem, which is the point.

const params = new URLSearchParams(location.search);
const WORKBENCH = params.get('workbench') ?? 'https://workbench.rtrentjones.dev';
const mc = document.modelContext;

// Test affordance for the headless end-to-end run. Deliberately restricted to
// localhost so a deployed link can never skip a human's approval.
const LOCAL = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
const AUTO_APPROVE = LOCAL && params.has('autoApprove');

// --------------------------------------------------------------- fixtures ---
const reservations = [
  {
    confirmationNumber: 'KY-88213',
    propertyName: 'Kōyō Ginza',
    city: 'Tokyo',
    checkInDate: '09/15/2026',        // MM/DD/YYYY, unlike the airline's ISO strings
    checkOutDate: '09/28/2026',
    roomType: 'Deluxe Twin',
    nightlyRateJpy: 41500,
    refundable: true,
  },
];

const cancellationPolicy = {
  'KY-88213': {
    freeChangesUntil: '09/12/2026',
    changeFeeJpy: 0,
    note: 'Date changes are free while the reservation stays within the same rate season.',
  },
};

// ------------------------------------------------------------------ state ---
const SESSION_KEY = 'koyo.session';
let signedIn = sessionStorage.getItem(SESSION_KEY) !== 'out';
let selectedReservation = null;

let running = 0;
let queuedSelection;                 // undefined = nothing queued
let baseAbort = null;
let contextAbort = null;

// Chrome below 153 kills in-flight executions when their tool is unregistered, so a
// click during a call queues the swap instead of performing it immediately.
const withTracking = (handler) => async (input, options) => {
  running += 1;
  try {
    return await handler(input ?? {}, options);
  } finally {
    running -= 1;
    if (running === 0 && queuedSelection !== undefined) {
      const next = queuedSelection;
      queuedSelection = undefined;
      swapContext(next);
    }
  }
};

// ----------------------------------------------------------- registration ---
async function registerBase() {
  baseAbort = new AbortController();
  const options = { exposedTo: [WORKBENCH], signal: baseAbort.signal };

  await mc.registerTool({
    name: 'findReservations',
    description: 'Find this guest\'s Kōyō Stay reservations. Optionally filter by city. ' +
                 'Dates in responses are MM/DD/YYYY.',
    inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
    annotations: { readOnlyHint: true },
    execute: withTracking(async ({ city }) => {
      const matches = reservations.filter((r) =>
        !city || r.city.toLowerCase() === String(city).toLowerCase());
      return JSON.stringify({ reservations: matches }, null, 2);
    }),
  }, options);

  await mc.registerTool({
    name: 'getReservation',
    description: 'Retrieve one reservation in full by its confirmation number.',
    inputSchema: {
      type: 'object',
      properties: { confirmationNumber: { type: 'string', description: 'e.g. KY-88213' } },
      required: ['confirmationNumber'],
    },
    annotations: { readOnlyHint: true },
    execute: withTracking(async ({ confirmationNumber }) => {
      const found = reservations.find((r) => r.confirmationNumber === confirmationNumber);
      return JSON.stringify(found ?? { error: 'notFound', confirmationNumber }, null, 2);
    }),
  }, options);
}

async function registerContext(confirmationNumber) {
  const reservation = reservations.find((r) => r.confirmationNumber === confirmationNumber);
  if (!reservation) return;

  contextAbort = new AbortController();
  const options = { exposedTo: [WORKBENCH], signal: contextAbort.signal };

  await mc.registerTool({
    name: 'checkCancellationPolicy',
    description: `Cancellation and change policy for ${confirmationNumber}.`,
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    execute: withTracking(async () =>
      JSON.stringify(cancellationPolicy[confirmationNumber] ?? { note: 'No policy on file.' }, null, 2)),
  }, options);

  await mc.registerTool({
    name: 'shiftDates',
    description: `Move the stay dates for ${confirmationNumber}. Changes the guest's ` +
                 'reservation and needs their approval. Dates are MM/DD/YYYY.',
    inputSchema: {
      type: 'object',
      properties: {
        newCheckInDate: { type: 'string', description: 'MM/DD/YYYY' },
        newCheckOutDate: { type: 'string', description: 'MM/DD/YYYY' },
      },
      required: ['newCheckInDate'],
    },
    annotations: { readOnlyHint: false, idempotentHint: false },
    execute: withTracking(async ({ newCheckInDate, newCheckOutDate }, { signal } = {}) => {
      const checkOut = newCheckOutDate ?? reservation.checkOutDate;

      const approved = await askGuest({
        heading: 'Change your stay dates?',
        rows: {
          Property: reservation.propertyName,
          Booking: confirmationNumber,
          From: `${reservation.checkInDate} → ${reservation.checkOutDate}`,
          To: `${newCheckInDate} → ${checkOut}`,
        },
        signal,
      });
      if (!approved) {
        return JSON.stringify({ status: 'declined_by_user', confirmationNumber }, null, 2);
      }

      reservation.checkInDate = newCheckInDate;
      reservation.checkOutDate = checkOut;
      render();
      return JSON.stringify({
        status: 'datesShifted',
        confirmationNumber,
        checkInDate: reservation.checkInDate,
        checkOutDate: reservation.checkOutDate,
      }, null, 2);
    }),
  }, options);
}

// ------------------------------------------------------------- selection ----
function swapContext(confirmationNumber) {
  contextAbort?.abort();
  contextAbort = null;
  selectedReservation = confirmationNumber;
  if (confirmationNumber && signedIn) registerContext(confirmationNumber).then(render);
  else render();
}

function choose(confirmationNumber) {
  const next = selectedReservation === confirmationNumber ? null : confirmationNumber;
  if (running > 0) { queuedSelection = next; selectedReservation = next; render(); return; }
  swapContext(next);
}

// --------------------------------------------------------------- session ----
async function signIn() {
  sessionStorage.removeItem(SESSION_KEY);
  signedIn = true;
  await registerBase();
  if (selectedReservation) await registerContext(selectedReservation);
  render();
}

function signOut() {
  sessionStorage.setItem(SESSION_KEY, 'out');
  signedIn = false;
  baseAbort?.abort(); baseAbort = null;
  contextAbort?.abort(); contextAbort = null;
  selectedReservation = null;
  render();
}

// ---------------------------------------------------------- confirmation ----
function askGuest({ heading, rows, signal }) {
  if (AUTO_APPROVE) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const host = document.getElementById('confirm-host');
    host.innerHTML = `
      <div class="confirm" role="dialog" aria-modal="true">
        <h4>${heading}</h4>
        <p class="origin">${location.origin}</p>
        <dl>${Object.entries(rows).map(([k, v]) =>
          `<dt>${k}</dt><dd>${esc(String(v))}</dd>`).join('')}</dl>
        <div class="row">
          <button type="button" class="go" data-act="yes">Confirm change</button>
          <button type="button" data-act="no">Keep as is</button>
        </div>
      </div>`;
    const done = () => { host.innerHTML = ''; signal?.removeEventListener('abort', onAbort); };
    const onAbort = () => { done(); reject(new DOMException('Aborted', 'AbortError')); };
    signal?.addEventListener('abort', onAbort);
    host.querySelector('[data-act="yes"]').onclick = () => { done(); resolve(true); };
    host.querySelector('[data-act="no"]').onclick = () => { done(); resolve(false); };
  });
}

// -------------------------------------------------------------- rendering ---
const esc = (s) => String(s).replace(/[&<>"]/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let previousTools = [];

function render() {
  document.body.classList.toggle('logged-out', !signedIn);
  document.getElementById('who').textContent = signedIn ? 'T. Jones' : 'signed out';
  document.getElementById('session-btn').textContent = signedIn ? 'Sign out' : 'Sign in';

  document.getElementById('reservations').innerHTML = reservations.map((r) => `
    <li data-id="${r.confirmationNumber}" aria-selected="${selectedReservation === r.confirmationNumber}">
      <div class="prop">${esc(r.propertyName)} · ${esc(r.city)}</div>
      <div class="dates">${r.checkInDate} → ${r.checkOutDate} · ${esc(r.roomType)}</div>
    </li>`).join('');

  // The hotel does not know about the airline. The conflict below is detected from
  // its own data only -- the agent is what connects the two facts.
  const conflict = document.getElementById('conflict');
  const arrival = reservations[0]?.checkInDate;
  conflict.hidden = arrival !== '09/15/2026';
  conflict.className = 'hint warn';
  conflict.textContent = 'Check-in is 09/15/2026. A later arrival would leave the first night unused.';

  renderTools();
}

function renderTools() {
  const base = ['findReservations', 'getReservation'];
  const ctx = selectedReservation && signedIn ? ['checkCancellationPolicy', 'shiftDates'] : [];
  const names = signedIn ? [...base, ...ctx] : [];

  document.getElementById('tool-list').innerHTML = names.map((n) => `
    <li class="${previousTools.includes(n) ? '' : 'appear'}">
      <span>${n}</span>
      ${ctx.includes(n) ? '<span class="pill ctx">contextual</span>' : ''}
      ${n === 'shiftDates' ? '<span class="pill mut">changes booking</span>' : ''}
    </li>`).join('') || '<li style="color:#8a7c66">none — signed out</li>';
  previousTools = names;

  document.getElementById('tool-hint').textContent = !signedIn
    ? 'Signed out: this property has withdrawn its tools from the agent.'
    : queuedSelection !== undefined
      ? 'A tool call is running — the surface updates when it finishes.'
      : selectedReservation
        ? 'Two extra tools exist because a reservation is selected.'
        : 'Select a reservation to expose the tools that act on it.';
}

// ------------------------------------------------------------------ boot ----
document.getElementById('reservations').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-id]');
  if (li) choose(li.dataset.id);
});
document.getElementById('session-btn').addEventListener('click', () =>
  (signedIn ? signOut() : signIn()));

if (!mc) {
  document.body.insertAdjacentHTML('afterbegin',
    '<p style="background:#a33;color:#fff;margin:0;padding:8px 18px">document.modelContext is ' +
    'undefined — WebMCP is unavailable in this browser.</p>');
  render();
} else {
  if (signedIn) await registerBase();
  render();
}

if (window.parent !== window) {
  parent.postMessage({ pane: 'stay', origin: location.origin, ready: true }, WORKBENCH);
}
// Control channel for the headless e2e run only. Localhost-gated: a deployed pane
// ignores these messages entirely, so nothing can drive it remotely.
if (LOCAL) {
  addEventListener('message', (e) => {
    if (e.origin !== WORKBENCH || !e.data?.e2e) return;
    if (e.data.e2e === 'select') choose(e.data.id ?? 'KY-88213');
    if (e.data.e2e === 'signout') signOut();
  });
}
