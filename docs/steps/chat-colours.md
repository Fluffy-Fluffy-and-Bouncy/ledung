# Colour highlights in the chat — proposal

Dec 1, 2026 · **Proposal, nothing built** (issue #537, run-242). Mock-ups, the proposed CSS and the script that made them are in [chat-colours/](chat-colours/).

**Done when:** a session's message using the notation shows tinted highlights, chips and boxes in the chat at 1280 and 390 px in dark mode, readable in light mode; every session knows the notation without setup, and a project with colours off sends none of it; question and review pages render the same text the same way; unknown or malformed notation stays plain text; nothing from a session becomes HTML or CSS, no notation clashes with Markdown, and no meaning is shown by colour alone.

## Why

> "Would it be possible to allow color coding within the Ledung chat? That could make it easier to structure messages meant to be read by us. Imagine if you made a list where you highlighted things in different colors." … "Is it possible to back highlighting instead of coloring the text itself?" … "I think I want to build that, and then it includes the knowledge so sessions can use it." (Simon, 2026-12-01)

Managers' reports are long lists (done, building, waiting for your go, parked). Today the only emphasis is bold, so "this is done" and "this is wrong today" look alike. The agreed direction is in the issue: background bands, fixed status meanings, a few free colours, three forms, a marker with each meaning, no HTML from sessions, taught by Ledung's own instructions.

## What it does

### The notation

| Form | Written as | Shown as |
|---|---|---|
| **Chip** (a short status label) | `:ok[merged]` `:warn[your go]` `:bad[CI failing]` `:info[building]` `:skip[parked]` | a small rounded pill: marker + words, tinted |
| **Highlight** (words in a sentence) | `:hl-warn[parts 3–4 aren't in a dev build yet]`, likewise `hl-ok`, `hl-bad`, `hl-info`, `hl-skip` | a highlighter band behind the words, marker in front; the text keeps its colour |
| **Free colours** (no fixed meaning) | chips `:violet[…]` `:teal[…]` `:pink[…]`, highlights `:hl-violet[…]` … | as above, with the colour's shape as marker; the message says what each means |
| **Box** (a whole paragraph) | GitHub alerts: `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]` on the quote's first line | a tinted block with a stripe and a fixed title (marker + "Note", "Tip", …); on GitHub it shows as GitHub's own alert |

**Why this shape:** `:name[words]` is the inline form of the "generic directives" proposal for CommonMark (what `remark-directive` reads), so it is a known extension rather than an invented one. It clashes with nothing Markdown or GFM has: `~~` (strikethrough), `==` (used in prose and code comparisons), `{…}` and `<…>` all stay as they are. Ledung recognises **only the fixed names above** and only when the colon starts a word, so `10:30[x]`, `:green[…]`, `:ok [x]` and anything in code stay exactly as written (see `palette-dark-light.png`, last line). On GitHub and in a terminal the raw text still reads sensibly (`:ok[merged]`).

Boxes map GitHub's five kinds onto the status meanings: NOTE → information (blue, i), TIP → good (green, ✓), IMPORTANT and WARNING → attention (amber, !), CAUTION → problem (red, ✕). An unknown kind (`[!DONE]`) stays a plain quote.

**How it degrades** (GitHub's documented alert rules; not checked by posting anything):
- **On GitHub** (an issue, PR or `.md` file the session writes): boxes show as GitHub's own coloured alerts, because the five kinds are GitHub's. GitHub needs `[!KIND]` alone on the quote's first line; that is why open choice E keeps titles fixed. Chips and highlights show as their raw text, `:ok[merged]`, which still reads.
- **As plain text** (a terminal, an e-mail, a notification before part 3 strips it): `> [!WARNING]` reads as a labelled quote and `:warn[your go]` as a tagged word. Nothing is lost except the colour.

### Meanings, markers and palette

The status meanings are fixed in every project; a workflow or a manager may choose the words inside the brackets, never which colour means what.

| Name | Meaning | Marker | Band dark / light | Ink dark / light |
|---|---|---|---|---|
| `ok` | done, good | ✓ | `#213d2a` / `#d9f0de` | `#81c995` / `#256b2a` |
| `warn` | needs attention | ! | `#43361a` / `#fcecc4` | `#f2b84b` / `#8a5a00` |
| `bad` | problem, risk | ✕ | `#4a2523` / `#fbdcd9` | `#f28b82` / `#b3261e` |
| `info` | information | i | `#1f3050` / `#dce6fa` | `#7aa2f7` / `#3459b3` |
| `skip` | unimportant, skipped | – | `#2c3039` / `#e9ecf0` | `#9aa1ad` / `#5a606c` |
| `violet` | free | ◆ | `#352a52` / `#e8e0fa` | `#b69cf6` / `#6a4bc4` |
| `teal` | free | ▲ | `#173c3b` / `#d3efec` | `#5fd1c5` / `#0d6b64` |
| `pink` | free | ● | `#4a2340` / `#f9dcec` | `#f48fc8` / `#a8327a` |

The dark inks are Ledung's existing status colours (`--ok`, `--danger`, the waiting dot, `--accent`, `--muted`). Contrast (WCAG): normal text on every band is 9.4–10.6 in dark and 12.8–14.1 in light; every marker on its band is at least 5.1 in dark and 4.5 in light. The free colours keep away from the status hues (green, amber, red, blue); pink is the closest (to red) and is told apart by its ● marker.

Markers carry the meaning without colour; the chip's words carry it for screen readers, and each status marker has a title ("done", "attention", …).

### Mock-ups (real message, dark mode)

The manager's status report of today 22:15 (lightly trimmed), [before](chat-colours/message-before.md) and [with the notation](chat-colours/message-after.md). The "after" text uses chips at the start of items, one amber and one red highlight, the two free colours as a key for "Waiting for your go" ("◆ small fix / ▲ design first"), and two boxes.

- Phone, side by side (today · coloured text · highlights): [compare-390-dark.png](chat-colours/shots/compare-390-dark.png)
- 1280: [today](chat-colours/shots/today-1280-dark.png) · [coloured text](chat-colours/shots/text-1280-dark.png) · [highlights](chat-colours/shots/highlight-1280-dark.png)
- 390 one by one: [today](chat-colours/shots/today-390-dark.png) · [coloured text](chat-colours/shots/text-390-dark.png) · [highlights](chat-colours/shots/highlight-390-dark.png)
- Every form and colour, dark and light, plus notation that stays plain: [palette-dark-light.png](chat-colours/shots/palette-dark-light.png); the message in light mode: [highlight-1280-light.png](chat-colours/shots/highlight-1280-light.png)

They are rendered with today's renderer (react-markdown + remark-gfm), today's `styles.css`, and a prototype of the plugin (`chat-colours/mockup.mjs`), in the chat's message markup; the sidebar is an empty strip. Coloured text works but is thinner to scan; the bands stand out more and keep the words at full contrast.

## Exact instruction lines

Added to `instructions()` in `src/sessions/tools.ts` for every session (managers, chats, managed sessions), when colours are on for its project:

```
Ledung shows colour in your messages, questions and reviews. Use it sparingly, for status and what must not be missed, never decoration; colour never replaces the words.
Chips (short labels): :ok[merged] done or good, :warn[your go] needs attention, :bad[CI failing] problem or risk, :info[building] information, :skip[parked] unimportant or skipped. Highlight words in a sentence: :hl-ok[…], :hl-warn[…], :hl-bad[…], :hl-info[…], :hl-skip[…]. These meanings are fixed; choose the words, never swap the colours.
Free colours with no fixed meaning: :violet[…], :teal[…], :pink[…] and :hl-violet[…] etc.; say in the same message what each stands for. A whole paragraph: GitHub alerts, a quote starting with > [!NOTE], [!TIP], [!IMPORTANT], [!WARNING] or [!CAUTION]. Only these names work; keep the bracketed text short and plain (bold and code are fine, no nesting), and never use HTML.
```

About 900 characters. `mcpLimitFor` already raises Claude Code's limit to fit (issue #32), so nothing is cut; the cost is those characters in every session's context.

## How a project switches it off

A project setting **Colours in messages** (Settings → the project, next to the question tiers), stored as `"chatColours": false` in the project's config; none means on. With it off, the project's sessions don't get the three lines. The page still renders the notation wherever it appears (see open choice C), so turning it off changes what sessions are taught, not how existing messages look. It goes in the Ledung Helper's settings list (`helper-settings.ts`) too. A workflow can't switch it on or off; its text may name the labels (e.g. "use :warn[your go] for waiting items"), and the instructions say the meanings are fixed.

## Security

- **No HTML from sessions, as today:** react-markdown runs without `rehype-raw`, so `<span style=…>` stays text. The plugin creates only `span` and `div` elements, with class names and box titles from a fixed table inside Ledung; nothing a session writes becomes a class, a style, an attribute or a title. Unknown names are left as text, never passed through.
- **Can't pass for Ledung:** chips have no border, no pointer cursor and are smaller than text, so they don't look like buttons; boxes live inside the message bubble (with its sender line above), use GitHub's five titles only, and never Ledung's own card style (the amber permission and question cards keep their border and buttons). A session can't make a box titled "Ledung" or "Permission".
- Files (`FileViewer`) and question/review pages use the same `Markdown` component, so the rules hold there too; nothing new is fetched, no new endpoints.

## Parts

1. **Renderer plugin** (`web/src/colours.ts`, used in `Markdown.tsx`). A remark plugin: inline names via a regex on text nodes, extended to wrap formatted words (bold, code) between an opening and closing text node; GitHub alerts on blockquotes; escaped `\:ok[` stays text (check against the source position, since the parser drops the backslash). *Done when:* unit tests cover every name, every alert, the plain-text cases (unknown name, space, code, `10:30[x]`, escape, unclosed bracket, HTML inside), and that the output has no `style` attribute or unknown class.
2. **Styles** (`web/src/styles.css`): the palette and forms from `chat-colours/colours.css`. *Done when:* the mock-up message looks as in the shots at 1280 and 390 in dark, and the palette sheet is readable in light.
3. **Plain-text places**: notifications, the pinned strip and anywhere text is shortened show `✓ merged` instead of `:ok[merged]`, and the box marker line instead of `[!NOTE]`. *Done when:* a test turns the "after" message into the expected plain text.
4. **Instructions and switch** (`src/sessions/tools.ts`, `src/config.ts`, project settings page, helper settings). *Done when:* a test checks the lines are present by default and absent with `chatColours: false`, and **a test checks that every name in the instructions is one the plugin knows and vice versa** (both read one shared list), so they can't drift.
5. **Question and review pages**: nothing to build beyond 1; *done when* the same text shows the same on Waiting for you, a question page and a review page (screenshot check).
6. **CHANGELOG** bullet and a short section in the user docs listing the notation.

About 60–90 min of session time for parts 1–6, plus review and Simon's look at the screenshots.

## Open choices

**A. Highlights or coloured text.** *Recommend highlights (bands)*, as in the mock-ups: stronger when scanning, text keeps full contrast. Coloured text is the shown alternative.

**B. Three free colours or two.** *Recommend three* (violet, teal, pink): the mock-up needed two, but a key with three groups is common. Pink is the nearest to red; if it reads too close in the palette sheet, drop it and keep two.

**C. With colours off, does the page still render notation?** *Recommend yes:* switching off only stops teaching it. Rendering it as raw text would make old messages ugly and gain nothing, since the notation can't do anything unsafe.

**D. Chips vs highlights as two names (`:ok` and `:hl-ok`).** *Recommend two names:* a chip is a label in front of an item, a highlight is words inside a sentence, and they look different on purpose. The alternative, one name rendered by length, is less predictable for sessions.

**E. A box title of the session's own (`> [!NOTE] Before you merge`).** *Recommend not:* GitHub then doesn't show the alert at all, and fixed titles keep boxes from impersonating anything. A bold first line inside the box does the same job (as in the mock-up).
