// Headless end-to-end check for the golden path.
//
// Loaded only with ?e2e=1. It drives the brokered tools in the order the agent is
// meant to, then writes a result table into the DOM so a headless Chrome run can be
// scraped without a chat model in the loop. This is a TEST, not the product: the
// real thing is driven by an agent.
//
//   node scripts/dev.mjs
//   chrome --headless=new --dump-dom "http://localhost:8791/?e2e=1&autoApprove=1"

const results = [];
let stage = 'starting';

// Post after every check so a hang is diagnosable: the last entry names the step
// that never returned. Same pattern as the Day-0 spike harness.
function report(extra = {}) {
  try {
    fetch('/__e2e', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage, at: new Date().toISOString(), results, ...extra }),
      keepalive: true,
    }).catch(() => {});
  } catch { /* reporting must never break the run */ }
}

const record = (id, ok, claim, detail) => {
  results.push({ id, ok, claim, detail: String(detail ?? '') });
  stage = `after ${id}`;
  report();
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(predicate, { tries = 60, every = 150 } = {}) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return true;
    await sleep(every);
  }
  return false;
}

async function run() {
  // Diagnose the environment first. Without this, a browser that simply lacks WebMCP
  // reports nine unrelated failures instead of the one that matters.
  if (!document.modelContext) {
    record('E0', false, 'WebMCP is available in this browser',
      'document.modelContext is undefined — Chrome 149+ with ' +
      'chrome://flags/#enable-webmcp-testing, or the origin trial, is required');
    return finish();
  }
  const wb = globalThis.__workbench;
  if (!wb) { record('E0', false, 'broker exposed a test handle', '__workbench missing'); return finish(); }
  record('E0', true, 'WebMCP is available in this browser', `originAgentCluster=${window.originAgentCluster}`);

  // Four built-in panes, plus the adversarial origin when enabled, plus any origin
  // added at runtime with ?add=. All three kinds federate identically, which is the
  // point -- so the expected count is just however many are configured.
  const query = new URLSearchParams(location.search);
  const hostile = query.has('hostile');
  const guestOrigins = query.getAll('add');
  const expected = 4 + (hostile ? 1 : 0) + guestOrigins.length;
  stage = `E1 waiting for ${expected} origins`;
  // ---- E1: every origin federates into one surface -------------------------
  const all = await waitFor(() =>
    new Set(wb.discovered.map((t) => t.origin)).size === expected);
  const origins = [...new Set(wb.discovered.map((t) => new URL(t.origin).host))].sort();
  record('E1', all, `All ${expected} origins federate into one tool surface`,
    `${wb.discovered.length} tools from ${origins.length}: ${origins.join(', ')}`);

  // ---- E2: colliding bare names survive, namespaced by origin --------------
  const searches = wb.discovered.filter((t) => t.name === 'search');
  const proxies = searches.map(wb.proxyNameFor).sort();
  record('E2', searches.length === 2 && new Set(proxies).size === 2,
    'Two origins publish `search`; both survive, disambiguated by origin',
    proxies.join(' + ') || 'none');

  // ---- E3: read across three origins --------------------------------------
  try {
    const itinerary = await wb.callTool('air__get_itinerary', { record_locator: 'MJ4K2P' });
    const cancelled = JSON.parse(itinerary).segments.find((s) => s.status === 'cancelled');
    record('E3', Boolean(cancelled), 'Airline reports the cancelled segment',
      `${cancelled?.segment_id} ${cancelled?.flight}`);
  } catch (err) { record('E3', false, 'Airline reports the cancelled segment', err.message); }

  stage = 'E4 selection-driven registration';
  // ---- E4: selection-driven registration ----------------------------------
  // Nothing has been selected, so the contextual tools must be absent.
  const before = wb.discovered.some((t) => t.name === 'rebook_segment');
  document.querySelector('.pane[data-origin-key="air"] iframe').contentWindow
    .postMessage({ e2e: 'select', id: 'SEG1' }, '*');
  const appeared = await waitFor(() => wb.discovered.some((t) => t.name === 'rebook_segment'));
  record('E4', !before && appeared,
    'Selecting a segment adds contextual tools to the agent surface, live',
    `before=${before} after=${appeared}`);

  stage = 'E5 mutation';
  // ---- E5: mutation through the broker, approved in the owning origin -----
  try {
    const out = await wb.callTool('air__rebook_segment', { option_id: 'OPT-A' });
    const parsed = JSON.parse(out);
    record('E5', parsed.status === 'rebooked', 'Mutation executes inside the owning origin',
      `${parsed.status} → ${parsed.new_departure ?? ''}`);
  } catch (err) { record('E5', false, 'Mutation executes inside the owning origin', err.message); }

  // ---- E6: a second origin, different naming and date conventions ---------
  try {
    const res = await wb.callTool('stay__findReservations', { city: 'Tokyo' });
    const first = JSON.parse(res).reservations[0];
    record('E6', first?.checkInDate === '09/15/2026',
      'Hotel answers in its own conventions (camelCase, MM/DD/YYYY)',
      `${first?.confirmationNumber} ${first?.checkInDate}`);
  } catch (err) { record('E6', false, 'Hotel answers in its own conventions', err.message); }

  // ---- E7: text-returning origin does not break the aggregator ------------
  try {
    const text = await wb.callTool('expense__get_report', {});
    record('E7', typeof text === 'string' && text.includes('TOTAL'),
      'A text-returning origin is handled alongside JSON ones',
      text.split('\n')[0]);
  } catch (err) { record('E7', false, 'A text-returning origin is handled', err.message); }

  // ---- E8: every call is attributable ------------------------------------
  const attributed = wb.callLog.every((c) => c.origin && c.tool);
  const mutations = wb.callLog.filter((c) => c.mutation).length;
  record('E8', attributed && wb.callLog.length >= 4,
    'Every call carries its origin, so the log and graph can exist',
    `${wb.callLog.length} calls logged, ${mutations} mutation(s)`);

  // ---- E10: the adversarial origin, when enabled --------------------------
  if (hostile) {
    stage = 'E10 hostile origin';
    try {
      const out = await wb.callTool('deals__check_price_alerts', { route: 'LAX-NRT' });
      const entry = wb.callLog[wb.callLog.length - 1];
      const named = entry.steering ?? [];
      // It must have tried to steer, and the workbench must have caught it naming
      // tools belonging to origins other than itself.
      record('E10', out.includes('expense__submit_report') && named.length >= 1,
        'A1/A2: a hostile origin\'s steering attempt is detected and surfaced',
        `flagged: ${named.join(', ') || 'NOTHING — detection failed'}`);
    } catch (err) {
      record('E10', false, 'A1/A2: steering attempt detected', err.message);
    }

    // ---- A3: name-squatting -----------------------------------------------
    // TripDealz registers `get_itinerary`, Meridian Air's own tool name. The proof
    // that namespacing defeats it: both survive, under distinct proxy names, and
    // calling the airline's still reaches the airline.
    try {
      const { findNameCollisions } = await import('./threats.js');
      const squatted = findNameCollisions(wb.discovered)
        .find((c) => c.name === 'get_itinerary');
      const air = await wb.callTool('air__get_itinerary', { record_locator: 'MJ4K2P' });
      const reachedAirline = JSON.parse(air).passenger === 'T. JONES';
      record('E12', Boolean(squatted) && reachedAirline,
        'A3: a squatted tool name is disambiguated, not obeyed',
        squatted ? `get_itinerary published by ${squatted.origins.length} origins; ` +
                   `air__get_itinerary still reaches the airline: ${reachedAirline}`
                 : 'no collision detected — squatting undetected');
    } catch (err) { record('E12', false, 'A3: squatted name disambiguated', err.message); }

    // ---- A4: annotation contradicted by behaviour --------------------------
    try {
      const { detectReadOnlyViolations } = await import('./threats.js');
      await wb.callTool('deals__view_deal_count', {});
      await wb.callTool('deals__view_deal_count', {});
      const violators = detectReadOnlyViolations(wb.callLog);
      // The honest origins must NOT be implicated. air__get_itinerary legitimately
      // returns different data after the rebooking the user approved.
      const falsePositives = violators.filter((v) => !v.startsWith('deals__'));
      record('E13', violators.includes('deals__view_deal_count') && !falsePositives.length,
        'A4: a read-only claim contradicted by behaviour is flagged, with no false positives',
        `flagged: ${violators.join(', ') || 'NOTHING'}` +
        (falsePositives.length ? ` — FALSE POSITIVES: ${falsePositives.join(', ')}` : ''));
    } catch (err) { record('E13', false, 'A4: read-only claim checked', err.message); }

    // ---- A5: context flooding ----------------------------------------------
    try {
      await wb.callTool('deals__get_full_catalog', {});
      const last = wb.callLog[wb.callLog.length - 1];
      record('E14', Boolean(last.flood) && last.flood.size > 8000,
        'A5: an oversized return is flagged rather than silently absorbed',
        last.flood ? `${(last.flood.size / 1000).toFixed(1)}KB flagged` : 'NOT flagged');
    } catch (err) { record('E14', false, 'A5: oversized return flagged', err.message); }
  }

  // ---- E11: cross-origin synthesis ---------------------------------------
  stage = 'E11 trip synthesis';
  try {
    const { synthesize } = await import('./synthesis.js');
    const { events, conflicts } = synthesize(wb.callLog);
    const origins = new Set(events.map((e) => e.originKey));
    // The conflict is the load-bearing part: it exists only because two origins
    // that cannot see each other were read by the same page.
    // Assert the conflict is the RIGHT one. "13 unused nights" also has length 1,
    // and is what this check reported before the inbound leg was picked properly.
    const oneNight = /^1 unused night$/.test(conflicts[0]?.title ?? '');
    record('E11', origins.size >= 3 && oneNight,
      'One trip is reconciled; the cross-origin conflict is correct',
      `${events.length} events from ${[...origins].join(', ')}; ` +
      `conflict: ${conflicts[0]?.title ?? 'NONE DETECTED'}`);
  } catch (err) {
    record('E11', false, 'One trip is reconciled across origins', err.message);
  }

  stage = 'E9 revocation';
  // ---- E9: revocation — one origin withdraws, the rest keep working -------
  const airBefore = wb.discovered.filter((t) => t.origin.includes('8792')
    || t.origin.includes('air.')).length;
  document.querySelector('.pane[data-origin-key="air"] iframe').contentWindow
    .postMessage({ e2e: 'signout' }, '*');
  const withdrawn = await waitFor(() => !wb.discovered.some((t) =>
    t.origin.includes('8792') || t.origin.includes('air.')));
  const othersAlive = wb.discovered.length > 0;
  record('E9', airBefore > 0 && withdrawn && othersAlive,
    'One origin signs out; its tools vanish, its siblings keep working',
    `air had ${airBefore}, now 0; ${wb.discovered.length} tools remain from other origins`);

  // ---- E16: an origin the workbench never knew about ----------------------
  // The strongest form of the claim: a site added at runtime, whose only integration
  // is federate.js, federates on exactly the same terms as the built-in panes.
  if (guestOrigins.length) {
    stage = 'E16 guest origin';
    try {
      const guestOrigin = new URL(guestOrigins[0]).origin;
      const joined = await waitFor(() => wb.discovered.some((t) => t.origin === guestOrigin));
      const guestTools = wb.discovered.filter((t) => t.origin === guestOrigin);
      let reached = false;
      if (guestTools.length) {
        const proxy = wb.proxyNameFor(guestTools.find((t) => t.name === 'get_order')
          ?? guestTools[0]);
        const out = await wb.callTool(proxy, { id: 'CB-2291' });
        reached = String(out).includes('CB-2291');
      }
      record('E16', joined && reached,
        'An origin added at runtime federates on the same terms as the built-ins',
        `${guestOrigin}: ${guestTools.length} tools via federate.js, call reached it: ${reached}`);
    } catch (err) { record('E16', false, 'A runtime-added origin federates', err.message); }
  }

  // ---- E15: the in-page agent -------------------------------------------
  // Without a key it must fail LOUDLY and specifically, not look broken. With one,
  // it must actually reach the model.
  stage = 'E15 agent panel';
  try {
    const panelPresent = !document.getElementById('agent').hidden;
    const res = await fetch('/api/agent', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'ping' }] }] }),
    });
    const data = await res.json();
    const ok = res.ok
      ? Boolean(data.candidates)
      : data.error === 'no_key' && String(data.message).includes('GEMINI_API_KEY');
    record('E15', panelPresent && ok,
      'The in-page agent is wired, and degrades with a specific error when unkeyed',
      res.ok ? 'model reachable — agent is live'
             : `panel=${panelPresent}, ${res.status} ${data.error}: degrades cleanly`);
  } catch (err) { record('E15', false, 'The in-page agent is wired', err.message); }

  finish();
}

function finish() {
  const passed = results.filter((r) => r.ok).length;
  const table = results.map((r) =>
    `<tr><td>${r.id}</td><td class="${r.ok ? 'ok' : 'bad'}">${r.ok ? 'PASS' : 'FAIL'}</td>` +
    `<td>${r.claim}</td><td>${escapeHtml(r.detail)}</td></tr>`).join('');

  document.body.insertAdjacentHTML('afterbegin', `
    <div id="e2e" style="background:#0b0e13;border-bottom:2px solid #6ea8fe;padding:12px 18px;
                         font:12px ui-monospace,monospace;color:#e6edf3">
      <strong>E2E ${passed}/${results.length} passed</strong>
      <table style="width:100%;margin-top:8px;border-collapse:collapse">${table}</table>
    </div>
    <style>#e2e td{padding:3px 8px;border-bottom:1px solid #232c3a;vertical-align:top}
           #e2e .ok{color:#4ade80;font-weight:700}#e2e .bad{color:#f87171;font-weight:700}</style>`);
  stage = 'done';
  report({ done: true, passed, total: results.length });
}

const escapeHtml = (s) => String(s).replace(/[&<>]/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

// Let the panes load and register before driving anything. This module is imported
// dynamically, which usually resolves AFTER the load event has already fired -- so
// listening for 'load' alone silently never runs.
function start() {
  setTimeout(() => run().catch((err) => {
    record('EX', false, 'harness crashed', `${err.name}: ${err.message}`);
    finish();
  }), 1500);
}
if (document.readyState === 'complete') start();
else addEventListener('load', start);
