// The request page's keys (issue #542; Simon, 2026-12-02: "I want to be able to navigate through an entire question
// with just the keyboard"). Since #502, 1–9 only picked while the focus was inside a decision, so after opening a page
// they seemed gone. Here they go to the part the focus is in, else the first part still open, so they work the moment a
// page opens, on every kind of request. Kept apart from the page so the rules are tested without a browser.

/** Where the page is when a key is pressed. */
export interface RequestKeyState {
  key: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
  /** The key held down, repeating. */
  repeat: boolean;
  /** The focus is in a text box: typing there is text, never a pick (Done 9). */
  inText: boolean;
  /** Nothing on the page has the focus. */
  nothingFocused: boolean;
  /** The part the focus is in ("d:<key>" or "sign-off"), if any. */
  part: string | null;
  /** The request is still open to answer. */
  open: boolean;
  /** The decisions in page order, by part id, with how many options each has. */
  decisions: readonly { id: string; options: number }[];
  signOff: boolean;
  /** The parts still to answer, by id. */
  left: readonly string[];
  /** How many screenshots there are to judge. */
  shots: number;
  /** A large view over the page: the screenshots (which take their own keys) or an evidence image. */
  large: null | { kind: 'shots' } | { kind: 'evidence'; at: number; count: number };
}

export type RequestKeyAction =
  /** Taken, nothing else to do: a held Ctrl+Enter, so it never sends twice (Done 9). */
  | { do: 'swallow' }
  | { do: 'send' }
  | { do: 'blur' }
  | { do: 'back' }
  | { do: 'part'; dir: 1 | -1 }
  | { do: 'pick'; part: string; option: number }
  | { do: 'other'; part: string }
  | { do: 'signOff'; verdict: 'accept' | 'changes' }
  /** No decision or sign-off to pick in: open the screenshots, where 1–3 judge. */
  | { do: 'judge' }
  | { do: 'note' }
  | { do: 'sidebar' }
  | { do: 'conversation' }
  | { do: 'step'; dir: 1 | -1 }
  | { do: 'evidence'; to: number | null }
  /** Tab with nothing focused: into the request (the top of its content), or Shift+Tab to Send, not through the sidebar first. */
  | { do: 'enter'; last: boolean }
  /** Tab inside the large evidence image: the focus stays in it (it is a dialog). */
  | { do: 'trap'; back: boolean };

/** The part a digit picks in: the one the focus is in, else the first still open, else the first. */
export function digitTarget(s: Pick<RequestKeyState, 'part' | 'decisions' | 'signOff' | 'left'>): string | null {
  const order = [...s.decisions.map((d) => d.id), ...(s.signOff ? ['sign-off'] : [])];
  if (s.part && order.includes(s.part)) return s.part;
  return order.find((id) => s.left.includes(id)) ?? order[0] ?? null;
}

/** What a key does on the request page, or null when the page leaves it alone (the browser's own, or the large view's). */
export function requestKey(s: RequestKeyState): RequestKeyAction | null {
  const sendKey = (s.ctrl || s.meta) && s.key === 'Enter';
  if (sendKey) {
    if (!s.open) return null;
    return s.repeat ? { do: 'swallow' } : { do: 'send' };
  }
  if (s.large?.kind === 'shots') return null;
  if (s.large?.kind === 'evidence') {
    const { at, count } = s.large;
    if (s.key === 'Escape') return { do: 'evidence', to: null };
    if (s.key === 'ArrowRight' && !s.alt) return { do: 'evidence', to: (at + 1) % count };
    if (s.key === 'ArrowLeft' && !s.alt) return { do: 'evidence', to: (at - 1 + count) % count };
    if (s.key === 'Tab') return { do: 'trap', back: s.shift };
    return null;
  }
  if (s.key === 'Escape') return s.inText ? { do: 'blur' } : { do: 'back' };
  if (s.alt && (s.key === 'ArrowDown' || s.key === 'ArrowUp')) return { do: 'part', dir: s.key === 'ArrowDown' ? 1 : -1 };
  if (s.inText || s.ctrl || s.meta || s.alt) return null;
  if (s.key === 'Tab' && s.nothingFocused && s.open) return { do: 'enter', last: s.shift };
  const k = s.key.toLowerCase();
  if (/^[1-9]$/.test(s.key)) {
    if (!s.open) return null;
    const n = Number(s.key);
    const target = digitTarget(s);
    if (target === null) return s.shots > 0 ? { do: 'judge' } : null;
    if (target === 'sign-off') return n <= 2 ? { do: 'signOff', verdict: n === 1 ? 'accept' : 'changes' } : null;
    const options = s.decisions.find((d) => d.id === target)!.options;
    if (n <= options) return { do: 'pick', part: target, option: n - 1 };
    if (n === options + 1) return { do: 'other', part: target };
    return null;
  }
  if (s.open && s.part === 'sign-off' && (k === 'a' || k === 'c')) return { do: 'signOff', verdict: k === 'a' ? 'accept' : 'changes' };
  if (k === 's') return { do: 'sidebar' };
  if (k === 'c') return { do: 'conversation' };
  if (k === 'n' && s.open) return { do: 'note' };
  // ← / → move between requests only when nothing on the page has the focus (#502 design section 5).
  if (s.nothingFocused && s.key === 'ArrowRight') return { do: 'step', dir: 1 };
  if (s.nothingFocused && s.key === 'ArrowLeft') return { do: 'step', dir: -1 };
  return null;
}
