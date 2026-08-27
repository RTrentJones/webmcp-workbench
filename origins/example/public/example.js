// Cascade Books — the reference integration.
//
// This origin is not part of the travel story. It exists to show what joining a
// federated workbench actually costs a third party: one import, one call, and a
// revoke() on sign-out. Everything below the `federate(...)` call is ordinary page
// code that would exist anyway.
//
// Try it:  https://workbench.rtrentjones.dev/?add=https://example.rtrentjones.dev

// Local dev serves the workbench on :8791; deployed it is the real subdomain. A real
// third party would just hardcode the https URL.
const WORKBENCH_ORIGIN = location.hostname === 'localhost'
  ? 'http://localhost:8791' : 'https://workbench.rtrentjones.dev';
const { federate } = await import(`${WORKBENCH_ORIGIN}/federate.js`);

const orders = [
  { id: 'CB-2291', title: 'The Peregrine', status: 'shipped',   total: 18.0 },
  { id: 'CB-2318', title: 'Rings of Saturn', status: 'packing', total: 22.5 },
];

// ---- the entire integration ------------------------------------------------
const session = federate({
  tools: [
    {
      name: 'list_orders',
      description: 'List this customer\'s Cascade Books orders with status and total.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: async () => JSON.stringify({ orders }, null, 2),
    },
    {
      name: 'get_order',
      description: 'Look up one Cascade Books order by its id, e.g. CB-2291.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Order id' } },
        required: ['id'],
      },
      annotations: { readOnlyHint: true },
      execute: async ({ id }) => {
        const found = orders.find((o) => o.id === id);
        return JSON.stringify(found ?? { error: 'not_found', id }, null, 2);
      },
    },
  ],
});
// ---- that is all of it -----------------------------------------------------

document.getElementById('orders').innerHTML = orders.map((o) => `
  <li><span class="title">${o.title}</span>
      <span>${o.id} · ${o.status} · $${o.total.toFixed(2)}</span></li>`).join('');

const status = document.getElementById('status');
function paint(signedIn) {
  status.innerHTML = signedIn
    ? `Registered <code>${session.registered.join('</code>, <code>')}</code>, exposed only to
       <code>${session.exposedTo.join(', ')}</code>. No token was issued and nothing is stored.
       A workbench this origin did not name sees nothing here, even if it embeds this page.`
    : 'Signed out — <code>session.revoke()</code> withdrew every tool. Any agent holding them '
      + 'lost them at that moment, without a server being told.';
}
paint(true);

document.getElementById('signout').addEventListener('click', (e) => {
  session.revoke();
  paint(false);
  e.target.disabled = true;
});
