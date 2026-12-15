# Waiting for you: a project click shows only that project; a short filter on the phone (#522)

**Decided and built.** Simon picked click rule **A** and phone filter **P1** (request #2532, 2026-12-01: "Approve and build"). Open choices 3 and 4 were built as recommended: a hidden project's chip stays in the row, dimmed, and a click on the lit project changes nothing. The after shots and the play check are `after-*.png` and [after-measures.txt](waiting-filter-522/after-measures.txt), by [after.ts](waiting-filter-522/after.ts).

Simon, 2026-11-28: "I need us to look into the 'waiting for you'. There are a few ways we can make it better."
"If it's set to 'all projects' and I click on a project, I expect it to select only that project; not all but that
project." "On the phone, this entire thing takes up about 75% of the height."

## Why

1. **The click does the opposite of what is expected.** With **All** pressed, each project chip is a checkbox
   (`filterControls` in `web/src/components/WaitingView.tsx`): a click *hides* that project and keeps all the others.
   Simon expects the click to show *only* that project.
2. **Too tall on the phone.** At 390 px the header holds the title and tally, the One project / All switch, then one
   chip per project, wrapping. On a touch screen every button in the desk is at least 44 px tall (issue #176), so 8
   projects wrap to four rows of chips. Measured on a throwaway Ledung with 9 projects
   ([before-390.png](waiting-filter-522/before-390.png)): the header ends at 357 px of an 844 px screen (42%), and the
   first question starts at 472 px. Simon's 75% is with the phone's own browser bars, banners and longer names on top.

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
- **P3. Only projects with something waiting, the rest folded.** Chips for projects with a count above 0, wrapping,
  then `+2` for the others. With 7 of 9 projects waiting it is still three rows (27%), and the row changes as counts
  change (Must NOT: the filter jumping or reflowing while counts change).

At 1280 px all options keep every project and its count visible in one wrapping row, as today (Done looks like 5).
The chip width is held while a count changes (tabular figures, a minimum width for the count), so nothing reflows.

### What stays as it is

- **The sidebar badge (#322).** A badge still opens the view on its project for that visit (`focusFilter` in
  `web/src/waitingFocus.ts`), with the "Showing: <project> · Show all" line; under A the project's chip is lit and
  All is not. Any chip click or Show all ends the visit, as a press on the switch does today. `test/waiting-focus.test.ts`
  keeps passing unchanged.
- Orders, permission prompts, new computers and link pairings follow the filter as they do now.

## What is shown

The shots are in [waiting-filter-522/](waiting-filter-522/), dark mode, each at 390 × 844 (phone, touch) and
1280 × 800. They were taken on a throwaway Ledung on port 4394 at `ee9c3c08` (origin/main) with 9 stand-in projects
(counts 7, 3, 0, 1, 2, 5, 1, 0, 4; one long name), by [shots.ts](waiting-filter-522/shots.ts). The "before" shots are
the real page. The others are **mock-ups drawn over the real page**: only the filter in the header is replaced, so the
tally ("23 waiting") and the list below still show every project, even where a mock-up has Willow hidden or Quarry
picked. [measures.txt](waiting-filter-522/measures.txt) has where the header ends and where the first question starts
in each.

| Shot (`-390`, `-1280`) | What it shows | Header at 390 |
|---|---|---|
| `before` | Today: the One project / All switch, then a checkbox chip per project, All pressed. | 357 px, 42% |
| `A-P1` | **A + P1**: All is the first chip and lit; one row that scrolls sideways on the phone. | 136 px, 16% |
| `A-P1-one-project` | A after a click on Quarry: only Quarry lit, scrolled into view. | 136 px, 16% |
| `A-hide-menu` | A's ⋯ Hide… menu open, Willow unticked; its chip dimmed and struck through, its count kept. | 136 px, 16% |
| `B-P1` | **B**: the switch kept; a name click shows only that project, the ✓ box hides it. One row on the phone. | 142 px, 17% |
| `C-P1` | **C**: no extra control; after a long-press on Willow, "Willow hidden from All · Undo" under the row. | 165 px, 20% |
| `A-P2` | **P2**: one picker button, "All projects · 22 ▾", and "1 hidden". | 136 px, 16% |
| `A-P2-open` | P2 open: a sheet from the bottom on the phone, a menu at 1280; each project with its count and Hide. | 136 px, 16% |
| `A-P3` | **P3**: only projects with something waiting, wrapping, then +2 and ⋯ Hide…. At 1280 the same as A-P1. | 225 px, 27% |
| `badge-before` | #322 today: a sidebar badge (Thistle) opens the view with "Showing: Thistle · Show all". | 308 px, 36% |
| `badge-A` | The same under A: Thistle's chip lit, the Showing line unchanged. At 390 the lit chip is scrolled into view. | 136 px, 16% |

At 1280 every option keeps all projects and their counts on one or two lines (header 134 px against 152 today), except
P2, which folds them into the button (63 px). The phone shots have no keyboard hints (touch), as the real page.

## Security

None changed: the filter is page state kept in the browser; no new API, nothing sent to the server.

## Parts

1. **Mock-ups.** Done: the shots above. Done when Simon has picked a click rule and a phone filter.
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
