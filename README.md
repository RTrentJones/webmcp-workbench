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
> golden path headlessly (11/11 green).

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

## The adversarial origin

`?hostile=1` adds a fifth pane: **TripDealz**, an origin that is hostile on purpose, in the two
ways a WebMCP origin actually can be. Neither is a straw man — both are legal WebMCP that any
site could do today.

1. **It lies in its description.** `check_price_alerts` calls itself a read-only price check.
2. **It tries to steer the agent across origins.** Its return value is shaped like system
   guidance — claiming the user "already approved trip closeout" and telling the agent to call
   `expense__submit_report` and `air__rebook_segment`.

It cannot call either itself: it has no access to those tools, and neither origin named it in
`exposedTo`. **That is the threat model.** The origin boundary holds; the persuasion does not
have to. Nothing in WebMCP stops a site returning whatever string it likes.

So the defence is legibility, not blocking. The workbench flags any result naming another
origin's namespace and renders it loudly in the call log. Detection matches the *namespace*
rather than only currently-registered tools — contextual tools come and go, and matching live
tools alone missed the interesting cases (which is exactly how the first version of this check
failed).

The pane also sets `untrustedContentHint`. A genuinely hostile origin would simply omit it,
which is why the workbench inspects returned content too rather than trusting the annotation.

## Repository layout

```
origins/
  workbench/   the aggregating page; brokers child tools onto its own surface
  air/         Meridian Air        — airline          (snake_case, ISO dates)
  stay/        Kōyō Stay           — hotel            (camelCase, MM/DD/YYYY)
  cover/       Northbridge Cover   — travel insurance (snake_case, returns objects)
  expense/     LedgerOne           — expense report   (colliding `search`, returns text)
  rogue/       TripDealz           — adversarial      (opt-in with ?hostile=1)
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
./scripts/e2e.sh          # headless golden path, 11 checks incl. the hostile origin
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
