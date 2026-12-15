# One request made of blocks, with one evidence

Dec 10, 2026 · **Approved** by Simon on 2026-12-10 (Ledung question #3304: "a — Approved, but I want to test this and see it before we merge the pr"), with every recommended choice, D1–D6 (a). Issue #576 (run-520). Mockups: `review-evidence/mockup-1280-dark.png`, `review-evidence/mockup-390-dark.png` (static HTML in `review-evidence/mockup.html`, rendered headless).

**Done when:**
- `ask_user` is **one request made of optional blocks**, which can be combined in any way: Context, Sources, Evidence, Screenshots to judge, Decisions, Sign-off and Opinions.
- "Question", "review", "screenshot question" and "request" are only **names for common combinations** (presets). They are not shapes with rules of their own.
- Any request can carry **evidence**: text plus files, including **audio and video** that play in the page and **Markdown shown rendered** with a Source toggle.
- Every old stored question, and every old tool field, still works. Each old field is accepted and mapped to its block.
- A preset's answer reads exactly as it does today.

## Why

Simon, 2026-12-10:
- "Why are there two different evidence thing? Shouldn't it be the same component?" … "So we should merge the evidence things? Also, I want to support audio and video, and as well as md representations (not only the md file code)."
- 17:20: "Any way we can normalize this so all blocks can be used for all types?"

#502 gave every question one page drawn from blocks, and #509 stored ordinary questions as blocks. But `ask_user` still has three entry shapes, each with its own rules. Files can be evidence only inside `review`. Options can't sit beside a review. A screenshot question shows its options but doesn't let anyone answer them. A run step's kind decides which fields are allowed. The list in section 3 shows how many rules exist only because of the type.

## 1. The blocks

A request is any combination of these blocks. The page always shows them in this fixed order (D1 of #502):

| Block | `ask_user` fields | Answered? | Notes |
|---|---|---|---|
| **Context** | `title`, `issue`, `question` (the asker's own text), `review` {`solving`, `done`, `notes`}, `refs` | no | The review sections are context, shown as today's three sections. |
| **Sources** | `sources` | no | Unchanged (#369). |
| **Evidence** | `evidence`: text, or `{ text, files }` | no | New: files on any request; audio, video, rendered `.md` (section 4). |
| **Screenshots to judge** | `screenshots` | yes: Pass / Fail / Unsure + note per shot | Unchanged. |
| **Decisions** | `options` (the simple case: one decision of the request's own), or `decisions` (1–6 keyed) | yes | Older `recommended` / `why` / `reviewer` are mapped into the decision's opinions, as today. |
| **Sign-off** | `sign_off: true`, or implied by `review` | yes: Accepted / Changes needed | `review` with `sign_off: false` gives the sections without the verdict. |
| **Opinions** | `opinions` | no | At the top level they are views on the request, or on the own options when there are any; a keyed decision's opinions sit inside it. |

Answered parts: each decision, the sign-off, and the screenshots counted as one. Since #502, Waiting for you counts these as "N to answer".

**Presets** are names only. They are used in the tool description, the "Review #12 is recorded" reply, the list chip and notifications:

| Preset | Blocks |
|---|---|
| Question | Context + one decision (+ evidence, sources, opinions) |
| Review | Context with the sections + sign-off (+ evidence) |
| Screenshot question | Context + screenshots to judge |
| Request | any other combination |

## 2. The `ask_user` shape (backward compatible)

Every field is optional. A request must have **some context**: `title`, `issue`, `question` or the review sections. That one rule replaces the four separate "needs title or issue" rules.

- **`evidence`** is a string (as today) or `{ text?, files?: [{ file, caption }] }`. The kinds and limits are in section 4.
- **`review`** is `{ solving, done, notes? }`, and `solving` and `done` are needed together. `review.evidence` is still accepted as the older form and mapped to `evidence.files`. Giving both is refused ("give the files once, in evidence.files").
- **`sign_off`** defaults to true with `review` and false without it.
- **`options`** with **`decisions`**: refused, as today. They are two ways to say "the decisions", and the refusal names the fix ("add it as one more decision").
- **A single keyed decision on its own** is accepted and stored as the request's own decision. Today this is refused with "give its options at the top".
- The tool description is regrouped by block, with the presets as examples ("a review is `title` + `review`; add `options` to ask something beside the sign-off"). The kinds and limits are stated there.

**How it is stored.** Details are already one JSON column, and ordinary questions are blocks since #509. New questions gain:
- `evidenceFiles` (`{ file, caption, kind }`)
- an explicit `signOff`
- `v: 2`, which marks a question asked with free blocks

Nothing stored is rewritten and **no migration is needed**. Readers go through two helpers:
- `evidenceFiles(d) = d.evidenceFiles ?? d.review?.evidence ?? []`
- `signsOff(d) = d.signOff ?? !!d.review`

A question without `v: 2` keeps today's preset reading exactly. In particular, an old screenshot question's options stay shown but not answered (rule 12 below).

## 3. Every rule today that ties a block to a type

| # | Rule today (src/sessions/tools.ts, flow-runs.ts) | Verdict | Why |
|---|---|---|---|
| 1 | Evidence files only inside `review` (`review.evidence`) | **Goes** | `evidence.files` works on any request. |
| 2 | A review refuses `question`, `options`, `issue`, `evidence`, `recommended`/`why`/`reviewer` (`NOT_IN_A_REVIEW`) | **Goes** | They are blocks: issue/question/evidence are context and evidence, and options become a decision beside the sign-off. |
| 3 | A review needs `title`, `review.solving`, `review.done` | **Partly stays** | `solving` and `done` are still required together, so a half review can't arrive. `title` follows the general rule: optional, made from the text when left out, as for any request. |
| 4 | A sign-off without a review refuses `options`/`recommended`/`why`/`reviewer` | **Goes** | Options beside a sign-off are a decision. |
| 5 | A sign-off needs title or issue; decisions need title or issue | **Merged** | Becomes the one rule "some context". |
| 6 | Top-level `options` and `decisions` together are refused | **Stays** | It isn't a type rule. Two lists of decisions in one call are ambiguous, and the refusal names the fix. |
| 7 | A single decision on its own is refused | **Goes** | Accepted and stored as the own decision. |
| 8 | A top-level opinion's pick beside a sign-off is refused | **Stays, general** | A top-level pick must name a top-level option. Opinions on a keyed decision go inside it, because otherwise nobody knows what they pick. |
| 9 | `order_command` only on a single-decision question | **Stays** | An order is confirmed only by the exact answer of Ledung's own option (issue #105). In a request answer with several parts it could be misread. It is refused beside any other answered block. |
| 10 | `about_request` keeps only tier, rank and refs; Ledung writes the question | **Stays** | Its exact answer decides a permission request (brief section 5, never bypass). Free blocks would let a session shape that page. |
| 11 | `about_question` (a follow-up to an earlier question) | **Stays as is** | It is a link, not a block; it works with any blocks. |
| 12 | Screenshots beside options: the options are shown but **not answered**, and the verdicts are the whole answer | **Goes for new requests** | With `v: 2` the options are an answered decision beside the verdicts, and the answer takes the request form (section 5). Old stored ones keep today's behaviour. |
| 13 | A run's review step must give `review`, and a question step must not | **Changes** | A review step needs a **sign-off** (from `review` or `sign_off`). A question step needs exactly one decision with outcomes and **no** sign-off. The underlying rule stays: exactly one block moves a run (D6 of #502). |
| 14 | `sign_off` without `review` can't move a run | **Goes** | `sign_off` moves a review step like `review` does. |
| 15 | Screenshots at a question step need `decisions` (top-level outcome options refused) | **Goes** | Top-level options with outcomes are the own decision, and they move the run beside the screenshots. |
| 16 | Exactly one decision with outcomes at a question step; outcomes refused at a review step | **Stays** | One block moves the run. |
| 17 | At a step the tier comes from the step (#351) | **Stays** | It is the workflow's, not the asker's. |
| 18 | A step refuses `about_question`, `about_request`, `order_command` | **Stays** | Same reasons as 9–10, and the step's answer must stay the person's own. |
| 19 | "A review is normally *Blocks a finished PR*" | **Stays as advice** | It was never enforced; it moves to the Review preset's line in the description. |
| 20 | Limits: 6 decisions, 8 options each, 40 files in a request, 10 evidence files | **Stays** | These are per request, not per type. Screenshots and evidence files together are still at most 40. |
| 21 | `board:` files only from a manager, from its own project's board | **Stays** | Security (pr-review.md). |

## 4. Evidence: one block, any request

### Kinds and limits (in the tool description; each refusal names the file and the rule and ends "Nothing was asked.")

| Kind | Files | Checked by | How it reaches the page | Max |
|---|---|---|---|---|
| Image | PNG, JPEG | first bytes | kept copy (#306), as today | 5 MB |
| Moving image | GIF, WebP | first bytes (#552) | kept copy | 5 MB |
| Text | `.txt`, `.log` | name, no NUL | kept copy | 512 KB |
| Markdown | `.md` | as text | kept copy, **rendered** | 512 KB |
| **Audio** | WAV, MP3, Ogg, Opus, FLAC, M4A, AAC | first bytes: `openProjectAudio` (#569) | **streamed** from the project file | no size limit (streamed) |
| **Video** | MP4, M4V, MOV, WebM, OGV | first bytes: `openProjectVideo` (#520) | **streamed** from the project file | no size limit (streamed) |

- At most **10 evidence files** per request. A request holds at most 40 files, screenshots included.
- Audio and video reuse the side panel's players (#520, #569): the same kinds as the side panel, checked by the same functions. They are **streamed, not copied**. On asking, Ledung opens the file with the file viewer's rules and checks its first bytes. It then records the path, size and modification time. The page plays the file through `serveMedia` (Range, 206), which reopens it with the same rules every time. Ledung keeps no copy, so a 300 MB recording costs nothing in the data folder.
- **If the file changes or goes.** If size or time differ from what was recorded, the player still plays it, under a chip ":warn[changed since asked]". A deleted file shows "No longer in the project folder". A history entry is never misleading about what was shown.
- **Container projects:** audio and video are refused with the side panel's own reason ("not available yet for a container project"). Images, text and Markdown still work as today (kept copies).
- **A browser that can't decode a file** (for example a MOV with HEVC on Windows) shows the player's own "can't be played" sentence from #520, with a **Download** link.

### What the page shows (mockup)

Evidence comes after Context and Sources and before Decisions. One `EvidenceBlock` component replaces `ReviewEvidenceList`. It is used on the request page, in `RefersTo` (an earlier question) and in the run-step questions picker. Top to bottom:

1. **What was checked**: the text, folded, as today.
2. **Pictures**: thumbnails that open large with ‹ ›.
3. **Video**: the native player, at most 640 px wide and 60 % of the window's height, `playsinline`, `preload="metadata"`.
4. **Audio**: the native player, full width.
5. **Markdown**: rendered, folded to a set height with "Show all". There is a **Rendered / Source** toggle and Copy.
6. **Text and logs**: the first lines in a fixed-width font, unfolding, as today.

Each file has its caption and file chip above it. At 390 px everything is one column. Thumbnails wrap two to a row and players fill the width. Key handling: while a player has the focus, Space and the arrow keys belong to it (the same rule as a text box), and Tab treats each player as one stop.

**D5:** whether old `.md` evidence also renders.

### Board, linked computers, `message_manager`

- **Board:** a `board:` file a manager received (PNG, JPEG, text) can be evidence on **any** request, not only a review. `board_post` is unchanged: audio and video can't be posted. The hint that board posts give ("…or in a review its evidence file") becomes "ask_user's evidence.files". A review request received over the board still goes to the person through `ask_user` with `review`, which is now a preset of the same shape.
- **Linked computers:** a `linked:` file can be evidence in the kinds it arrives in. PNG, JPEG and text are kept copies, as today. **Audio** sent with `message_manager` attachments (#159) is streamed from the received copy in Ledung's linked-files folder. That copy is pruned after `evidenceDays`, and then the page says so. Video doesn't travel over a link today, so `message_manager` is unchanged (D6).

## 5. The answer the asker reads

The rules of #502, unchanged in principle:

- **One answered part:** exactly today's preset answer. `a — Label` with `Note: …`; `Accepted.` / `Changes needed: …`; `Screenshot verdicts: …`. Every asker, manager and workflow keeps reading what it reads now.
- **Two or more parts:** the request form, in this order:
  ```
  Answer to request #812 "Board attachments show in the post" (2 parts)
  Sign-off: Accepted. Looks right on the phone too.
  Question — Merge now or wait for Safari?: a — Merge now
  Decision layout — Thumbnails or list?: b — List
  Screenshot verdicts: 1 Pass; 2 Fail: caption cut off
  Simon's note: …
  ```
  The own decision now takes a line too, labelled `Question — <title>` since it has no key. Today the own decision never appears in a request.
- `answer_parts` (the stored parts) gains the own decision under key `""`, so runs and `waiting_for_you` read it without parsing text.

## 6. Run person steps

- **Review step** (`block.ask === 'review'`): the request must have a sign-off (from `review` or `sign_off`). The sign-off moves the run: `Accepted.` or `Changes needed: …`, read from `answer_parts`. No decision may carry outcomes. Anything else (decisions, screenshots, evidence) goes to the coordinator with the answer, as information.
- **Question step:** exactly one decision carries outcomes, either the own `options` or one keyed decision, and there is no sign-off. `movingAnswer` reads the moving decision from `answer_parts`, including the own decision (key `""`), so a step question with screenshots beside it moves the run by the pick and not by the answer text. With one answered part, the answer text is unchanged, so `answerWord` reads it as it does today.
- `writeUp` checks "has a sign-off" against the step's kind instead of `!!args.review`, and the refusals say what the step needs ("this step is a review: add a sign-off (review or sign_off)").
- Still refused at a step: `about_question`, `about_request`, `order_command`. The tier still comes from the step.
- `askStep` and the ordinary path share one function for keeping and checking files. Today `askStep` has its own copy.

## 7. Security

- **Files only from inside the project folder.** Every evidence file is checked on asking with the file viewer's rules (`resolveInside`, no links out), and media is checked again on every play. The page names a file only **by its index** in a question it may read: `GET /api/questions/:id/evidence/:n` for text and Markdown (as today), the image routes for pictures, and **one new route** `GET /api/questions/:id/evidence/:n/media`. That route serves only a file the question lists as audio or video, through `serveMedia` with the type taken from the first-byte check. `?download=1` sends it as an attachment. Every route needs the cookie and the Host check, as all routes do. The CSP's `default-src 'self'` already allows same-origin media.
- **Markdown never runs HTML.** It is rendered by the page's `Markdown` component (react-markdown, GFM, colours) without `rehype-raw`, so raw HTML is not rendered. It gets no `sessionId` and no `onOpenFile`: pictures in it show "[image not shown: …]", and relative file links are not followed. Web links open as they do in chat. A test feeds it `<script>`, `<img onerror>`, `<iframe>` and a `javascript:` link.
- **Permission and order questions keep their exact shape** (rules 9, 10, 18): no session can surround a permission request with blocks.
- Nothing new is sent outside this Ledung. Media is never pushed over the board, and over a link only as `message_manager` sends it today.

## 8. Parts, done-when, estimates

| Part | What | Done when | Estimate |
|---|---|---|---|
| **A. Tool shape and rules** | the blocks in `askedQuestion`; the rule table above; old fields mapped; `v: 2`, `evidenceFiles`, `signOff` stored; the two helpers; `questionText`; the description regrouped by block | tests: every row of section 3 that goes or changes (accepted and mapped), every row that stays (refused with its text); an old review, an old screenshot question with options, and an old request read and answer byte-for-byte as before | 60–90 min |
| **B. Answer and runs** | `requestModel` for `v: 2` (all answered blocks count); the own decision line and `answer_parts`; `writeUp` by sign-off; `movingAnswer` for the own decision | tests: a review + options answers in the request form; a single part is identical to the preset; a question step with screenshots moves by the pick; a review step with decisions moves by the sign-off | 45–60 min |
| **C. Evidence kinds and media route** | media checked on asking with `openProjectAudio`/`openProjectVideo`; path + size + mtime recorded; `…/evidence/:n/media`; linked audio from its copy; refusals for container projects | tests in `files.test.ts` and `server-security.test.ts`: renamed `.exe` → `.mp4` refused; a path outside the folder refused; the route serves only listed media and returns 206 on Range; no cookie → refused; a changed file is flagged | 45–60 min |
| **D. EvidenceBlock on the page** | players, rendered Markdown + Source, Download fallback, changed/gone chips, keys; used in three places | a throwaway Ledung on port 4694 (Haiku session) asks a request with a log, a PNG, an MP3, an MP4, an `.md`, one decision and a sign-off; dark screenshots at 1280 and 390 px; an old review shows as before | 60–90 min |
| **E. Review and docs** | code review; CHANGELOG; tool and board hint texts; pr-review.md and request-blocks.md point here | review clean, `npm run check` passes | 20–30 min |

That is about 4–5½ h of session time in all, plus waits for Simon's look at the screenshots, the code review rounds, CI and the merge.

## Decisions for Simon

| # | Choice | Recommendation |
|---|---|---|
| **D1** | **Evidence field shape.** (a) `evidence` is text *or* `{ text, files }`; (b) a list of items, each text or a file, in any order; (c) text stays `evidence` and `evidence_files` is added. | **(a).** It is one field, today's string keeps working, and the order on the page stays fixed. (c) is the two-field split this issue removes. |
| **D2** | **Media: streamed or copied.** (a) Streamed from the project file, with no size limit, and flagged when it has changed since asking; (b) a kept copy like the other evidence, capped (e.g. 50 MB video). | **(a).** It reuses the side panel's streaming (#520/#569) and costs nothing in the data folder. The flag keeps history honest. The cost: a deleted file can't be replayed later. |
| **D3** | **Old screenshot questions with options.** (a) They keep today's page (options shown, not answered); only new ones answer their options; (b) old open ones switch too. | **(a).** An open old question's asker expects only verdicts back. |
| **D4** | **`review` without a sign-off** (`sign_off: false`). (a) Allowed: sections as context beside decisions; (b) not allowed: `review` always signs off. | **(a).** It is what "all blocks for all types" means. The default stays the sign-off, so a plain review is unchanged. |
| **D5** | **Old `.md` evidence.** (a) Rendered too, with Source; (b) only new requests render it. | **(a).** It is one component and the source is one click away. Strictly this goes beyond "old questions show exactly as before". |
| **D6** | **Video from a linked computer.** (a) Not in this round; (b) add video to what `message_manager` streams. | **(a).** (b) changes the link protocol on both computers; it is its own issue. |

## Not in this design

- Judging audio or video with Pass/Fail: screenshots to judge stay images.
- Media on board posts; thumbnails or transcoding made by Ledung.
- Media in container projects (they follow the side panel when it gains them).
