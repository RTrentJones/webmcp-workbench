// Cross-origin synthesis.
//
// The workbench does not just route calls. As the agent works, this file assembles
// one trip out of four origins that agree on nothing:
//
//   Meridian Air      ISO-8601 with offset      "2026-09-15T11:35:00-07:00"
//   Kōyō Stay         MM/DD/YYYY, no time       "09/15/2026"
//   Northbridge       ISO calendar date          "2026-09-14"
//   LedgerOne         fixed-width TEXT rows      " 1  2026-09-14  Airfare …"
//
// Nobody normalises this for you. There is no shared schema, no registry, no
// agreement between these companies -- and there never will be. Reconciling it is
// the actual work of federation, and it only exists at N>1.
//
// The payoff is the conflict check at the bottom: the airline knows when you land,
// the hotel knows when your room opens, and NEITHER can see the other. Only
// something holding both can notice that a rebooked flight strands the first night.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** MM/DD/YYYY → Date at local midnight. The hotel has no concept of time of day. */
function fromUsDate(text) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(text).trim());
  if (!m) return null;
  return new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
}

const fromIso = (text) => {
  const d = new Date(text);
  return Number.isNaN(d.valueOf()) ? null : d;
};

// Two origins mean two different KINDS of date, and this is the subtlest part of
// the whole project.
//
//   The hotel's "09/15/2026" is a CALENDAR DATE in Tokyo. It has no time and no zone;
//   the room opens on that local day.
//   The airline's "2026-09-16T15:20:00+09:00" is an INSTANT. It denotes one moment.
//
// Converting the instant into a Date and reading .getDate() answers in the VIEWER's
// timezone -- so the same landing reads as Sep 16 in Tokyo and Sep 15 in California,
// and the "unused night" appears or vanishes depending on where the user happens to
// be sitting. That is not a rounding error, it is the wrong question.
//
// The ISO string already carries the local calendar date at its own offset, as its
// first ten characters. For calendar comparisons we use that, never a converted Date.
const isoCalendarDate = (text) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(text));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};

const usCalendarDate = (text) => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(text).trim());
  return m ? `${m[3]}-${m[1]}-${m[2]}` : null;
};

/** Whole days between two YYYY-MM-DD strings, timezone-free by construction. */
function calendarDaysBetween(a, b) {
  const toUtc = (s) => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((toUtc(a) - toUtc(b)) / 86400000);
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

// ------------------------------------------------------------- extraction ---
// One reader per origin, because one reader per origin is what reality requires.

function readAir(result, out) {
  const data = parseJson(result);
  if (!data) return;
  const segments = data.segments ?? (data.segment_id ? [data] : []);
  for (const s of segments) {
    if (!s.departs_at) continue;
    out.push({
      when: fromIso(s.departs_at),
      until: s.arrives_at ? fromIso(s.arrives_at) : null,
      untilLocal: s.arrives_at ? isoCalendarDate(s.arrives_at) : null,
      originKey: 'air',
      kind: s.status === 'cancelled' ? 'cancelled' : 'flight',
      title: `${s.flight} ${s.from} → ${s.to}`,
      detail: s.status === 'cancelled' ? (s.note ?? 'cancelled')
            : s.arrives_at ? `lands ${stamp(fromIso(s.arrives_at))}` : '',
      key: `air:${s.segment_id}`,
    });
  }
  if (data.status === 'rebooked' && data.new_departure) {
    out.push({
      when: fromIso(data.new_departure),
      until: data.arrives_at ? fromIso(data.arrives_at) : null,
      untilLocal: data.arrives_at ? isoCalendarDate(data.arrives_at) : null,
      originKey: 'air', kind: 'flight', title: 'Rebooked departure',
      detail: data.arrives_at ? `lands ${stamp(fromIso(data.arrives_at))}` : '',
      key: `air:rebooked:${data.segment_id}`,
    });
  }
}

function readStay(result, out) {
  const data = parseJson(result);
  if (!data) return;
  const list = data.reservations ?? (data.confirmationNumber ? [data] : []);
  for (const r of list) {
    const checkIn = fromUsDate(r.checkInDate);
    const checkOut = fromUsDate(r.checkOutDate);
    if (!checkIn) continue;
    out.push({
      when: checkIn, until: checkOut, originKey: 'stay', kind: 'stay',
      whenLocal: usCalendarDate(r.checkInDate),
      title: `${r.propertyName} — check in`,
      detail: `${r.roomType ?? ''} · ${r.confirmationNumber}`.trim(),
      key: `stay:${r.confirmationNumber}`,
    });
  }
  if (data.status === 'datesShifted') {
    const checkIn = fromUsDate(data.checkInDate);
    if (checkIn) {
      out.push({
        when: checkIn, until: fromUsDate(data.checkOutDate), originKey: 'stay',
        whenLocal: usCalendarDate(data.checkInDate),
        kind: 'stay', title: 'Stay moved — check in',
        detail: data.confirmationNumber, key: `stay:shift:${data.confirmationNumber}`,
      });
    }
  }
}

function readCover(result, out) {
  const data = parseJson(result);
  if (!data?.claim_id || !data.filed_on) return;
  out.push({
    when: fromIso(`${data.filed_on}T00:00:00`), until: null, originKey: 'cover',
    kind: 'claim', title: `Claim ${data.claim_id} filed`,
    detail: `${data.category} · ${data.payable.currency} ${data.payable.amount} payable ` +
            `(after ${data.excess.currency} ${data.excess.amount} excess)`,
    key: `cover:${data.claim_id}`,
  });
}

/** LedgerOne returns a fixed-width table. Parsing text is the price of federation. */
function readExpense(result, out) {
  const lines = String(result).split('\n');
  for (const line of lines) {
    const m = /^\s*(\d+)\s+(\d{4}-\d{2}-\d{2})\s+(\S+)\s+(.{1,16}?)\s{2,}([\d.]+)\s*$/.exec(line);
    if (!m) continue;
    const when = fromIso(`${m[2]}T00:00:00`);
    if (!when) continue;
    out.push({
      when, until: null, originKey: 'expense', kind: 'expense',
      title: `${m[3]} — ${m[4].trim()}`,
      detail: `$${Number(m[5]).toFixed(2)}`,
      key: `expense:${m[1]}:${m[2]}:${m[5]}`,
    });
  }
}

const READERS = { air: readAir, stay: readStay, cover: readCover, expense: readExpense };

// -------------------------------------------------------------- assembly ----
export function synthesize(callLog) {
  const events = [];
  for (const entry of callLog) {
    if (entry.status !== 'ok' || !entry.result) continue;
    // A hostile origin contributes nothing to the trip. Its output is evidence,
    // not itinerary -- see the steering flag in the call log.
    READERS[entry.ownerKey]?.(entry.result, events);
  }

  // Later facts win: a rebooked flight supersedes the cancelled one on the same day.
  const byKey = new Map();
  for (const e of events) {
    if (!e.when) continue;
    byKey.set(e.key, e);
  }
  const merged = [...byKey.values()].sort((a, b) => a.when - b.when);

  return { events: merged, conflicts: findConflicts(merged) };
}

/**
 * The cross-origin question neither party can answer alone: does the traveller land
 * after their room opens? The airline has no idea a hotel exists.
 */
function findConflicts(events) {
  const conflicts = [];
  const checkIn = events.filter((e) => e.kind === 'stay')
    .sort((a, b) => b.when - a.when)[0];

  // Which flight is the *inbound* one? Not the latest -- that is the flight home,
  // and comparing it to check-in produces a nonsense "13 unused nights". The
  // relevant leg is the arrival nearest the start of the stay, and only if it is
  // near enough to plausibly be the same journey. Outside that window we know the
  // outbound leg simply has not been read yet, and claiming a conflict would be
  // worse than staying quiet.
  const WINDOW_DAYS = 7;
  const arrival = !(checkIn?.whenLocal) ? null : events
    .filter((e) => e.kind === 'flight' && e.untilLocal)
    .map((e) => ({ e, gap: Math.abs(calendarDaysBetween(e.untilLocal, checkIn.whenLocal)) }))
    .filter(({ gap }) => gap <= WINDOW_DAYS)
    .sort((a, b) => a.gap - b.gap)[0]?.e;

  if (arrival?.untilLocal && checkIn?.whenLocal) {
    const nights = calendarDaysBetween(arrival.untilLocal, checkIn.whenLocal);
    if (nights > 0) {
      conflicts.push({
        severity: 'warn',
        title: `${nights} unused night${nights === 1 ? '' : 's'}`,
        detail: `Landing ${stamp(arrival.until)} but the room opens ${stamp(checkIn.when)}. ` +
                'Neither origin can see this — the airline does not know the hotel exists.',
      });
    } else if (nights < 0) {
      conflicts.push({
        severity: 'bad',
        title: 'Arriving after check-out',
        detail: `Landing ${stamp(arrival.until)}, stay ends ${stamp(checkIn.when)}.`,
      });
    }
  }
  return conflicts;
}

export function stamp(d) {
  if (!d) return '';
  const time = (d.getHours() || d.getMinutes())
    ? ` ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    : '';
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${time}`;
}
