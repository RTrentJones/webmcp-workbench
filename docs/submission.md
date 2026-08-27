# Devpost submission text — draft

The brief asks four things explicitly. Each has its own heading below. Trim to fit the
form, but do not drop the limitations section: it is the most credible part.

---

## What it is

**Four independent origins. One agent. No aggregation server.**

A cancelled flight needs an airline, a hotel, a travel insurer and an expense system to
cooperate. Those four companies will never build APIs for each other, and nobody should
hand a central service all four sets of credentials.

The Federated WebMCP Workbench embeds four unrelated, independently-authenticated origins
as iframes with `allow="tools"`, and brokers their WebMCP tools onto its own top-level
surface so one agent can use all of them at once. Every call executes inside the origin
that owns it, under the user's own session. Nothing is proxied through a server, no token
is issued, and nothing is stored.

---

## Why this fits WebMCP specifically

Tool discovery in WebMCP is scoped to a **document tree**, not a browsing session. That is
deliberate — window-scoped tools would survive navigation unpredictably. The consequence is
that an embedding page with `allow="tools"` on its iframes is currently the only portable
construct that puts several independent origins into one tool-discovery scope. Four open
tabs do not do this. A conventional MCP server could not do it either without becoming
exactly the thing we are arguing against: a central service holding four sets of credentials.

And federation here is **not ambient** — we measured this rather than assuming it.
Discovery is gated on both sides: the child must register with `exposedTo: [workbench]`,
*and* the parent must call `getTools({ fromOrigins: [...] })`. A tool registered without
`exposedTo` stays invisible even with `allow="tools"` on the iframe. So the honest claim is
narrower than "the browser federates everything", and more interesting:

> Federation happens in the browser, under a **two-sided opt-in**, with no shared
> credential. Each provider names the workbench it is willing to be composed into — the way
> a user authorizes an OAuth client — except no token is ever issued, nothing is stored,
> and every call executes inside the origin that owns it.

---

## How it improves the human-agent experience

**The tool surface is selection-driven.** When you select an object in a pane, that pane's
registered tools change — the way a design tool's inspector changes with selection. Select
a flight segment and `rebook_segment` comes into existence; deselect and it is gone.

The principle: *an agent interface should expose what this user can do to this object in
this state right now, not everything the application implements.* It shrinks the agent's
choice space to what is currently meaningful, and it gives the human a direct, physical way
to steer what the agent is even able to do — without writing a permissions policy.

**Mutations confirm inside the origin that owns the data.** Rebooking a flight raises a
dialog in the airline's pane, in the airline's own typeface, naming the origin and the
affected resource. The workbench cannot approve on the user's behalf, because it never sees
that dialog. The security boundary is the same one the browser already enforces.

---

## What people and agents can do together that was hard before

Ask one question — *"my Tokyo flight got cancelled, sort out the knock-on effects"* — and a
single agent works across four companies that have no relationship with each other: reads
the cancelled segment, rebooks it, notices the hotel check-in no longer matches, shifts the
booking, checks the insurance policy, files a claim for the change fee, and books the cost
to the expense report.

Doing that before meant one of two things: a human doing it by hand across four tabs, or an
integrator holding credentials for all four. The first is tedious; the second is the thing
nobody should build.

The engineering that makes it work is the part N>1 forces and N=1 never shows:

- **Name collisions.** Two origins publish a tool called `search`. They are namespaced by
  origin, not by hoping two companies chose different words.
- **Convention drift.** One origin is `snake_case` with ISO-8601 dates; another is
  `camelCase` with `MM/DD/YYYY`; one returns money as `{amount, currency}`; one returns
  fixed-width **text** rather than JSON. There is deliberately no shared registration helper
  in the repo — four origins agreeing on conventions would make aggregation look easy in a
  way it never is.
- **Revocation.** Sign out of one pane and its tools disappear from the agent's surface in
  real time while its siblings keep working.

---

## How WebMCP was implemented

- Each origin calls `document.modelContext.registerTool(descriptor, { exposedTo, signal })`.
  Unregistration is `AbortSignal`-based, which makes both sign-out and selection changes a
  single `controller.abort()`.
- The workbench discovers with `getTools({ fromOrigins })` and re-registers each foreign
  tool as its own top-level tool. Brokering is necessary because, per the explainer, tools
  are exposed by default to "itself, same-origin documents in the same tree, and built-in
  browser agents" — and whether an iframe exposes to the built-in agent is still an open
  design question. It is also what makes the call log and call graph possible: every call
  routes through one page.
- The live inspector is driven by the `toolchange` event, not polling.
- Every origin sets `Origin-Agent-Cluster: ?1` (WebMCP is disabled in documents that are not
  origin-isolated) and a `frame-ancestors` policy naming the workbench.

Before writing any product code we built a three-origin harness that **measures** whether
cross-origin federation works, rather than assuming it. It is in `spike/`, with raw evidence,
and it found four places where our reading of the docs was wrong — including that
`document.modelContext === navigator.modelContext`, and that `executeTool`'s second argument
is required and must be a JSON *string* (an object throws `UnknownError`).

---

## Limitations

Stated plainly, because naming what a prototype cannot do is worth more than overclaiming.

- **WebMCP has no ambient cross-origin discovery, by design.** A bystander origin cannot be
  federated. Each pane must name the workbench in `exposedTo` in advance. This demo works
  because we control all four origins; a real deployment needs each provider to opt in.
- **Cross-tab federation is not a portable primitive.** Tool scope is the document tree. An
  extension-mediated version is the natural next step but is not shippable as a live URL.
- **The panes are fixtures.** The federation, the gating, the provenance and the revocation
  are real. The airline is not.
- **The observability gap is the real contribution, and it is a prototype.** A user whose
  agent has been handed a dozen tools by four origins has no browser-level view of who gave
  it what, which of those can change something, or how to take one back. The inspector rail
  is a sketch of UI the browser itself is missing — not a proposal we have standardised.

## Prior art

Chrome ships an official demo, `page-agent`, which reads tools from **one** cross-origin
iframe and drives them from a chat panel. The core mechanism is prior art, published by the
people who wrote the spec, and we say so rather than let a judge discover it. What is not
done anywhere we could find is N origins at once, the problems only N creates, the
selection-driven surface, and the provenance rail.

## Links

- Live: https://workbench.rtrentjones.dev/
- Repo: https://github.com/RTrentJones/webmcp-workbench
- The four origins: air / stay / cover / expense `.rtrentjones.dev`
