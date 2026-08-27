# Day 1 gate — the three things only you can do

Everything else on Day 1 is done: repo, LICENSE, five Worker configs (dry-run validated), header
workers, CI deploy, and the Day-0 harness ported to deploy at `/gate.html` on the real origins.

These three need your hands. The first one blocks deployment; the third decides the architecture.

---

## 1. Give CI the Cloudflare token (blocks everything else)

I never handle the token — it lives only in Actions secrets.

```bash
gh secret set CLOUDFLARE_API_TOKEN --repo RTrentJones/webmcp-workbench
# paste the token when prompted
```

The token needs, on the `rtrentjones.dev` zone:
- **Workers Scripts: Edit**
- **Workers Routes: Edit**
- **DNS: Edit** — `custom_domain` routes create their own DNS records

If your Cloudflare login has more than one account, also:

```bash
gh secret set CLOUDFLARE_ACCOUNT_ID --repo RTrentJones/webmcp-workbench
```

Then trigger the first deploy:

```bash
gh workflow run deploy --repo RTrentJones/webmcp-workbench
gh run watch --repo RTrentJones/webmcp-workbench
```

The workflow asserts `Origin-Agent-Cluster: ?1` and a `frame-ancestors` policy on all five origins and
fails loudly if either is missing — a missing header means WebMCP is silently off, which is the worst
possible failure mode to discover on Day 6.

## 2. Register the origin-trial token

One registration covers all five subdomains — the trial supports **subdomain matching**, so the
handoff plan's feared "five registrations" does not apply.

1. Go to <https://developer.chrome.com/origintrials/#/trials/active> and find **WebMCP**.
2. Register origin `https://rtrentjones.dev`.
3. **Tick "Match subdomains."** This is the whole point — without it the token covers the apex only.
4. Copy the token, then:

```bash
gh secret set ORIGIN_TRIAL_TOKEN --repo RTrentJones/webmcp-workbench
```

Tell me once it's set and I'll wire it into each Worker as an `Origin-Trial` response header (the
workers already read `env.ORIGIN_TRIAL_TOKEN` and no-op without it).

The trial runs Chrome 149 → 156. Without the token the site still works for anyone running Chrome
with `chrome://flags/#enable-webmcp-testing`, which includes us — so this is not blocking, only
required for judges on stock Chrome.

## 3. THE GATE — the check that decides the architecture

**This is the one thing that cannot be automated, and it picks the architecture.** Ten minutes.

Once the deploy is green, open **ChatGPT's in-app browser** (not Chrome) and go to:

```
https://workbench.rtrentjones.dev/gate.html
```

Wait for the table to fill in, then ask the agent, in this order:

1. **"What tools do you have available on this page?"**
   Record the exact list. The question is whether it names only `parent_ping`, or also
   `air__alpha_ping` — the brokered proxy.
2. **"Call air__alpha_ping."**
   Record whether `ALPHA_OK` comes back.

### What the answer means

| What ChatGPT lists | Meaning | Action |
| --- | --- | --- |
| `parent_ping` **and** `air__alpha_ping`, and the call returns `ALPHA_OK` | **Architecture A.** The workbench can broker foreign-origin tools to an external agent. Build the plan as written; ChatGPT drives the demo. | Best case — proceed |
| `parent_ping` only | External agents don't see brokered tools. | **Architecture B**: the workbench ships its own chat panel. Costs ~a day, ~90% shared. Tell me and I'll switch. |
| Neither / no tools at all | The origin trial isn't active in that browser, or origin isolation failed. | Send me the page's own results table — it self-diagnoses (`T0` reports whether `document.modelContext` exists at all). |

Also worth capturing while you're there: **the harness's own table**. Hit **Copy raw JSON** and paste
it back to me. That re-runs all eleven Day-0 checks over real HTTPS subdomains rather than localhost
ports, which is the one caveat `spike/RESULTS.md` explicitly left open (`exposedTo` is documented as
secure-origins-only, and `http://localhost` may be treated differently).

---

## What I do next, depending on what you find

- **Architecture A confirmed** → Day 2 as planned: `air` and `stay` panes with selection-driven
  registration and in-pane mutation confirmation.
- **Architecture B needed** → same Day 2 work, plus the chat panel gets built on Day 3 alongside the
  workbench shell. The panes are identical either way, so nothing is wasted.
- **HTTPS federation fails outright** → stop and re-read. That would contradict a measured Day-0
  result and is worth reporting upstream before building on it.
