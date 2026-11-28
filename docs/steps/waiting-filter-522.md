# Waiting for you: a project click shows only that project; a short filter on the phone (#522)

**Proposal, not decided.** Nothing is built until Simon picks the options below on the mock-ups.

Simon, 2026-11-28: "I need us to look into the 'waiting for you'. There are a few ways we can make it better."
"If it's set to 'all projects' and I click on a project, I expect it to select only that project; not all but that
project." "On the phone, this entire thing takes up about 75% of the height."

## Why

1. **The click does the opposite of what is expected.** With **All** pressed, each project chip is a checkbox
   (`filterControls` in `web/src/components/WaitingView.tsx`): a click *hides* that project and keeps all the others.
   Simon expects the click to show *only* that project.
2. **Too tall on the phone.** At 390 px the header holds the title and tally, the One project / All switch, then one
   chip per project, wrapping. On a touch screen every button in the desk is at least 44 px tall (issue #176), so 8
   projects wrap to about four rows of chips: with the title and the switch, roughly 300 px of an 844 px screen before
   the first question, and more with longer names.

## What it does

### The click rule (pick one, A recommended)

- **A. Chips are a choice of one; All is the first chip (recommended).** One row: `All 12 · Ledung 3 · Shop 0 · …`.
  A click on a project shows only it (the kept filter becomes "one: that project"); a click on **All** shows every
  project not hidden, the hidden list as it was. The "One project / All" switch goes away: All is a chip, and
  which chip is lit says what is shown. Hiding moves to the last chip, **⋯ Hide…**, a small menu of the projects
  with a tick each ("Shown in All"); a hidden project's chip stays in the row, dimmed, with its count, and a click
  on it still shows it alone. Clicking the lit project again does nothing (no surprise toggle).
- **B. Keep the switch, change only what a click on a name does.** With All pressed, a click on a name shows only
  it (switches to One project with it); a separate small **✓ box** on the chip hides/shows it, as today's box.
  Smallest change, but on the phone the box is a second tap target inside a 44 px chip, easy to hit by mistake
  (Must NOT: a click that silently hides a project).
- **C. Long-press / right-click to hide.** Plain click shows only that project; hiding is a right-click or a
  long-press on the chip, with a short "<project> hidden from All · Undo" line. Nothing extra on screen, but hiding is
  hard to discover and long-press is unreliable in phone browsers.

Under every option: getting back to everything is one click (All), and the hidden list is kept in the browser
(`ledung.waitingFilter`, unchanged shape `{ mode, one, hidden }`) until the person changes it in the hide control.
Keys stay: **A** switches between All and the last single project, **P** steps to the next project.

### The phone filter (pick one, P1 recommended)

- **P1. One row that scrolls sideways (recommended).** Up to 760 px the chips sit in a single row that does not wrap;
  it scrolls with a swipe and fades at the edge so it is clear there is more. The lit chip is scrolled into view.
  Every chip keeps its count. The title row gets shorter too: "Waiting for you" and the tally on one line with
  the sidebar icon and Close. About two rows in all (≈ 110–125 px, ≈ 15%).
- **P2. A picker button.** One button, `All projects · 12 ▾` (or `Shop · 3 ▾`), opening a sheet listing every
  project with its count, and the hide ticks under it. Shortest (one row), but the per-project counts are only in
  the sheet, which comes close to "a project's count disappearing on the phone".
- **P3. Only projects with something waiting, the rest folded.** Chips for projects with a count above 0, then
  `+5` for the others. Short, but the row changes as counts change (Must NOT: the filter jumping or reflowing while
  counts change).

At 1280 px all options keep every project and its count visible in one wrapping row, as today (Done looks like 5).
The chip width is held while a count changes (tabular figures, a minimum width for the count), so nothing reflows.

### What stays as it is

- **The sidebar badge (#322).** A badge still opens the view on its project for that visit (`focusFilter` in
  `web/src/waitingFocus.ts`), with the "Showing: <project> · Show all" line; under A the project's chip is lit and
  All is not. Any chip click or Show all ends the visit, as a press on the switch does today. `test/waiting-focus.test.ts`
  keeps passing unchanged.
- Orders, permission prompts, new computers and link pairings follow the filter as they do now.

## What is shown

The mock-ups for Simon's choice, dark mode, each at 390 × 844 and 1280 × 800 with 9 stand-in projects (generic names,
counts from 0 to 7, one long name, one project hidden):

| Shot | What it shows |
|---|---|
| `522-before-*` | Today's filter from `main`, All pressed, on a throwaway Ledung. |
| `522-a-p1-*` | Click rule A with the one-row phone filter: All lit; then one project lit after a click. |
| `522-a-hide-*` | A's ⋯ Hide… menu open, one project unticked and its chip dimmed. |
| `522-b-p1-*` | Click rule B: switch and ✓ box kept, one row on the phone. |
| `522-a-p2-*` | A with the picker button on the phone, closed and open. |
| `522-badge-*` | A after a sidebar badge click: the badge's project lit, the "Showing:" line. |

P3 and C are described, not mocked, unless Simon wants them seen.

## Security

None changed: the filter is page state kept in the browser; no new API, nothing sent to the server.

## Parts

1. **Mock-ups.** Before shots from `main` on a throwaway Ledung (test port 4390–4399, its own config and data, 9
   empty throwaway projects, stand-in questions); after shots from a branch build of the options. Done when: the
   shots above exist in `docs/steps/waiting-filter-522/`, and Simon has picked a click rule and a phone filter.
2. **The click rule** as picked, in `filterControls` and the keys. Done when: with All shown, one click on a project
   shows only its items; one click on All brings back everything with the hidden list intact; hiding never happens on
   a plain click on a name; tests for the filter changes in `waitingLists.ts` (pure, so testable like `focusFilter`).
3. **The phone filter** as picked, in `styles.css` under the 760 px rule. Done when: at 390 px with 9 projects the
   header is at most about two rows and the first question shows without scrolling; every chip keeps its count;
   a count changing from 9 to 10 moves nothing; at 1280 px all projects and counts show at a glance.
4. **Check #322 and the page.** Done when: a badge click still opens its project with the Showing line and Show all;
   the after shots at 390 and 1280 (dark) go on the review beside the before shots; `npm run check` passes; a
   CHANGELOG bullet.

## Open choices

1. **Click rule:** A (chips are a choice of one, All a chip, hiding in ⋯ Hide…), B or C. Recommended **A**: one
   clear rule (a click shows that), nothing hides on a tap, and the switch's row is saved on the phone.
2. **Phone filter:** P1 (one sideways row), P2 or P3. Recommended **P1**: every count stays visible and nothing
   reflows; it fits the two-row budget.
3. **A hidden project's chip:** kept dimmed in the row (recommended, so its count is never lost and it can still be
   shown alone) or left out of the row until shown again.
4. **Clicking the lit project again:** does nothing (recommended), or goes back to All. Going back would make a
   double tap on the phone undo itself.
