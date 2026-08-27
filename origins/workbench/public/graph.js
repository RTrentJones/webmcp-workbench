// Call graph — plain SVG, no library.
//
// The agent talks only to this page; this page talks to four origins. That shape is
// the argument, so the graph draws it literally: agent → workbench → origin, with
// one arc per call in the order they happened. Mutations are drawn heavier and in
// the mutation colour, because "which of these changed something" is the question a
// user actually has.

const W = 314;
const NODE_H = 26;
const GAP = 9;
const LEFT_X = 8;
const MID_X = 104;
const RIGHT_X = 208;

export function renderGraph(entries) {
  const host = document.getElementById('graph');

  if (!entries.length) {
    host.innerHTML = '<p class="empty" style="margin:0">no calls yet — the graph draws itself as the agent works</p>';
    return;
  }

  // One row per origin that has actually been called, in first-contact order.
  const origins = [];
  for (const e of entries) {
    if (!origins.some((o) => o.origin === e.origin)) {
      origins.push({ origin: e.origin, label: e.label, color: e.color, calls: [] });
    }
    origins.find((o) => o.origin === e.origin).calls.push(e);
  }

  const rowH = NODE_H + GAP;
  const height = Math.max(origins.length * rowH + 16, 96);
  const midY = height / 2;

  const originNodes = origins.map((o, i) => {
    const y = 8 + i * rowH;
    const cy = y + NODE_H / 2;
    const mutations = o.calls.filter((c) => c.mutation).length;
    return `
      <rect x="${RIGHT_X}" y="${y}" width="${W - RIGHT_X - 8}" height="${NODE_H}" rx="5"
            fill="${o.color}1f" stroke="${o.color}" stroke-width="1"/>
      <text x="${RIGHT_X + 8}" y="${cy + 3.5}" font-size="10" fill="#e6edf3"
            font-family="ui-monospace, monospace">${short(o.origin)}</text>
      <text x="${W - 12}" y="${cy + 3.5}" font-size="9.5" fill="${o.color}"
            text-anchor="end" font-family="ui-monospace, monospace">${o.calls.length}${mutations ? `·${mutations}✎` : ''}</text>`;
  }).join('');

  // Arcs: workbench → origin, one per call, most recent highlighted.
  const lastId = entries[entries.length - 1].id;
  const arcs = origins.flatMap((o, i) => {
    const cy = 8 + i * rowH + NODE_H / 2;
    return o.calls.map((c, n) => {
      const spread = (n - (o.calls.length - 1) / 2) * 2.2;
      const cx = (MID_X + RIGHT_X) / 2;
      const isLast = c.id === lastId;
      const stroke = c.status === 'error' ? '#f87171'
                   : c.status === 'denied' ? '#ff9f6b'
                   : c.mutation ? '#ff9f6b' : o.color;
      return `<path d="M ${MID_X + 56} ${midY} Q ${cx} ${(midY + cy) / 2 + spread} ${RIGHT_X} ${cy}"
        fill="none" stroke="${stroke}" stroke-width="${c.mutation ? 1.8 : 1}"
        opacity="${isLast ? 1 : 0.42}" ${c.status === 'denied' ? 'stroke-dasharray="3 2"' : ''}/>`;
    });
  }).join('');

  host.innerHTML = `
    <svg viewBox="0 0 ${W} ${height}" role="img"
         aria-label="Call graph: agent to workbench to ${origins.length} origins">
      <line x1="${LEFT_X + 44}" y1="${midY}" x2="${MID_X}" y2="${midY}"
            stroke="#3a4757" stroke-width="1"/>
      <rect x="${LEFT_X}" y="${midY - 13}" width="44" height="26" rx="5"
            fill="#1e2733" stroke="#3a4757"/>
      <text x="${LEFT_X + 22}" y="${midY + 3.5}" font-size="9.5" fill="#8b98a9"
            text-anchor="middle" font-family="ui-monospace, monospace">agent</text>

      ${arcs}

      <rect x="${MID_X}" y="${midY - 13}" width="56" height="26" rx="5"
            fill="#1a2230" stroke="#6ea8fe"/>
      <text x="${MID_X + 28}" y="${midY + 3.5}" font-size="9.5" fill="#6ea8fe"
            text-anchor="middle" font-family="ui-monospace, monospace">workbench</text>

      ${originNodes}
    </svg>
    <p class="note" style="margin:8px 0 0">
      ${entries.length} call${entries.length === 1 ? '' : 's'} ·
      ${entries.filter((e) => e.mutation).length} mutation${entries.filter((e) => e.mutation).length === 1 ? '' : 's'} ·
      ${origins.length} origin${origins.length === 1 ? '' : 's'} touched
    </p>`;
}

const short = (origin) => new URL(origin).host.split('.')[0];
