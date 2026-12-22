// Colour in sessions' messages (issue #537, docs/steps/chat-colours.md): the one list of names, markers and box kinds
// that the page's renderer (web/src/colours.ts), the plain-text places and Ledung's instructions to sessions all read,
// so what sessions are taught and what the page knows can't drift apart (part 4).

/** A colour a session may name. Status colours have a fixed meaning in every project; free ones are explained in the message. */
export interface ChatColour {
  name: string;
  /** Shown in front of the words, so the meaning never rests on colour alone. */
  mark: string;
  /** The marker's title, for status colours: what it means in a word. */
  meaning?: string;
  /** What it stands for, as the instructions say it. */
  stands?: string;
  /** The example word in the instructions. */
  example?: string;
}

// ✕ with VS15, so it draws as text, not as an emoji, next to the others.
export const STATUS_COLOURS: readonly ChatColour[] = [
  { name: 'ok', mark: '✓', meaning: 'done', stands: 'done or good', example: 'merged' },
  { name: 'warn', mark: '!', meaning: 'attention', stands: 'needs attention', example: 'your go' },
  { name: 'bad', mark: '✕\uFE0E', meaning: 'problem', stands: 'problem or risk', example: 'CI failing' },
  { name: 'info', mark: 'i', meaning: 'information', stands: 'information', example: 'building' },
  { name: 'skip', mark: '–', meaning: 'skipped', stands: 'unimportant or skipped', example: 'parked' },
];

/** Three free colours (Simon, 2026-12-01, request #2647), away from the status hues; each with a shape of its own. */
export const FREE_COLOURS: readonly ChatColour[] = [
  { name: 'violet', mark: '◆' },
  { name: 'teal', mark: '▲' },
  { name: 'pink', mark: '●' },
];

export const CHAT_COLOURS: readonly ChatColour[] = [...STATUS_COLOURS, ...FREE_COLOURS];
export const colourOf = (name: string): ChatColour | undefined => CHAT_COLOURS.find((c) => c.name === name);

/** GitHub's five alert kinds, mapped onto the status colours, with their fixed titles (open choice E: no titles of a session's own). */
export const BOX_KINDS: Readonly<Record<string, { colour: string; title: string }>> = {
  NOTE: { colour: 'info', title: 'Note' },
  TIP: { colour: 'ok', title: 'Tip' },
  IMPORTANT: { colour: 'warn', title: 'Important' },
  WARNING: { colour: 'warn', title: 'Warning' },
  CAUTION: { colour: 'bad', title: 'Caution' },
};

const NAMES = CHAT_COLOURS.map((c) => c.name).join('|');

/**
 * The opening of `:name[words]` or `:hl-name[words]`, only for the names above and only where the colon starts a word,
 * so `10:30[x]`, `a::ok[x]` and `\:ok[x]` stay as written. Group 1 is "hl-" for a highlight, 2 the name. The renderer
 * finds the closing itself: the words hold no unescaped bracket and no line break (no nesting; an unclosed bracket stays
 * text), and may run across bold or code words (`:ok[**merged** into main]`).
 */
export const openingPattern = () => new RegExp(String.raw`(?<![\w:\\]):(hl-)?(${NAMES})\[`, 'g');

/** A box's first line in a quote's text, as the parser gives it (no "> "): `[!NOTE]` alone on the line. */
export const BOX_LINE = new RegExp(`^\\[!(${Object.keys(BOX_KINDS).join('|')})\\][ \\t]*(?:\\n|$)`, 'i');

/** The box's title line: its marker and fixed title. */
export function boxTitle(kind: string): { colour: ChatColour; title: string } | null {
  const k = BOX_KINDS[kind.toUpperCase()];
  const colour = k && colourOf(k.colour);
  return k && colour ? { colour, title: k.title } : null;
}

/**
 * A link to a question (issue #782): `:q[12]`, only where the colon starts a word, as for the colours. Group 1 is its
 * number. `#12` stays a ticket's link, so a question has a mark of its own.
 */
export const questionRefPattern = () => /(?<![\w:\\]):q\[(\d{1,9})\]/g;

/** A question link as plain text: what the page shows for one it can't link (unknown, or a locked project's). */
export const questionRefPlain = (id: number | string) => `question #${id}`;

/** For the plain form: a code span outside notation stays as written (group 1); notation's words may hold code spans
 *  and escaped characters, as the renderer allows (`:ok[**merged** into `main`]`, `:ok[a\]b]`). Group 5: a question link. */
const PLAIN = new RegExp(String.raw`(${'`'}+[^${'`'}]*${'`'}+)|(?<![\w:\\]):(hl-)?(${NAMES})\[((?:${'`'}[^${'`'}\n]*${'`'}|\\.|[^\[\]\n\\${'`'}])+)\]|(?<![\w:\\]):q\[(\d{1,9})\]`, 'g');

/**
 * The notation as plain text, for the places that show text without Markdown (notifications, excerpts; part 3):
 * `:ok[merged]` → `✓ merged`, a box's `[!WARNING]` line → `! Warning`. Code spans and fenced code stay as written.
 */
export function plainColours(text: string): string {
  let fence: string | null = null;
  return text.split('\n').map((line) => {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = f[1]![0]!;
      else if (f[1]![0] === fence) fence = null;
      return line;
    }
    if (fence) return line;
    const box = /^(\s*(?:>\s*)+)\[!(\w+)\]\s*$/.exec(line);
    const t = box && boxTitle(box[2]!);
    if (box && t) return `${box[1]}${t.colour.mark} ${t.title}`;
    return line.replace(PLAIN, (whole, code: string | undefined, _hl, name: string | undefined, words: string, question: string | undefined) =>
      code ? whole : question ? questionRefPlain(question) : `${colourOf(name!)!.mark} ${words}`);
  }).join('\n');
}

/**
 * The line that teaches question links (issue #782), to managers and chats, which write to the person; colours on or
 * off, since the page renders the link either way, as it does the colours (Simon, 2026-12-01). Short: a manager's
 * instructions had about 80 characters left within what Ledung may raise Claude Code's limit to (#32).
 */
export const questionRefInstruction = (who: string) => `Write :q[N] to link ${who} to question N; #N stays a ticket.`;

/** Ledung's lines to every session of a project with colours on (design, "Exact instruction lines"); built from the lists above. */
export function colourInstructions(): string[] {
  const chips = STATUS_COLOURS.map((c) => `:${c.name}[${c.example}] ${c.stands}`).join(', ');
  const highlights = STATUS_COLOURS.map((c) => `:hl-${c.name}[…]`).join(', ');
  const free = FREE_COLOURS.map((c) => `:${c.name}[…]`);
  const kinds = Object.keys(BOX_KINDS).map((k) => `[!${k}]`);
  return [
    'Ledung shows colour in your messages, questions and reviews. Use it sparingly, for status and what must not be missed, never decoration; colour never replaces the words.',
    `Chips (short labels): ${chips}. Highlight words in a sentence: ${highlights}. These meanings are fixed; choose the words, never swap the colours.`,
    `Free colours with no fixed meaning: ${free.join(', ')} and :hl-${FREE_COLOURS[0]!.name}[…] etc.; say in the same message what each stands for. ` +
      `A whole paragraph: GitHub alerts, a quote starting with > ${kinds.slice(0, -1).join(', ')} or ${kinds.at(-1)}. Only these names work; keep the bracketed text short and plain (bold and code are fine, no nesting), and never use HTML.`,
  ];
}
