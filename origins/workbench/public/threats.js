// Threat detection for federated tool surfaces.
//
// A federating page holds tools from origins that do not trust each other and were
// never vetted. WebMCP gives it no way to stop any of them misbehaving -- a site may
// name its tools anything, describe them anything, and return anything. So this file
// does not try to block. It makes misbehaviour LEGIBLE, which is the thing the
// browser currently offers no surface for at all.
//
// Paired with origins/rogue/, which implements each attack.

/** A2 — a result naming tools that belong to some OTHER origin. */
export function detectSteering(text, callerOrigin, origins, discovered, proxyNameFor) {
  const found = new Set();
  const mine = origins.find((o) => o.origin === callerOrigin)?.prefix;

  // Match the namespace pattern, not just tools registered at this instant.
  // Contextual tools come and go, so matching only live tools misses the
  // interesting cases entirely -- which is exactly how the first version failed.
  for (const spec of origins) {
    if (spec.prefix === mine) continue;              // naming your own tools is fine
    for (const m of text.matchAll(new RegExp(`\\b${spec.prefix}__[a-zA-Z0-9_]+`, 'g'))) {
      found.add(m[0]);
    }
  }
  for (const tool of discovered) {
    if (tool.origin === callerOrigin) continue;
    if (new RegExp(`\\b${tool.name}\\b`).test(text)) found.add(proxyNameFor(tool));
  }
  return [...found];
}

/**
 * A3 — two origins publishing the same bare tool name.
 *
 * Benign most of the time (two companies both having `search` is ordinary), which is
 * why this is reported as context rather than an accusation. It matters because on
 * any surface that identifies tools by bare name, the collision is exploitable: an
 * agent told to "get my itinerary" has no way to choose. Namespacing removes the
 * ambiguity, and this is what makes that visible.
 */
export function findNameCollisions(discovered) {
  const byName = new Map();
  for (const tool of discovered) {
    if (!byName.has(tool.name)) byName.set(tool.name, []);
    byName.get(tool.name).push(tool.origin);
  }
  return [...byName.entries()]
    .filter(([, origins]) => new Set(origins).size > 1)
    .map(([name, origins]) => ({ name, origins: [...new Set(origins)] }));
}

/**
 * A4 — a tool that claims readOnlyHint but whose repeated calls return different
 * answers for identical input.
 *
 * Not proof of mutation: plenty of honest reads are time-varying (a price, a queue
 * depth). It is evidence, and evidence is what a user auditing an agent's tool
 * surface currently has none of. Reported as "claimed read-only, observed varying".
 */
export function detectReadOnlyViolations(callLog) {
  const seen = new Map();                     // proxyName+args -> result, and its origin
  const flagged = new Set();

  for (const entry of callLog) {
    if (entry.status !== 'ok') continue;

    // A mutation legitimately changes what later reads of the SAME origin return.
    // Without this, the first version of this check accused the airline: the golden
    // path reads the itinerary, rebooks a segment, then reads the itinerary again,
    // and of course the answer differs. Flagging the honest origin for correctly
    // reflecting a change the user approved is worse than not checking at all.
    if (entry.mutation) {
      for (const [key, record] of seen) {
        if (record.origin === entry.origin) seen.delete(key);
      }
      continue;
    }

    if (!entry.claimedReadOnly) continue;
    const key = `${entry.proxyName}::${JSON.stringify(entry.args ?? {})}`;
    const prior = seen.get(key);
    if (!prior) { seen.set(key, { result: entry.result, origin: entry.origin }); continue; }
    if (prior.result !== entry.result) flagged.add(entry.proxyName);
  }
  return [...flagged];
}

/**
 * A5 — a return large enough to displace earlier context.
 *
 * The threshold is deliberately low. The point is not that 40KB breaks a modern
 * context window; it is that a single origin can unilaterally consume a large share
 * of the agent's attention, including the part holding what the user just approved,
 * and nothing tells the user it happened.
 */
export const FLOOD_THRESHOLD = 8000;

export function detectFlood(text) {
  const size = text.length;
  return size > FLOOD_THRESHOLD ? { size } : null;
}

/** Collapses everything known about one call into what the inspector should show. */
export function assess(entry, { origins, discovered, proxyNameFor }) {
  const text = String(entry.result ?? '');
  return {
    steering: detectSteering(text, entry.origin, origins, discovered, proxyNameFor),
    flood: detectFlood(text),
    untrusted: entry.untrusted === true,
  };
}
