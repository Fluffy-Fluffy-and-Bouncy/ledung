// What a page in the app's windows may use without asking (issue #872 for the linked computers' part). Plain rules with
// no Electron, so the root tests run them.

/**
 * Ledung's own page: notifications (and push, which Electron asks as notifications), writing to the clipboard and full
 * screen, for the video player's button (issue #520; a browser allows that without asking too), the three it uses.
 * Everything else (camera, microphone, screen, location, reading the clipboard …) is refused: Electron would grant it
 * silently where a browser asks the person (code review of PR #366, Minor 2; Electron's checklist, "Handle session
 * permission requests").
 */
const OWN_PAGE = new Set(['notifications', 'clipboard-sanitized-write', 'fullscreen']);
/** A linked computer's page, in its tab's frame: writing to the clipboard, for its Copy buttons, and nothing else. */
const LINKED_PAGE = new Set(['clipboard-sanitized-write']);

/** The origins the rules go by: the attached Ledung's page (null: none), and its linked computers' pages. */
export interface PageOrigins {
  own: string | null;
  linked: readonly string[];
}

/** Whose page an address is: exact origins only; null: neither, so it may use nothing. */
export function pageOwner(url: string | undefined, origins: PageOrigins): 'own' | 'linked' | null {
  let origin: string;
  try {
    origin = new URL(url ?? '').origin;
  } catch {
    return null;
  }
  // A page with no origin of its own (a sandboxed one, data:) reads as the text "null".
  if (origin === 'null') return null;
  if (origin === origins.own) return 'own';
  return origins.linked.includes(origin) ? 'linked' : null;
}

export function mayUse(permission: string, url: string | undefined, origins: PageOrigins): boolean {
  const owner = pageOwner(url, origins);
  if (owner === null) return false;
  return (owner === 'own' ? OWN_PAGE : LINKED_PAGE).has(permission);
}

/** The linked computers' origins as the core sent them: https origins only, whatever else is in the message left out. */
export function linkedOrigins(sent: unknown): string[] {
  if (!Array.isArray(sent)) return [];
  return sent.filter((o): o is string => {
    try {
      return typeof o === 'string' && o.startsWith('https://') && new URL(o).origin === o;
    } catch {
      return false;
    }
  });
}
