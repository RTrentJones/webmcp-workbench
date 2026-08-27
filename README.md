# Federated WebMCP Workbench

**Four independent origins. One agent. No aggregation server.**

A cancelled flight needs an airline, a hotel, a travel insurer and an expense system to cooperate.
Those four companies will never build APIs for each other, and nobody should hand a central service
all four sets of credentials.

This is what that looks like when the **browser** is the integration layer instead.

The workbench embeds four unrelated, independently-authenticated origins as iframes with
`allow="tools"`, and brokers their WebMCP tools onto its own top-level surface so a single agent can
use all of them at once. Every call executes inside the origin that owns it, under the user's own
session. Nothing is proxied through a server. No token is issued and nothing is stored.

**Live:** <https://workbench.rtrentjones.dev/> — needs Chrome 149+ (see [Requirements](#requirements)).

> Built for the [WebMCP Challenge](https://webmcp.devpost.com/). The federation is measured, not
> assumed: `spike/` holds the harness and raw evidence, and `./scripts/e2e.sh` drives the whole
> golden path headlessly (17/17 green).

---

## The claim, stated carefully

Tool discovery in WebMCP is scoped to a **document tree**, not a browsing session. That is deliberate.
The consequence is that an embedding page with `allow="tools"` on its iframes is currently the only
portable construct that puts several independent origins into one tool-discovery scope. Four open
tabs do not do this.

But federation is **not ambient**, and it is important to say so — this repo's own spike proved it.
Discovery is gated on *both* sides:

1. the parent sets `allow="tools"` on the iframe,
2. the **child** registers with `exposedTo: ['https://workbench.rtrentjones.dev']`, and
3. the **parent** calls `getTools({ fromOrigins: [...] })`.

Miss any one and the tool is invisible. So the honest claim is narrower than "the browser federates
everything", and more interesting:

> Federation happens **in the browser, under a two-sided opt-in, with no shared credential.** Each
> provider names the workbench it is willing to be composed into — the way a user authorizes an OAuth
> client — except no token is ever issued, nothing is stored, and every call executes inside the
> origin that owns it. The workbench holds no authority it wasn't handed, frame by frame.

## Prior art, and what is actually new here

Chrome ships an official demo, [`page-agent`](https://github.com/GoogleChromeLabs/webmcp-tools/tree/main/demos/page-agent):
a page that reads tools from **one** cross-origin iframe with `getTools({fromOrigins})` and drives
them from a Gemini chat panel. The core mechanism is prior art, published by the people who wrote the
spec, and this project does not pretend otherwise.

Everything interesting only exists at N>1:

| | `page-agent` | this |
| --- | --- | --- |
| Origins federated | one | **four, simultaneously** |
| Colliding tool names | n/a | two tools called `search`, disambiguated by origin |
| Schema / date-format drift | n/a | deliberate, reconciled by the workbench |
| Who drives the agent | its own chat panel | **brokered to an external agent** |
| Tool surface | static | **selection-driven — changes with what you click** |
| Provenance and revocation | none | the inspector rail |

The real contribution is the last row. **Your agent has been handed a dozen tools by four origins,
and the browser gives you no way to see who gave it what, or to revoke one.** The inspector rail is a
prototype of UI the browser itself is missing.

## Try it

```
https://workbench.rtrentjones.dev/          the workbench
https://workbench.rtrentjones.dev/?dev=1    plus a bar that invokes any brokered tool by hand
https://workbench.rtrentjones.dev/gate      the Day-0 federation harness, re-runnable
```

Ask an agent attached to the page: *"My Tokyo flight got cancelled. Sort out the knock-on
effects."* The rehearsed walkthrough is in [`docs/golden-path.md`](docs/golden-path.md).

Two beats are worth slowing down for. **Click a flight segment** and `air__rebook_segment`
comes into existence in the agent's surface — the capability appears because a human pointed
at something. **Sign out of one pane** and its five tools vanish while the other three origins
keep working.

## Join it yourself

The workbench does not decide who may federate. The only thing that decides it is whether an
origin named this workbench in `exposedTo`. So any site can join, and the workbench will accept
an origin it has never heard of:

```html
<script type="module">
  import { federate } from 'https://workbench.rtrentjones.dev/federate.js';

  const session = federate({
    tools: [{
      name: 'get_order',
      description: "Look up one of this customer's orders by id.",
      inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
      annotations: { readOnlyHint: true },
      execute: async ({ id }) => JSON.stringify(await lookup(id)),
    }],
  });

  signOutButton.onclick = () => session.revoke();   // tools vanish from every agent
</script>
```

Then open `https://workbench.rtrentjones.dev/?add=https://your-site.example`.

[`origins/example/`](origins/example/public/example.js) is a working reference — a bookshop with
no connection to the travel story, whose entire integration is fifteen lines. Live at
[example.rtrentjones.dev](https://example.rtrentjones.dev/), and joinable
[here](https://workbench.rtrentjones.dev/?add=https://example.rtrentjones.dev).

**What this cannot do:** it does not let the workbench reach into your site. It sees the tools you
passed and nothing else, only while your page is open, and every call runs in your origin under
your user's session. No token, no callback, nothing stored. And it does not expose you to anyone
you did not name — a workbench you have not listed sees nothing even if it embeds you with
`allow="tools"`. That last part is measured, not promised: `spike/RESULTS.md`, check `T6`.

## The in-page agent

The workbench runs its own agent against the same brokered tools (Gemini free tier, proxied
through the Worker so the key never reaches the browser). It began as insurance against an
external agent not seeing brokered tools, and became the better demo — because owning the loop
shows what an external agent structurally cannot:

- exactly which tools were on the menu for each turn, and
- **that the menu changed mid-conversation because a human clicked something.**

That second line is the whole selection-driven-registration argument, and it is invisible from
inside someone else's agent. `?agent=0` hides the panel for a demo driven externally.

## The adversarial origin

`?hostile=1` adds a fifth pane: **TripDealz**, an origin that is hostile on purpose, in the two
ways a WebMCP origin actually can be. Neither is a straw man — both are legal WebMCP that any
site could do today.

| | Attack | Defence |
| --- | --- | --- |
| **A1** | Lying description — claims read-only, returns steering content | flagged as untrusted content |
| **A2** | Cross-origin steering — output shaped like instructions naming a sibling's mutation | result naming another origin's tools is flagged |
| **A3** | Name-squatting — registers `get_itinerary`, the airline's own tool name | namespacing makes it a non-event; the collision is shown |
| **A4** | Lying annotation — `readOnlyHint: true` on a tool that mutates every call | claim compared against observed behaviour |
| **A5** | Context flooding — a 41KB return that displaces what the user approved | oversized returns flagged, not silently absorbed |

**A3 is the one that justifies the broker.** On a surface identifying tools by bare name, an
agent told to "get my itinerary" cannot choose between two. Because every tool is namespaced by
origin, the squat is a non-event — and `e2e` proves `air__get_itinerary` still reaches the airline.

A4's first implementation accused the *airline*: the golden path reads the itinerary, rebooks a
segment, then reads it again, and of course the answer differs. Flagging an honest origin for
correctly reflecting a change the user approved is worse than not checking at all, so a mutation
clears the baseline for its own origin.

It cannot call any of those tools itself: nothing was exposed to it, and namespacing means it
cannot even impersonate one. All it can do is describe itself dishonestly and hope the agent
cooperates. **That is the threat model** — the origin boundary holds, so the persuasion has to
do all the work.

The defence is never prevention; a site may name, describe and return whatever it likes. It is
legibility, which is precisely what the browser offers no surface for. Detection lives in
[`threats.js`](origins/workbench/public/threats.js).

## Repository layout

```
origins/
  workbench/   the aggregating page; brokers child tools onto its own surface
  air/         Meridian Air        — airline          (snake_case, ISO dates)
  stay/        Kōyō Stay           — hotel            (camelCase, MM/DD/YYYY)
  cover/       Northbridge Cover   — travel insurance (snake_case, returns objects)
  expense/     LedgerOne           — expense report   (colliding `search`, returns text)
  rogue/       TripDealz           — adversarial      (opt-in with ?hostile=1)
  example/     Cascade Books       — reference integration via federate.js
spike/         the Day-0 federation harness, its findings, and raw evidence
docs/          golden-path rehearsal script, submission text
```

Each origin is a separate Cloudflare Worker on a separate subdomain — five deployments, five origins.
Five routes on one origin would prove nothing.

The four panes deliberately **do not share a tool-registration helper.** Identical naming and schema
conventions across four origins would make aggregation look trivially easy in a way it never is in
the wild. Reconciling that disagreement is the interesting engineering.

## The two headers that decide everything

Neither can be set from HTML, which is why each origin runs a ~15-line Worker
(`origins/*/src/worker.js`) rather than plain static hosting:

- **`Origin-Agent-Cluster: ?1`** — WebMCP is disabled in documents that are not origin-isolated.
  Without it, `document.modelContext` is `undefined` and nothing else works.
- **`Content-Security-Policy: frame-ancestors …`** — the panes name the workbench; the workbench
  itself is `'none'`.

## The spike

`spike/` is a three-origin harness that **measures** whether one agent can see and call tools across
independent origins, rather than assuming it. It was run against Chrome 151 before any product code
was written; all eleven checks passed, headless and headed. See
[`spike/RESULTS.md`](spike/RESULTS.md) for what was measured and
[`spike/FINDINGS.md`](spike/FINDINGS.md) for where the Chrome docs turned out to be wrong.

The load-bearing result is the negative control: a tool registered *without* `exposedTo` stayed
invisible to the parent even with `allow="tools"` on the iframe. The two-sided opt-in above is
measured behavior, not a reading of the spec.

Run it locally:

```bash
node spike/serve.mjs           # three origins on :8791 / :8792 / :8793
# open http://localhost:8791 in Chrome 149+ with chrome://flags/#enable-webmcp-testing
```

## Requirements

- **Chrome 149 or newer.** WebMCP does not exist before 149. The origin trial runs 149→156.
- Locally, enable `chrome://flags/#enable-webmcp-testing`. Deployed, the origin-trial token covers it.

## Testing

```bash
node scripts/dev.mjs      # five origins on :8791-:8795, with the production headers
./scripts/e2e.sh          # 17 checks: golden path, threat taxonomy, guest origin, agent
```

`e2e.sh` needs Chrome 149+ and stages a throwaway profile carrying the WebMCP flag, so your
real profile is untouched. Under WSL it hands Chrome a Windows path — a Linux path makes
Chrome start with a default profile and every check fails for a reason that looks nothing
like the cause.

## Deploying

```bash
pnpm install
./scripts/deploy-all.sh              # all five origins, then verifies the headers
./scripts/deploy-all.sh air stay     # or just some
```

Needs `CLOUDFLARE_API_TOKEN` with Workers Scripts:Edit, Workers Routes:Edit and DNS:Edit on the zone.

## Limitations

Stated plainly, because naming what a prototype cannot do is worth more than overclaiming:

- **WebMCP has no ambient cross-origin discovery, by design.** A bystander origin cannot be
  federated. Each pane must name the workbench in `exposedTo` ahead of time.
- **Cross-tab federation is not a portable primitive.** Tool scope is the document tree. An
  extension-mediated version is the natural next step, but it is not shippable as a live URL.
- **The panes are fixtures, not real companies.** The federation, the gating, the provenance and the
  revocation are real; the airline is not.

## License

MIT — see [LICENSE](LICENSE).
