// What the Ledung Helper reads of a project's manager and sessions (#758): their state, why one ended or would not
// start, and Ledung's own status lines about starting and ending. Never conversation text, and never a secret: a line
// is read only when it is one of the lifecycle lines below, and everything read is masked for secrets and cut short.

/**
 * Ledung's own lifecycle lines in a session's chat (its "event" messages) that the Helper may read: starts, start
 * errors, ends, stops, reconnects and account switches. Any other event (a call allowed, a grant, a question) is left
 * out, since it can quote a command or the person's words.
 */
const STATUS_LINES: readonly RegExp[] = [
  /^Could not start: /,
  /^Could not reconnect after Restart Ledung: /,
  /^Session (started|resumed)\.$/,
  /^Ledung restarted; reconnected to the running session\.$/,
  /^Waiting for memory before starting/,
  /^It was waiting for memory to start when Ledung restarted/,
  /^(Claude Code|Codex) exited/,
  /^The session's host stopped unexpectedly/,
  /^Stopped by /,
  /^Ledung could not resume this manager/,
  /^It was running when Ledung stopped/,
  /^Resumed when Ledung started/,
  /^Ledung could not check that Claude Code is signed in/,
  /^Now on (the account "|the computer's own login)/,
  /^Couldn't switch to /,
];

export function isStatusLine(text: unknown): text is string {
  return typeof text === 'string' && STATUS_LINES.some((r) => r.test(text));
}

/** The longest line the Helper reads: a reason, an error, a status line (an exit's stderr tail can run long). */
const MAX_LINE = 400;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A line with what looks like a secret masked, on one line and cut short: a value after a name that says it is a key,
 * token, secret, password or auth, a bearer token, and any long run of letters and digits that isn't a session id. An
 * end reason can carry a program's error output, which Ledung doesn't control.
 */
export function withoutSecrets(text: string): string {
  // The bearer token first: "Authorization: Bearer …" would otherwise mask only the word Bearer.
  const masked = text
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, '$1 •••')
    // The term ends the name or is joined by "_" or "-" (api_key, AUTH_TOKEN, --password), so Authentication, Keychain
    // and Author are words, not names (self-check, finding 2); a quote may close a JSON key before its ":" (finding 1).
    .replace(/(?<![\w-])((?:[\w-]*[_-])?(?:api[_-]?key|key|token|secret|password|passwd|auth)(?:[_-][\w-]*)?)("?\s*[=:]\s*|\s+)("[^"]*"|'[^']*'|(?!•••)\S+)/gi, (all: string, name: string, sep: string) =>
      /\s/.test(sep) && !/[=:]/.test(sep) && !name.startsWith('-') ? all : `${name}${sep}•••`)
    .replace(/[\w+=-]{32,}/g, (run) => (UUID.test(run) || !/\d/.test(run) || !/[a-z]/i.test(run) ? run : '•••'))
    .replace(/\s+/g, ' ')
    .trim();
  return masked.length > MAX_LINE ? `${masked.slice(0, MAX_LINE - 1)}…` : masked;
}

/** A time as the Helper says it: the computer's local date and time, to the minute. */
export function shownTime(at: number): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

export interface StatusSession {
  id: string;
  title: string;
  role: 'manager' | 'session';
  status: string;
  account: string | null;
  endedAt: number | null;
  endReason: string | null;
  /** It ended before Claude Code gave it a conversation, so it can't be resumed: a start of the manager starts afresh. */
  neverGotGoing: boolean;
  /** Its newest lifecycle lines, oldest first; already only status lines. */
  lines: { at: number; text: string }[];
}

export interface ProjectStatus {
  project: string;
  /** The account its manager and sessions run on; null: the computer's own login. */
  account: string | null;
  /** That account's sign-in at the page's last check: out (with how to sign it in), in, or not known. */
  signIn: { state: 'out'; help: string } | { state: 'in' } | { state: 'unknown' } | { state: 'container' };
  /** The manager's own explanation when it ended before it got going (issue #514's words), else null. */
  endedEarly: string | null;
  manager: StatusSession | null;
  sessions: StatusSession[];
}

const accountName = (a: string | null) => (a ? `the account "${a}"` : "the computer's own login");

/** `why`: its end reason is said on a line of its own (a manager that never got going), so not here too. */
function sessionLines(s: StatusSession, why = false): string[] {
  const ended = s.status === 'ended'
    ? `ended${s.endedAt ? ` ${shownTime(s.endedAt)}` : ''}${why ? '' : s.endReason?.trim() ? `: ${withoutSecrets(s.endReason)}` : ', no reason given'}`
    : s.status;
  // A title can be the opening words of its first message, so it is masked as a reason is (code review, finding 1).
  const out = [`"${withoutSecrets(s.title)}" (${s.id}): ${ended}${s.neverGotGoing && s.status === 'ended' ? ' (it never got going, so it cannot be resumed)' : ''}`];
  for (const l of s.lines) out.push(`  ${shownTime(l.at)} ${withoutSecrets(l.text)}`);
  return out;
}

/** project_status' answer: the manager first, with why it isn't running, then its sessions, read only. */
export function projectStatusText(p: ProjectStatus): string {
  const out: string[] = [];
  // Said in every case, so "nothing checked" never reads as signed in (self-check, finding 3).
  const signIn = p.signIn.state === 'out' ? `not signed in at the last check. ${withoutSecrets(p.signIn.help)}`
    : p.signIn.state === 'in' ? 'signed in at the last check'
    : p.signIn.state === 'container' ? "checked in the container when a session starts, which says how to sign in there if it isn't" : 'its sign-in not checked yet';
  // A container project with no account runs on the container's own login, not the computer's (code review, minor 2).
  const name = p.signIn.state === 'container' ? "the container's own login" : accountName(p.account);
  const account = `Account: ${name}, ${signIn.replace(/\.$/, '')}.`;
  if (!p.manager) out.push(`"${p.project}" has no manager yet; start_manager starts one.`);
  else {
    out.push(`Manager ${sessionLines(p.manager, p.manager.status === 'ended' && (!!p.endedEarly || p.manager.neverGotGoing))[0]}`);
    if (p.manager.status === 'ended') {
      out.push(p.endedEarly
        ? `Why: ${withoutSecrets(p.endedEarly)}`
        : p.manager.neverGotGoing
          ? `Why: it ended before it got going${p.manager.endReason?.trim() ? `, with: ${withoutSecrets(p.manager.endReason)}` : ''}. Once that is fixed, start_manager starts a fresh one.`
          : 'It can be started again with start_manager, which resumes it.');
    }
    out.push(...sessionLines(p.manager).slice(1));
  }
  out.push(account);
  if (p.sessions.length) {
    out.push('Its sessions, newest first:');
    // A manager its project no longer uses (a newer one replaced it) is said as such (self-check, finding 4).
    for (const s of p.sessions) out.push(...sessionLines(s).map((l, i) => (i ? `  ${l}` : `- ${s.role === 'manager' ? 'an earlier manager, ' : ''}${l}`)));
  }
  return out.join('\n');
}
