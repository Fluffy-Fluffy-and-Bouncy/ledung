# #522 before/after pairs (PR #538)

These are the same views on `main` (74988ab5, "before") and on `run/run-211` (633b930b, "after"). Each ran on its own throwaway Ledung: main on port 4694, the branch on 4697. The 4390–4399 range gives EACCES on this PC because Windows reserves 4248–4547. Each had fresh data and 10 throwaway projects with 30 open questions (Quarry 10, with one long name). The shots are dark, from the installed Chrome at 390 × 844 (touch) and 1280 × 800. The sessions run a stand-in for Claude Code rather than Haiku: the questions are written into the throwaway database, so no model call was needed. The full output is in `log-before.txt` and `log-after.txt`.

| View | 390 px | 1280 px |
|---|---|---|
| Header with All | `390-1-all-{before,after}` | `1280-1-all-{before,after}` |
| After clicking Quarry | `390-2-click-project-*` | `1280-2-click-project-*` |
| After clicking All again | `390-3-all-again-*` | `1280-3-all-again-*` |
| Hiding Willow (before: a plain click; after: the ⋯ Hide… menu) | `390-4-hide-menu-*` | `1280-4-hide-menu-*` |
| Willow's hidden chip | `390-4b-hidden-chip-*` | `1280-4b-hidden-chip-*` |
| Sidebar badge (#322) on Thistle | `390-5-badge-*` | `1280-5-badge-*` |

| Point | Before (main) | After (branch) |
|---|---|---|
| One click on a project shows only it | Fails: the click hid Quarry | Passes at both widths |
| All brings back everything, with the hidden list kept | Fails: All was already pressed, so Quarry stayed hidden | Passes. Willow stays hidden, Quarry comes back |
| Hiding is never a plain click | Fails: every name click hides | Passes. After a click on all 10 names and then All, nothing new was hidden |
| 390: filter about two rows, first question in view | Header 357/844 px (42%), chips on 4 rows | Header 137/844 px (16%), 1 row; first question 252–356 px |
| 1280: nothing worse | Header 152/800 px, all chips and counts in view | Header 121/800 px, all chips and counts in view |
| Counts stay; the row doesn't jump as counts change | At 390, Quarry 10 → 9 moved 3 chips | 0 chips moved at both widths; every count whole |
| A and P keys | Work (One project / All) | Work: P steps projects; A switches between All and the last project |
| #322 badge | Works | Works ("Showing: Thistle · Show all") |
