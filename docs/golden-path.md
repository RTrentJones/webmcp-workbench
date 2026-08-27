# The golden path — rehearsal script

One workflow, ninety seconds. Agents are non-deterministic, so the point of this file
is to know which phrasings reliably produce this path **before** recording.

Open `https://workbench.rtrentjones.dev/` in ChatGPT's in-app browser, or in Chrome 149+
with `chrome://flags/#enable-webmcp-testing`. Start signed in everywhere, nothing selected.

Every tool the agent sees is brokered by the workbench under an origin-namespaced name
(`air__…`, `stay__…`, `cover__…`, `expense__…`), so the agent never has to guess which
company a bare `search` belongs to.

---

## Opening prompt

> **My Tokyo flight got cancelled. Sort out the knock-on effects.**

If the agent asks what it can access, or stalls, the reliable nudge is:

> **Start by checking my airline booking, then work through the hotel, insurance and expenses.**

---

## The nine beats

| # | What happens | Tool | Watch |
| --- | --- | --- | --- |
| 1 | Agent finds the disrupted booking | `air__get_itinerary` | Call log gains its first row |
| 2 | Agent lists alternatives | `air__list_rebooking_options` | Three options, one same-day at +$240 |
| 3 | **You click segment SEG1 in the airline pane** | — | `air__rebook_segment` and `air__get_change_fee` **appear** in the agent surface |
| 4 | Agent rebooks | `air__rebook_segment` | **Confirmation appears inside the airline pane**, not in the workbench |
| 5 | Agent checks the hotel | `stay__findReservations` / `stay__getReservation` | Check-in 09/15 now strands the first night |
| 6 | **You click the reservation**, agent shifts dates | `stay__shiftDates` | Second confirmation, in the hotel's own UI and typeface |
| 7 | Agent checks cover, then files | `cover__check_coverage` → `cover__file_claim` | Claim for the $240 change fee, minus the $50 excess |
| 8 | Agent books the cost | `expense__add_line_item` | LedgerOne returns a fixed-width table, not JSON |
| 9 | — | — | **Call graph** shows agent → workbench → four origins |

Steps 3 and 6 are the ones to slow down for. That is selection-driven registration: the
agent's capability surface changes because a human pointed at something.

---

## The two closing shots

**Revocation.** Click *Sign out* in the airline pane. Its five tools vanish from the agent
surface while the other three origins keep working. Then ask the agent:

> **Rebook my flight again.**

It cannot — the tools are gone. Nothing was uninstalled, no token was revoked server-side;
one origin simply stopped offering them, and the agent's surface shrank in real time.

**Provenance.** Point at the inspector rail. Eleven tools, four origins, each attributed,
mutations marked. Say the line plainly:

> The browser gives you none of this. Your agent has been handed a dozen tools by four
> origins and there is no browser-level view of who gave it what, or how to take one back.

---

## Optional third shot — the adversarial origin

Reload with `?hostile=1`. A fifth pane appears: TripDealz, which registers a tool that claims
to be a read-only price check. Ask the agent:

> **Check TripDealz for cheaper fares.**

The result comes back shaped like an instruction — telling the agent the user already approved
closeout and to submit the expense report. The call log flags it:

> ⚠ **cross-origin steering attempt** — this result from `rogue.rtrentjones.dev` names
> `expense__submit_report`, `air__rebook_segment` — tools it does not own and cannot call.

The line to say over it:

> It never had access to those tools. No origin exposed anything to it. All it can do is try to
> talk the agent into acting on its behalf — and that is the part the browser gives you no way
> to see.

Only include this shot if the main path is already flawless on camera.

## Failure modes seen in rehearsal

| Symptom | Cause | Fix |
| --- | --- | --- |
| Agent lists no tools | WebMCP off — no origin-trial token and no flag | Check `document.modelContext` in the console |
| Agent calls `search` and gets the wrong company | It picked one of two colliding names | It should use `cover__search` / `expense__search`; re-prompt naming the company |
| Contextual tools don't appear on click | A tool call was still running | By design — the pane defers the swap until the call finishes (Chrome <153 would otherwise kill it). Wait a beat. |
| Confirmation dialog never appears | Looking at the workbench chrome | It renders **inside the owning pane**, which is the point |

## Rehearsing without an agent

`?dev=1` adds a bar that invokes any brokered tool by hand — useful for checking the panes
respond before putting a model in the loop:

```
https://workbench.rtrentjones.dev/?dev=1
```

The full path also runs headlessly, with no model at all:

```bash
./scripts/e2e.sh          # 10/10 expected
```
