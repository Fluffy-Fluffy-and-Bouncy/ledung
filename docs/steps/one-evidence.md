# One evidence for every question — proposal

Dec 10, 2026 · **Proposal**, not approved. Issue #576 (run-520).

**Done when:** any question, review or request can carry evidence: what was checked as text, plus files: screenshots, GIF/WebP clips, text files and logs, Markdown, audio and video. They are given through one `evidence` field of `ask_user` and shown in the one Evidence block of the request page. Audio and video play with the browser's own controls, also at 390 px. A `.md` file is shown rendered, with a way to see its source. Every limit is in the tool description and is refused with a clear reason. Old questions and reviews show as before, and board and linked-computer files keep working.

## Why

Simon, 2026-12-10: "Why are there two different evidence thing? Shouldn't it be the same component?" … "Ok, I want to try to standardize this." … "So we should merge the evidence things? Also, I want to support audio and video, and as well as md representations (not only the md file code)."

Since #502 the page has one Evidence block, but what can go into it depends on how the question was asked:

| Today | Where | What |
|---|---|---|
| `evidence` | any question or request | Markdown text only ("What was checked", folded) |
| `review.evidence` | a review only | up to 10 files with a caption: PNG/JPEG, GIF/WebP (#552), `.txt`/`.log`/`.md` |
| `screenshots` | any question | images to **judge** (Pass/Fail/Unsure + note): a different thing, unchanged here |

So an ordinary question can't show a log file. Audio and video can't be evidence at all, although `save_file` and linked computers already handle audio. A `.md` file is shown as its source text.

## What it does

### 1. One `evidence` field in `ask_user`

`evidence` takes either form:

- **a string**, as today: the text of what was checked (Markdown). Every asker that sends text today keeps working unchanged.
- **an object** `{ text?, files? }`: `text` is that same Markdown, and `files` is a list of `{ file, caption }` (caption is one line, at most 300 characters). Each file is in the project folder, relative to it, or is a `board:` or `linked:` file the session received.

This works on any question, request or review. `review.evidence` is still accepted as the older form, with the same meaning, but is no longer described in the tool. A review that gives both `review.evidence` and `evidence.files` is refused ("give the files once, in evidence.files"). A review no longer refuses `evidence` (today it is in `NOT_IN_A_REVIEW`): its text shows as "What was checked", above the files.

At a run's person step (`askStep`), the same code path keeps and checks the files. Today that step has its own copy of the keep logic, which this replaces.

### 2. Kinds and limits (stated in the tool description, refused with the reason)

| Kind | Files | Checked by | Max per file |
|---|---|---|---|
| Image | `.png`, `.jpg`/`.jpeg` | first bytes, as today | 5 MB |
| Moving image | `.gif`, `.webp` | first bytes (#552) | 5 MB |
| Text | `.txt`, `.log` | named so, no NUL bytes | 512 KB |
| Markdown | `.md` | as text | 512 KB |
| **Audio (new)** | `.mp3`, `.wav`, `.ogg`, `.m4a`, `.flac` | first bytes, the same checks the linked computers use today (`src/remote/stream-kinds.ts`) | **25 MB** |
| **Video (new)** | `.mp4`, `.webm` | first bytes: `ftyp` box with a video brand for MP4; EBML header with doc type `webm` | **50 MB** |

- **Count:** at most 10 files per question, as a review's limit is today. In a request, files and screenshots together are still at most 40 (D8 of request-blocks).
- **Total:** at most 100 MB of files per question.
- **Refusals:** each one names the file and the rule, and ends "Nothing was asked.", as today's refusals do. For example: `Evidence 3 (demo.mov) can't be attached: only .mp4 and .webm video play in the browser. Nothing was asked.` or `… is 72 MB; a video is at most 50 MB.` A file is never left out quietly. The refusal comes when the question is asked, so the session can still fix it.
- **Kept copies:** as for every question since #306, each file is copied into Ledung's data folder when the question is asked, and the page only ever shows that copy. Audio and video are kept exactly as they came: there is no conversion. They are pruned with the question's history, as the other copies are.

### 3. How it is stored (no migration)

Details are one JSON column, so no database migration is needed. New questions store the files at the top level, as `details.evidenceFiles: EvidenceFile[]` (`{ file, caption, kind }`), with `kind` one of `image | text | audio | video`.

Old reviews keep `review.evidence` exactly as stored and are never rewritten. One helper, `evidenceFiles(details)`, reads `details.evidenceFiles ?? details.review?.evidence ?? []`, and every reader uses it: the page, the text route, `questionText`, `pictureCount`. An old file with no `kind` is still shown as an image, as today.

`questionText` (what the chat, managers and notifications show) lists the files under **Evidence** for any question, in the same way it lists a review's files today.

### 4. What is shown: the Evidence block

The Evidence block on the request page shows, top to bottom:

1. **What was checked**: the text, folded, as today.
2. **Pictures**: images and GIF/WebP as thumbnails that open large with ‹ ›, as today.
3. **Players**: audio as a full-width `<audio controls>`, and video as `<video controls playsinline preload="metadata">` at most the column's width and 60 % of the window's height. Each has its caption and file chip above it. If the browser can't play a file (for example HEVC video in Firefox), the box says "This browser can't play it" and gives a **Download** link to the same copy.
4. **Text files**: as today, the first lines in a fixed-width font, which unfold to the whole file.
5. **Markdown files**: shown **rendered** by the page's own Markdown component (headings, lists, GFM tables, colour chips), folded to a set height with "Show all". A **Source** toggle switches to the text view of point 4, and a Copy button copies the source.

All of this is one `EvidenceBlock` component. The request page uses it for every question, `RefersTo` uses it for an earlier question's evidence, and the run-step questions picker uses it too. `ReviewEvidenceList` is folded into it.

At 390 px the players fill the width, the thumbnails wrap as today, and the native controls stay usable. Key handling: while a player has the focus, its own keys (Space, arrows) belong to it. The request page's 1–9 and arrow keys don't act there, the same rule as a text box. Tab reaches each player as one stop.

### 5. Board and linked computers

- **Board:** a `board:` file a manager received can be given in `evidence.files` of any question, not only a review (PNG, JPEG and text, as board posts carry today). `board_post` itself is unchanged: audio and video can't be posted to a board. The board's hint text ("…or in a review its evidence file") now names `evidence.files`.
- **Linked computers:** a `linked:` file is accepted as evidence in the kinds it can arrive in. That is PNG, JPEG and text as today, plus the audio kinds that already arrive by stream (#159). Video doesn't arrive over a link today, so a `linked:` video can't be evidence (see D6).

### 6. Security

- **Files only from inside the project folder.** Every file is checked on asking with the file viewer's rules (`readProjectBytes`: inside the folder, no links out). A board or linked file comes from Ledung's own copies, as today. The page only ever reads the **kept copy** that the question names, by its index, so it can't name a path.
- **A new read-only route for audio and video**, `GET /api/questions/:id/evidence/:n/media`. Like every route, it requires the cookie and the Host check. It serves only a file the question lists with kind `audio` or `video`, and checks the copy's first bytes again before serving. It sends a fixed `Content-Type` from that check, `nosniff` and `Content-Disposition: inline`, and supports `Range` (seeking in video, and Safari needs it). `?download=1` sends it as an attachment. No other new way to read a file is added: images keep the image routes, and text and Markdown keep `GET questions/:id/evidence/:n` (moved from `review.evidence` to `evidenceFiles`). The CSP stays as it is: `default-src 'self'` already allows same-origin media.
- **Markdown never runs HTML.** It is rendered by react-markdown without `rehype-raw`, so raw HTML in the file is not rendered (no `<script>`, `<iframe>` or `onerror`). Pictures inside it are not loaded and show "[image not shown: …]", because the component gets no `sessionId`. Links to the web open as they do in chat. Relative file links are not followed, since the copy has no folder around it. A test feeds it `<script>`, `<img onerror>` and a `javascript:` link.
- Nothing is sent anywhere new: evidence stays in this Ledung, as before.

## Parts and done-when

| Part | What | Done when | Estimate |
|---|---|---|---|
| **A. Shape and store** | `evidence` string-or-object in the tool schema; `review.evidence` as the older form; `evidenceFiles` stored; the `evidenceFiles()` helper; `questionText`; count/total refusals; `askStep` on the same path; tool and board hint texts | tests: an ordinary question with a log and a PNG stores both; an old review row reads the same; a review keeps its three sections and sign-off; every refusal's text | 45–60 min |
| **B. Kinds and the media route** | audio/video recognised by first bytes and name; size limits; kept as they came (local, container, `linked:` audio); `…/evidence/:n/media` with Range | tests in `files.test.ts` and `server-security.test.ts`: a renamed `.exe` as `.mp4` is refused; a path outside the folder is refused; the route serves only listed audio/video files, returns 206 on `Range`, needs the cookie | 45–75 min |
| **C. The Evidence block** | `EvidenceBlock` with players, rendered Markdown + Source, Download fallback, keys; used on the request page, in `RefersTo` and in the picker | a throwaway Ledung (Haiku session) asks one question with a log, a PNG, an MP3, an MP4 and an `.md`; dark-mode screenshots at 1280 and 390 px; an old review from before the change shows the same | 60–90 min |
| **D. Review and docs** | code review; CHANGELOG; this doc marked approved/built | review clean; `npm run check` passes | 20–30 min |

That is about 3–4 h of session time in all, plus waits for Simon's look at the screenshots, CI and the merge.

## Decisions for Simon

| # | Choice | Recommendation |
|---|---|---|
| **D1** | **Tool shape.** (a) `evidence` is a string *or* `{ text, files }`; (b) `evidence` is a list of items, each text or a file, in any order; (c) keep `evidence` as text and add `evidence_files`. | **(a).** It is one field, as Simon asked. Today's string keeps working, and the order on the page stays fixed (text, then files), as with request-blocks D1. (c) is the two-field split this issue removes. |
| **D2** | **Storage of old reviews.** (a) Old rows are left as they are and read through one helper; (b) a migration moves `review.evidence` into `evidenceFiles`. | **(a).** It needs no migration and doesn't rewrite stored answers, and it is one function. |
| **D3** | **Limits.** Audio 25 MB, video 50 MB, 10 files, 100 MB per question. | **As stated.** A minute of 1080p screen recording is usually under 50 MB. Every copy is kept in the data folder for the history (#306), so bigger files add up. |
| **D4** | **Video formats.** (a) `.mp4` and `.webm` only; (b) also `.mov`/`.mkv`. | **(a).** These play in every browser Simon uses, including the phone. `.mov`/`.mkv` often don't play in the browser at all. The refusal says to convert the file. |
| **D5** | **Old `.md` evidence.** (a) Rendered too, with Source; (b) only new questions render Markdown, old ones stay source. | **(a).** It is one component, and the source is one click away. Strictly this goes beyond "old questions show exactly as before" (Done 2), so it is Simon's call. |
| **D6** | **Video from a linked computer.** (a) Not in this round: a linked computer sends audio but not video, as today; (b) add `.mp4`/`.webm` to the kinds a link streams. | **(a).** (b) changes the link protocol on both computers and is its own issue. |

## Not in this design

- Screenshots to **judge** (`screenshots`, with Pass/Fail/Unsure) stay a separate field: they ask for an answer, and evidence doesn't.
- Audio and video on board posts.
- Thumbnails or posters made by Ledung for video (the browser shows the first frame with `preload="metadata"`).
- Transcoding of any kind.
