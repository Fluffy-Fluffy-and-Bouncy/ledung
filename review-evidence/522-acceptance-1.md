# #522 acceptance test, round 1 (run-211, PR #538)

**How it was tested:** I used a throwaway Ledung from this worktree (commit 633b930b, page built with `npm run build`), with its own config and fresh data on port 4697, and drove it in the installed Chrome through Playwright, in dark mode, at 390 × 844 (touch, phone) and 1280 × 800. It had 10 projects: one long name ("Copperline Analytics Platform"), two with 0 questions, and Quarry with 10 so a count crosses from two figures to one. That made 30 open questions. The sessions run a stand-in for Claude Code, so no model was called. The questions were written into the throwaway database, and one per width was answered through the API while the page was open, to see a count change live. The scripts are `.test/acc-522/acc.ts` and `tap.ts` (not committed), and the full output is in `522-acceptance-1/log.txt`. Afterwards the test Ledung was stopped by its port, and its session hosts by this test's data folder; none are left.

## Done looks like, point by point

| # | Point | 390 px | 1280 px |
|---|---|---|---|
| 1 | With All shown, a click on a project shows only that project, in one click | **Pass** | **Pass** |
| 2 | Back to everything in one click (All); the hidden list is kept | **Pass** | **Pass** |
| 3 | Hiding from All still possible, never by a plain click on a name | **Pass** | **Pass** |
| 4 | At 390 px the filter is at most ~2 rows (~15%), and the first question shows with 8+ projects | **Pass** | — |
| 5 | At 1280 px nothing worse: every project and count visible at a glance | — | **Pass** |
| 6 | Must not happen: a silent hide, the filter jumping as counts change, a count lost on the phone, the #322 badge broken | **Pass** | **Pass** |

**1. One click shows one project.** All is lit at the start and shows 8 projects' questions. One tap or click on Quarry showed only Quarry's 10 questions, with Quarry lit. Thistle and then Zephyr each showed only themselves. On the phone, Zephyr is the last chip and starts off-screen; after the tap it was in view and lit. Shots: `390-02-quarry.png`, `1280-02-quarry.png`, `390-03-zephyr.png`.

**2. Back in one click, hidden list kept.** One click on All brought every project back. I hid Willow and Harbor in Hide…, then clicked every project chip in turn, then All: Willow and Harbor were still left out. The same was true after a click on hidden Willow (which shows it alone) and then All, after a **reload** (a project shown alone stayed alone, and All still left out Willow), and after opening a question and pressing the browser's **Back**. Shots: `390-06-willow-hidden.png`, `1280-06-willow-hidden.png`, `*-07-question-open.png`.

**3. Hiding without a plain click.** Hiding is in **⋯ Hide…**, a list of ticks headed "Shown in All", each with its count. Unticking Willow took it out of All. The menu stays open for more ticks and fits the screen at both widths. Escape closes it without closing the view. A hidden chip stays in the row, dimmed and struck through, with its count. Clicking all ten chips one after another hid nothing. Shots: `*-04-hide-menu.png`, `*-05-hide-ticked.png`.

**4. Phone height.** The chips are one row that scrolls sideways, and the title and tally share one line. The header ends at **137 of 844 px (16%)**. The first question runs from 252 to 356 px, fully in view, with 10 projects. Shot: `390-01-all.png`.

**5. 1280 px.** All 10 chips, All and Hide… are in view without scrolling, on two rows, with every count whole. The header ends at 121 of 800 px (15%). The design's before shot was 152 px. Shot: `1280-01-all.png`.

**6. Must not happen.**
- *Silent hide:* none in any of the clicks above. Only the Hide… ticks hid anything.
- *Jumping while counts change:* with the page open, I answered one Quarry question. At 390 px Quarry went from 10 to 9 and All from 29 to 28 live; no chip moved by a pixel, and the header stayed at 137 px. At 1280 px Quarry went from 9 to 8 with the same result. Shots: `*-08-after-count-change.png`.
- *Count lost on the phone:* every chip's count sits wholly inside its chip, including the long name's.
- *Badge (#322):* the sidebar badge for Thistle opened the list with only Thistle, lit, and "Showing: Thistle · Show all". Show all went back to All. This passed at both widths. Shots: `390-09-badge.png`, `1280-09-badge.png`.

**Also checked (not in the PR's browser test):** the keys at 1280 px. P steps to the next project (Lantern, then Harbor). A switches to All, and A again goes back to Harbor, the last project shown alone. The keys hint now reads "A all / last project".

## Things that would annoy a person (none breaks a point)

1. **On the phone, closing Hide… by tapping outside it can open a question.** On a phone there is no Escape, and the menu covers most of the screen (140 to 618 px). Closing it takes a tap outside the menu, which lands on the header or on a question row. A tap on a row both closes the menu and opens that question (the page went to `#/waiting/q/13`). At 1280 px a click on a row does the same, but there the menu is small and in a corner, so the click looks meant. Tapping **⋯ Hide…** again closes the menu cleanly. A "Done" in the menu, or swallowing the closing tap, would fix this. Shots: `390-10-tap-outside-on-row.png`, `1280-10-tap-outside-on-row.png`.
2. **On the phone, the lit "All" chip can be scrolled out of view.** Opening Hide… scrolls the row to its end. Once the menu is closed, All is still lit but off-screen to the left, so no lit chip shows until you swipe back. The tally ("29 waiting") is the only hint of what is shown. The scroll-into-view runs only when a project is lit, not when All is. Shot: `390-06-willow-hidden.png`.
3. Minor, and older than this PR: with projects hidden, the sidebar's "Waiting for you 29" and the view's "28 waiting" differ, because the sidebar counts hidden projects and the view doesn't. Shot: `1280-06-willow-hidden.png`.

## Not tested

- A real phone (this was Chrome with touch emulation) and a real swipe of the chip row; the row's scrolling was measured, not swiped.
- A new question arriving live (only a count going down was tried).
- Light mode.

## Result

**Passes.** All six points pass at both widths. The two phone annoyances above, closing Hide… by tapping a question and All scrolled out of view, are worth a small follow-up but don't fail any point.
