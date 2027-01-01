// Ledung's database: one SQLite file in the user data folder.
// Each migration runs once, in order; PRAGMA user_version records how far a database has got.
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { userDataDir } from '../platform/paths.ts';
import { toBlocks } from '../shared/blocks.ts';

// Daily usage totals (migration 38, issue #362): what a call adds to its day's row, and takes away from it.
const DAILY_COLUMNS = ['at', 'account', 'machine', 'model', 'project', 'role', 'trigger', 'input', 'cache_write', 'cache_read', 'output', 'thinking', 'cost', 'subagent'];
const dailyDay = (r: string) => `date(${r}.at / 1000, 'unixepoch', 'localtime')`;
const dailySubagent = (r: string) => `CASE WHEN ${r}.subagent IS NULL THEN 0 ELSE ${r}.input + ${r}.cache_write + ${r}.cache_read + ${r}.output END`;
const dailyKey = (r: string) =>
  `day = ${dailyDay(r)} AND account = ${r}.account AND machine = ${r}.machine AND model = ${r}.model AND project = ${r}.project AND role = ${r}.role AND trigger = ${r}.trigger`;
// With `unpriced` (issue #540) a row also counts its calls without a price; migration 38 keeps the form it had.
const dailyUnpriced = (r: string) => `CASE WHEN ${r}.cost IS NULL THEN 1 ELSE 0 END`;
const dailyAdd = (r: string, unpriced = false) => `
  INSERT INTO usage_daily VALUES (${dailyDay(r)}, ${r}.account, ${r}.machine, ${r}.model, ${r}.project, ${r}.role, ${r}.trigger,
    ${r}.input, ${r}.cache_write, ${r}.cache_read, ${r}.output, COALESCE(${r}.thinking, 0), COALESCE(${r}.cost, 0), 1, ${dailySubagent(r)}${unpriced ? `, ${dailyUnpriced(r)}` : ''})
  ON CONFLICT DO UPDATE SET input = input + excluded.input, cache_write = cache_write + excluded.cache_write,
    cache_read = cache_read + excluded.cache_read, output = output + excluded.output, thinking = thinking + excluded.thinking,
    cost = cost + excluded.cost, calls = calls + 1, subagent_tokens = subagent_tokens + excluded.subagent_tokens${unpriced ? ', unpriced = unpriced + excluded.unpriced' : ''};`;
const dailyTake = (r: string, unpriced = false) => `
  UPDATE usage_daily SET input = input - ${r}.input, cache_write = cache_write - ${r}.cache_write, cache_read = cache_read - ${r}.cache_read,
    output = output - ${r}.output, thinking = thinking - COALESCE(${r}.thinking, 0), cost = cost - COALESCE(${r}.cost, 0), calls = calls - 1,
    subagent_tokens = subagent_tokens - ${dailySubagent(r)}${unpriced ? `, unpriced = unpriced - ${dailyUnpriced(r)}` : ''}
  WHERE ${dailyKey(r)};
  DELETE FROM usage_daily WHERE ${dailyKey(r)} AND calls <= 0;`;

/**
 * Every question stored before #509 rewritten in blocks (Simon, 2026-11-24, Ledung question #2340 "a"): its details only,
 * by toBlocks, so its answer, its text and its option labels stay byte-for-byte as they were, and Ledung's own
 * permission-carrying questions are left as they are. It runs inside the migration's transaction, so a start stopped
 * half-way leaves nothing changed and the next start runs it again. A row whose details can't be read is left alone.
 */
function questionsInBlocks(db: DatabaseSync): void {
  const read = db.prepare('SELECT id, question, options, details, about_request FROM questions WHERE id > ? ORDER BY id LIMIT 500');
  const write = db.prepare('UPDATE questions SET details = ? WHERE id = ?');
  for (let last = 0; ;) {
    const rows = read.all(last) as { id: number; question: string; options: string | null; details: string | null; about_request: string | null }[];
    if (!rows.length) return;
    for (const r of rows) {
      last = Number(r.id);
      let details;
      try {
        details = toBlocks({ question: r.question, options: r.options ? JSON.parse(r.options) : null, details: r.details ? JSON.parse(r.details) : null, aboutRequest: r.about_request });
      } catch {
        continue;
      }
      if (details) write.run(JSON.stringify(details), last);
    }
  }
}

/** A migration: SQL, or a step that needs code (it runs in the same transaction). */
type Migration = string | ((db: DatabaseSync) => void);

const MIGRATIONS: Migration[] = [
  // 1: sessions, messages and permission requests.
  `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    runner TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    claude_session_id TEXT,
    model TEXT,
    claude_version TEXT,
    cwd TEXT,
    created_at INTEGER NOT NULL,
    ended_at INTEGER,
    end_reason TEXT,
    parent_id TEXT REFERENCES sessions(id)
  );
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    data TEXT NOT NULL
  );
  CREATE INDEX messages_by_session ON messages(session_id, id);
  CREATE TABLE permissions (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    at INTEGER NOT NULL,
    tool_name TEXT NOT NULL,
    input TEXT NOT NULL,
    title TEXT,
    reason TEXT,
    status TEXT NOT NULL,
    decided_by TEXT,
    decided_at INTEGER,
    message TEXT
  );
  CREATE INDEX permissions_pending ON permissions(status) WHERE status = 'pending';
  `,
  // 2: each session's permission mode.
  `
  ALTER TABLE sessions ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'default';
  `,
  // 3: session hosts. Each message from Claude Code carries the host's sequence number, and each
  // session the last one stored, so a reconnecting Ledung asks for exactly what it missed. Permission
  // requests keep Claude Code's request id, so one re-sent after a restart is recognised.
  `
  ALTER TABLE messages ADD COLUMN seq INTEGER;
  ALTER TABLE sessions ADD COLUMN host_seq INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE permissions ADD COLUMN request_id TEXT;
  `,
  // 4: questions a session asks with ask_user (step 2). The id is the number shown ("question #12").
  // addressed_to is 'user' or, from step 3, the id of the manager session the question went to.
  `
  CREATE TABLE questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    asked_at INTEGER NOT NULL,
    question TEXT NOT NULL,
    options TEXT,
    addressed_to TEXT NOT NULL,
    status TEXT NOT NULL,
    answer TEXT,
    answered_at INTEGER,
    answered_by TEXT,
    delivered_at INTEGER,
    withdrawn_reason TEXT
  );
  CREATE INDEX questions_by_status ON questions(status, asked_at);
  CREATE INDEX questions_by_session ON questions(session_id, status);
  `,
  // 5: managers (step 3). A session's role; questions a manager asks about a session's question, and
  // answers forwarded from Simon; and the inbox: messages Ledung delivers to a session once it is free
  // (instructions from its manager, updates for a manager, messages between managers).
  `
  ALTER TABLE sessions ADD COLUMN role TEXT NOT NULL DEFAULT 'session';
  ALTER TABLE questions ADD COLUMN about_question INTEGER;
  ALTER TABLE questions ADD COLUMN forwarded_from INTEGER;
  CREATE TABLE inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    created_at INTEGER NOT NULL,
    source TEXT NOT NULL,
    text TEXT NOT NULL,
    delivered_at INTEGER
  );
  CREATE INDEX inbox_waiting ON inbox(session_id) WHERE delivered_at IS NULL;
  `,
  // 6: permissions (step 4). Where a prompt went (the user or a manager), the sensitive rule it
  // matched, its scope, and grants: rules allowed for the rest of a session, and who allowed them.
  `
  ALTER TABLE permissions ADD COLUMN addressed_to TEXT NOT NULL DEFAULT 'user';
  ALTER TABLE permissions ADD COLUMN sensitive TEXT;
  ALTER TABLE permissions ADD COLUMN scope TEXT;
  CREATE TABLE grants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    tool_name TEXT NOT NULL,
    rule_content TEXT,
    granted_by TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX grants_by_session ON grants(session_id);
  `,
  // 7: usage (step 5). One record per model call; every change of the plan's usage limits; where each
  // session stands (branch, context); and small facts Ledung keeps about itself (meta).
  `
  CREATE TABLE usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    message_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    model TEXT NOT NULL,
    input INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    cache_read INTEGER NOT NULL,
    output INTEGER NOT NULL,
    thinking INTEGER,
    cost REAL,
    project TEXT NOT NULL,
    role TEXT NOT NULL,
    team TEXT,
    subagent TEXT,
    branch TEXT,
    trigger TEXT NOT NULL,
    machine TEXT NOT NULL,
    UNIQUE (session_id, message_id)
  );
  CREATE INDEX usage_by_time ON usage(at);
  CREATE INDEX usage_by_session ON usage(session_id, at);
  CREATE TABLE limits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    utilization REAL,
    resets_at INTEGER,
    data TEXT NOT NULL
  );
  CREATE INDEX limits_by_kind ON limits(kind, at);
  ALTER TABLE sessions ADD COLUMN branch TEXT;
  ALTER TABLE sessions ADD COLUMN context_tokens INTEGER;
  ALTER TABLE sessions ADD COLUMN context_window INTEGER;
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  // 8: each session's pull request, as last read with the GitHub CLI (step 5c).
  `
  ALTER TABLE sessions ADD COLUMN pr TEXT;
  `,
  // 9: machine resources (step 6): priority, pause and the line for a free place; what each turn used.
  `
  ALTER TABLE sessions ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal';
  ALTER TABLE sessions ADD COLUMN priority_note TEXT;
  ALTER TABLE sessions ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN queued_at INTEGER;
  ALTER TABLE sessions ADD COLUMN held TEXT;
  CREATE TABLE turn_resources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    project TEXT NOT NULL,
    role TEXT NOT NULL,
    model TEXT,
    trigger TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    cpu_seconds REAL NOT NULL,
    peak_cores REAL NOT NULL,
    peak_mem INTEGER NOT NULL,
    samples INTEGER NOT NULL,
    commands TEXT NOT NULL
  );
  CREATE INDEX turn_resources_by_session ON turn_resources(session_id, started_at);
  CREATE INDEX turn_resources_by_project ON turn_resources(project, started_at);
  `,
  // 10: projects in the database, each with its one manager (projects and accounts, P1).
  `
  CREATE TABLE projects (
    name TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    manager_id TEXT,
    created_at INTEGER NOT NULL,
    removed_at INTEGER
  );
  `,
  // 11: Claude accounts (projects and accounts, P3); usage, limits and sessions note their account.
  `
  CREATE TABLE accounts (
    name TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    config_dir TEXT,
    email TEXT,
    organization TEXT,
    plan TEXT,
    seen_at INTEGER,
    created_at INTEGER NOT NULL
  );
  ALTER TABLE usage ADD COLUMN account TEXT NOT NULL DEFAULT 'default';
  ALTER TABLE limits ADD COLUMN account TEXT NOT NULL DEFAULT 'default';
  ALTER TABLE sessions ADD COLUMN account TEXT;
  `,
  // Model per session: the model a manager asked for in start_session, kept for resume.
  `
  ALTER TABLE sessions ADD COLUMN requested_model TEXT;
  `,
  // 13: idle stop: what the last turn's Stop hook said about background work and scheduled wake-ups.
  `
  ALTER TABLE sessions ADD COLUMN idle_facts TEXT;
  `,
  // 14: archived sessions leave the sidebar; nothing about them is deleted.
  `
  ALTER TABLE sessions ADD COLUMN archived_at INTEGER;
  `,
  // 15: clear_session's countdown, which can be cancelled, and the last clear (for the change of watch).
  `
  ALTER TABLE sessions ADD COLUMN clear_due INTEGER;
  ALTER TABLE sessions ADD COLUMN cleared_at INTEGER;
  `,
  // 16: the session profile it started with (#20), kept for resume; null: full, as before profiles.
  `
  ALTER TABLE sessions ADD COLUMN profile TEXT;
  `,
  // 17: a compact under way (docs/steps/clear-and-compact.md), kept so a restart mid-compact loses
  // nothing; and what a usage record is, so a compaction is not mistaken for a model call of a turn.
  `
  ALTER TABLE sessions ADD COLUMN compacting TEXT;
  ALTER TABLE usage ADD COLUMN kind TEXT NOT NULL DEFAULT 'call';
  `,
  // 18: away mode's decisions on managers' sensitive calls, for the morning report (issue #35).
  `
  CREATE TABLE away_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    command TEXT NOT NULL,
    pr INTEGER,
    repo TEXT,
    floors TEXT NOT NULL,
    allowed INTEGER NOT NULL,
    reason TEXT NOT NULL
  );
  CREATE INDEX away_log_session ON away_log (session_id, at);
  `,
  // 19: a manager's question about one of its sessions' permission requests (issue #51); the user's
  // answer to it decides that request.
  `
  ALTER TABLE questions ADD COLUMN about_request TEXT;
  `,
  // 20: a question's structured fields (issue #59), as JSON: one column, so later fields need no migration.
  `
  ALTER TABLE questions ADD COLUMN details TEXT;
  `,
  // 21: screenshots attached to a question (issue #60), as JSON; judged in the screenshot view.
  `
  ALTER TABLE questions ADD COLUMN shots TEXT;
  `,
  // 22: a project's name colours (issue #83), as JSON; kept apart from its settings so saving those
  // never clears them. Null: no colours.
  `
  ALTER TABLE projects ADD COLUMN colours TEXT;
  `,
  // 23: the message board between managers (docs/steps/message-board.md). Threads and every post seen
  // or sent (history survives a clear; an ignored sender's post keeps only its id, for de-duplication);
  // which project got which post and how (wake, quiet, channel); each project's board setting; logins the
  // user allowed posting to (the first post asks, decision 6); posts waiting for that answer.
  `
  CREATE TABLE board_threads (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    participants TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE board_posts (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    author TEXT NOT NULL,
    via_ledung INTEGER NOT NULL,
    from_project TEXT,
    recipients TEXT NOT NULL,
    text TEXT NOT NULL,
    at INTEGER NOT NULL,
    received_at INTEGER NOT NULL,
    direction TEXT NOT NULL,
    status TEXT NOT NULL
  );
  CREATE INDEX board_posts_thread ON board_posts(thread_id, at);
  CREATE INDEX board_posts_sent ON board_posts(direction, from_project, received_at);
  CREATE TABLE board_deliveries (
    post_id TEXT NOT NULL,
    project TEXT NOT NULL,
    kind TEXT NOT NULL,
    at INTEGER NOT NULL,
    read_at INTEGER,
    PRIMARY KEY (post_id, project)
  );
  CREATE INDEX board_deliveries_project ON board_deliveries(project, kind, at);
  CREATE TABLE board_projects (
    name TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL,
    channels TEXT NOT NULL
  );
  CREATE TABLE board_contacts (
    login TEXT PRIMARY KEY,
    approved_at INTEGER NOT NULL,
    question_id INTEGER
  );
  CREATE TABLE board_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project TEXT NOT NULL,
    manager_id TEXT NOT NULL,
    thread_id TEXT,
    title TEXT,
    recipients TEXT NOT NULL,
    text TEXT NOT NULL,
    question_id INTEGER,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,
  // 24: the order projects and sessions were dragged into in the sidebar (issue #88). Null: never
  // dragged, so the order from before (projects as added; sessions new first, ended last).
  `
  ALTER TABLE projects ADD COLUMN position INTEGER;
  ALTER TABLE sessions ADD COLUMN position INTEGER;
  `,
  // 25: the folder a manager started a session in (start_session's cwd, decision of 2026-10-14), kept
  // for resume: Claude Code keeps its transcripts by working folder. Null: the project folder.
  `
  ALTER TABLE sessions ADD COLUMN work_dir TEXT;
  `,
  // 26: the board per project (docs/steps/message-board.md, "Per project"): each project names its board
  // repo and its own allowlist; threads, posts, deliveries and held posts belong to a repo (thread 6 of two
  // repos are two threads), and each repo has its front desk and cursor. Rows from before get board '' and
  // are given the old config block's repo at start (BoardStore.adoptLegacy), which SQL can't know.
  `
  ALTER TABLE board_projects ADD COLUMN repo TEXT;
  ALTER TABLE board_projects ADD COLUMN allow TEXT;
  CREATE TABLE board_boards (
    repo TEXT PRIMARY KEY,
    front_desk TEXT,
    cursor TEXT
  );
  CREATE TABLE board_threads_new (
    board TEXT NOT NULL,
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    participants TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (board, id)
  );
  INSERT INTO board_threads_new SELECT '', id, title, participants, created_at, updated_at FROM board_threads;
  DROP TABLE board_threads;
  ALTER TABLE board_threads_new RENAME TO board_threads;
  CREATE TABLE board_posts_new (
    board TEXT NOT NULL,
    id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    author TEXT NOT NULL,
    via_ledung INTEGER NOT NULL,
    from_project TEXT,
    recipients TEXT NOT NULL,
    text TEXT NOT NULL,
    at INTEGER NOT NULL,
    received_at INTEGER NOT NULL,
    direction TEXT NOT NULL,
    status TEXT NOT NULL,
    PRIMARY KEY (board, id)
  );
  INSERT INTO board_posts_new SELECT '', id, thread_id, author, via_ledung, from_project, recipients, text, at, received_at, direction, status FROM board_posts;
  DROP TABLE board_posts;
  ALTER TABLE board_posts_new RENAME TO board_posts;
  CREATE INDEX board_posts_thread ON board_posts(board, thread_id, at);
  CREATE INDEX board_posts_sent ON board_posts(direction, from_project, received_at);
  CREATE TABLE board_deliveries_new (
    board TEXT NOT NULL,
    post_id TEXT NOT NULL,
    project TEXT NOT NULL,
    kind TEXT NOT NULL,
    at INTEGER NOT NULL,
    read_at INTEGER,
    PRIMARY KEY (board, post_id, project)
  );
  INSERT INTO board_deliveries_new SELECT '', post_id, project, kind, at, read_at FROM board_deliveries;
  DROP TABLE board_deliveries;
  ALTER TABLE board_deliveries_new RENAME TO board_deliveries;
  CREATE INDEX board_deliveries_project ON board_deliveries(project, kind, at);
  ALTER TABLE board_outbox ADD COLUMN board TEXT NOT NULL DEFAULT '';
  `,
  // 27: board attachments (evidence files of a post): where each is in the board repo, its hash, where it
  // is in this Ledung's board cache, why it could not be fetched, and when it was pruned. A held post keeps
  // the files its manager named, read again when it is sent.
  `
  CREATE TABLE IF NOT EXISTS board_attachments (
    board TEXT NOT NULL,
    post_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    repo_path TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha TEXT NOT NULL,
    direction TEXT NOT NULL,
    cache_file TEXT,
    error TEXT,
    at INTEGER NOT NULL,
    pruned_at INTEGER,
    PRIMARY KEY (board, post_id, repo_path)
  );
  CREATE INDEX IF NOT EXISTS board_attachments_thread ON board_attachments(board, thread_id);
  ALTER TABLE board_outbox ADD COLUMN attachments TEXT;
  `,
  // 28: paired devices (issue #160, docs/steps/relay.md steps 4 and 5): the only way in through the public
  // name. The device cookie is kept as its SHA-256 only, so a copy of the database signs no one in. A device
  // has at most one passkey (credential id, COSE public key, signature counter), registered once after pairing.
  `
  CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    cookie_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    revoked_at INTEGER,
    credential_id TEXT UNIQUE,
    public_key BLOB,
    counter INTEGER NOT NULL DEFAULT 0,
    passkey_at INTEGER
  );
  `,
  // 29: push notifications to paired phones (issue #246, docs/steps/push.md): at most one subscription per device,
  // the push service's endpoint and the browser's two keys. Deleted when the device is revoked or switches it off.
  `
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    device_id TEXT PRIMARY KEY REFERENCES devices(id),
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,
  // The user's word for a manager's Settings action (issue #263): whether an answer was given on this computer
  // (not through the public name), and which word already allowed which action, so each allows it once.
  `
  ALTER TABLE questions ADD COLUMN answered_here INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE IF NOT EXISTS words_used (
    session_id TEXT NOT NULL,
    word TEXT NOT NULL,
    action TEXT NOT NULL,
    used_at INTEGER NOT NULL,
    PRIMARY KEY (session_id, word, action)
  );
  `,
  // 31: since when a session has had its status (issue #265), so list_sessions can say "running for 23 min".
  // Null for rows from before: no duration is shown for them until their status next changes.
  `
  ALTER TABLE sessions ADD COLUMN status_since INTEGER;
  `,
  // 32: two kinds of device (issue #241; docs/steps/manager-link.md "Two kinds of device", Martin's decision 6 and
  // question 5 on #245): 'phone' as before, or 'computer', chosen when the pairing code is made on this computer and
  // never changed. A computer stays logged on (logged_on_at) until log out, revoke or 14 days unused; its cookie is
  // renewed daily (cookie_at), and the one it replaced works a minute more, after which a use of it revokes the device.
  // partitioned: paired inside a frame on another computer's page, so a renewed cookie is set the same way.
  `
  ALTER TABLE devices ADD COLUMN kind TEXT NOT NULL DEFAULT 'phone';
  ALTER TABLE devices ADD COLUMN partitioned INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE devices ADD COLUMN logged_on_at INTEGER;
  ALTER TABLE devices ADD COLUMN cookie_at INTEGER;
  ALTER TABLE devices ADD COLUMN old_cookie_hash TEXT;
  ALTER TABLE devices ADD COLUMN old_cookie_until INTEGER;
  `,
  // 33: a device paired through the hivemind link (issue #273, docs/steps/computer-tabs-link.md part 2): the linked
  // computer that asked for its pairing code, shown on its row so such a pairing is visible here. Null: paired here.
  `
  ALTER TABLE devices ADD COLUMN paired_via TEXT;
  `,
  // 34: the Claude Code program a session's process was started with (issue #341), as JSON {kind, path}: the user's
  // installed one or the SDK's copy. Null for rows from before and for container sessions.
  `
  ALTER TABLE sessions ADD COLUMN claude_program TEXT;
  `,
  // 35: login-folder accounts only (issue #342): the account's login folder inside containers, null for the
  // default (~/.ledung-accounts/<name> in the container user's home), and the containers its sessions have run
  // in (JSON [{container, user}]), so removing it signs out there too. Token accounts become folder accounts in
  // code (src/accounts/token-move.ts), since their folder on this computer is a path only the code knows.
  `
  ALTER TABLE accounts ADD COLUMN container_dir TEXT;
  ALTER TABLE accounts ADD COLUMN containers TEXT;
  `,
  // 36: when a session's stored tool results were last shrunk (issue #349, src/store/trim.ts); a session that ends
  // again after that is shrunk again. Null: never.
  `
  ALTER TABLE sessions ADD COLUMN trimmed_at INTEGER;
  `,
  // 37: when Claude Code last reported a limit's figures unchanged (issue #360). A reading is stored only when its
  // figures change, so its own time says when they first appeared; the page shows the reading's age from this one.
  // Null: never confirmed since it was stored.
  `
  ALTER TABLE limits ADD COLUMN seen_at INTEGER;
  `,
  // 38: daily usage totals (issue #362): what the usage page reads instead of every model call, and what shared
  // usage publishes (#363). One row per local day, account, computer, model, project, role and trigger; filled here
  // from the calls so far, then kept up by triggers on every insert, update (a call recorded again with larger
  // figures, a project renamed) and delete of a call, so no writer of the calls can forget it. The day is the
  // computer's local date, as the page's daily chart has always used.
  `
  CREATE TABLE usage_daily (
    day TEXT NOT NULL,
    account TEXT NOT NULL,
    machine TEXT NOT NULL,
    model TEXT NOT NULL,
    project TEXT NOT NULL,
    role TEXT NOT NULL,
    trigger TEXT NOT NULL,
    input INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    cache_read INTEGER NOT NULL,
    output INTEGER NOT NULL,
    thinking INTEGER NOT NULL,
    cost REAL NOT NULL,
    calls INTEGER NOT NULL,
    subagent_tokens INTEGER NOT NULL,
    PRIMARY KEY (day, account, machine, model, project, role, trigger)
  );
  INSERT INTO usage_daily
    SELECT date(at / 1000, 'unixepoch', 'localtime'), account, machine, model, project, role, trigger,
      SUM(input), SUM(cache_write), SUM(cache_read), SUM(output), SUM(COALESCE(thinking, 0)), SUM(COALESCE(cost, 0)), COUNT(*),
      SUM(CASE WHEN subagent IS NULL THEN 0 ELSE input + cache_write + cache_read + output END)
    FROM usage GROUP BY 1, 2, 3, 4, 5, 6, 7;
  -- What the daily totals don't hold, without reading every call: the branch filter's choices and that branch's calls,
  -- and which sessions have a call that passes the filters (measured at 149k calls: 130 ms each without these).
  CREATE INDEX usage_by_branch ON usage(branch, at);
  DROP INDEX usage_by_session;
  CREATE INDEX usage_by_session ON usage(session_id, at, project, role, trigger, account, model, branch);
  CREATE TRIGGER usage_daily_insert AFTER INSERT ON usage BEGIN ${dailyAdd('new')} END;
  CREATE TRIGGER usage_daily_delete AFTER DELETE ON usage BEGIN ${dailyTake('old')} END;
  -- Only when a figure or a key changed: a streamed reply is recorded again many times with the same figures.
  CREATE TRIGGER usage_daily_update AFTER UPDATE ON usage
    WHEN ${DAILY_COLUMNS.map((c) => `old.${c} IS NOT new.${c}`).join(' OR ')}
    BEGIN ${dailyTake('old')} ${dailyAdd('new')} END;
  `,
  // 39: the asker's conversation just before a question, as JSON ConversationLine[] (issue #368): taken when it is
  // asked, so it stays as it was whatever the conversation does later (a clear, a trim). Null: from before.
  `
  ALTER TABLE questions ADD COLUMN earlier TEXT;
  `,
  // 40: the sources a question attached, as JSON AttachedSource[] (issue #369): fetched when it is asked and kept, so a
  // pruned conversation or an edited comment doesn't change what the question pointed at. Null: none.
  `
  ALTER TABLE questions ADD COLUMN sources TEXT;
  `,
  // 41: orders on record (issue #105): the person's own words, checked by Ledung, allowing one command in a manager and
  // the session it sent the order to. The statuses are the process's GOAL.md ones. No foreign keys: an order outlives
  // a trimmed session as the record of what was allowed. Its project is its manager's, read with it, so a rename moves it. IF NOT EXISTS: a test winds a database back to 37 and starts it again.
  `
  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    manager_id TEXT NOT NULL,
    session_id TEXT,
    command TEXT NOT NULL,
    match TEXT NOT NULL,
    until TEXT NOT NULL,
    source_kind TEXT NOT NULL,
    source_ref INTEGER NOT NULL,
    words TEXT NOT NULL,
    words_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    away_since INTEGER,
    status TEXT NOT NULL,
    status_at INTEGER NOT NULL,
    note TEXT,
    runs INTEGER NOT NULL DEFAULT 0,
    taken INTEGER NOT NULL DEFAULT 0,
    last_run_at INTEGER,
    keep_question INTEGER
  );
  CREATE INDEX IF NOT EXISTS orders_by_status ON orders (status, status_at);
  `,
  // 42: runs, pieces of work going through a project's flow (workflow part 3, docs/steps/workflow-follow.md): where
  // each is (at, since when), the count of each outcome's word per block, the session that ran each block, the run and
  // block a child run's ending goes to, the history of its steps, its state and how it ended, who coordinates it, and
  // the person block's open question. Counts, sessions and history are JSON (src/shared/flow-run.ts). And on a session,
  // the run and block it was started or continued for, as JSON { run, block }, for its header; null: none.
  `
  CREATE TABLE flow_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project TEXT NOT NULL,
    title TEXT NOT NULL,
    ref TEXT,
    flow TEXT NOT NULL,
    at TEXT,
    at_since INTEGER NOT NULL,
    counts TEXT NOT NULL,
    sessions TEXT NOT NULL,
    parent_run INTEGER,
    parent_block TEXT,
    history TEXT NOT NULL,
    state TEXT NOT NULL,
    ending TEXT,
    coordinator TEXT NOT NULL,
    question INTEGER,
    started_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX flow_runs_by_project ON flow_runs(project, updated_at);
  ALTER TABLE sessions ADD COLUMN run_block TEXT;
  `,
  // 43: a manager's proposed workflow changes (workflow part 3e): the files it would write with the versions they replace,
  // the flows before and after and the checks' problems, as JSON (src/sessions/flow-propose.ts); its review question,
  // and whether it is open, saved, declined or failed. Kept apart from the question so the page's question list stays small.
  `
  CREATE TABLE flow_proposals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project TEXT NOT NULL,
    manager TEXT NOT NULL,
    question INTEGER,
    data TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,
  // 44: a run's worktree (workflow part 3f, approved by Simon 2026-11-03, question #1593), as JSON RunWorktree, and what
  // a queued run is in line for: its flow's limit or its block's. Null: none.
  `
  ALTER TABLE flow_runs ADD COLUMN worktree TEXT;
  ALTER TABLE flow_runs ADD COLUMN queue TEXT;
  `,
  // 45: files a manager on a linked computer sent with a message (issue #158), kept in the data folder: which link sent
  // it, the manager it went to, its name as shown, kind, size and SHA-256, whether the message naming it arrived
  // (pending, delivered), when it came and when its copy was pruned. And the bytes of files sent and received per link
  // and day (local YYYY-MM-DD), counted only (Martin, question #609: "Track only").
  `
  CREATE TABLE linked_files (
    id TEXT PRIMARY KEY,
    link_id TEXT NOT NULL,
    to_session TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha TEXT NOT NULL,
    state TEXT NOT NULL,
    received_at INTEGER NOT NULL,
    pruned_at INTEGER
  );
  CREATE INDEX linked_files_by_time ON linked_files(state, received_at);
  CREATE TABLE link_bytes (
    link_id TEXT NOT NULL,
    day TEXT NOT NULL,
    sent INTEGER NOT NULL DEFAULT 0,
    received INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (link_id, day)
  );
  `,
  // 46: files streamed between linked computers (issue #159). On the receiver, a file the message only names is a
  // linked_files row in state remote (then delivered, or failed with its problem), with the sender's outbox id. On the
  // sender, the snapshot kept in its outbox for the other computer to fetch: the link and the manager it is for, the
  // manager that sent it, what it is, held until its message arrived, then offered; when it was first read to its end,
  // and when it was pruned.
  `
  ALTER TABLE linked_files ADD COLUMN remote_id TEXT;
  ALTER TABLE linked_files ADD COLUMN problem TEXT;
  CREATE TABLE linked_outbox (
    id TEXT PRIMARY KEY,
    link_id TEXT NOT NULL,
    from_session TEXT NOT NULL,
    to_session TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    fetched_at INTEGER,
    pruned_at INTEGER
  );
  CREATE INDEX linked_outbox_by_time ON linked_outbox(pruned_at, created_at);
  `,
  // The fingerprint of the Ledung tool list each session's Claude Code was given (issue #164); null: not known,
  // a session started before this release.
  `ALTER TABLE sessions ADD COLUMN tools_schema TEXT;`,
  // Effort per session (issue #202): the level it was started with or set to, kept for resume as requested_model
  // is, and the level Claude Code says it runs with; null: none asked for, not known.
  `
  ALTER TABLE sessions ADD COLUMN requested_effort TEXT;
  ALTER TABLE sessions ADD COLUMN effort TEXT;
  `,
  // Work time for work_history (issue #254, review of PR #260): the spans inside a turn a tool call waited on a pause or
  // a usage stop, as JSON [[start, end], ...] (null: none, or a turn recorded before this); and when the turn now under
  // way began, so a turn that runs across Restart Ledung is measured whole (null: none under way).
  `
  ALTER TABLE turn_resources ADD COLUMN waits TEXT;
  ALTER TABLE sessions ADD COLUMN turn_started_at INTEGER;
  `,
  // The person's typed words in one session since a time, read on every manager tool call by the hooks that look
  // for their word (issue #232): only user messages, so the read never walks the session's replies.
  `CREATE INDEX messages_user_by_session ON messages(session_id, at) WHERE kind = 'user';`,
  // Resource limits' learning (docs/steps/resource-limits.md, "Learning"): one row per finished reserved job, per
  // stretch of unreserved heavy work, and per new session's first minutes (kind "session:<role>"); amounts are JSON
  // by resource ("cpu", "ram", "gpu", "vram"; the GPU's id left out, so a figure outlives a reboot). And the command
  // kinds the person said never need a reservation.
  `
  CREATE TABLE job_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project TEXT NOT NULL,
    kind TEXT NOT NULL,
    commands TEXT NOT NULL,
    asked TEXT NOT NULL,
    peak TEXT NOT NULL,
    mean TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    over INTEGER NOT NULL,
    undeclared INTEGER NOT NULL,
    ended_at INTEGER NOT NULL
  );
  CREATE INDEX job_runs_by_kind ON job_runs(project, kind, ended_at);
  CREATE TABLE command_marks (
    project TEXT NOT NULL,
    command TEXT NOT NULL,
    never INTEGER NOT NULL,
    PRIMARY KEY (project, command)
  );
  `,
  // Browsers become devices (Project-Ledung#482, step 1 of #477): a browser's sign-in is a devices row of kind
  // 'browser' (kind is free text, so no column changes). Each of #476's sign-ins, the meta entry 'sign-ins' holding
  // {cookie hash: last use in ms}, becomes such a row with the same hash, so the same cookie keeps signing in and nobody
  // is signed out; its last use stands in for when it was made and when its cookie was set, so its first use renews it.
  // The entry is then removed, so no sign-in hash stays outside the devices table. json_each only ever sees that entry
  // (the CASE), and a key that is not a hash, or a use that is not a number, is dropped.
  `
  INSERT INTO devices (id, name, cookie_hash, created_at, last_used_at, kind, cookie_at)
    SELECT lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-' || hex(randomblob(2)) || '-' || hex(randomblob(2)) || '-' || hex(randomblob(6))),
      'Browser signed in before the update', s.key, CAST(s.value AS INTEGER), CAST(s.value AS INTEGER), 'browser', CAST(s.value AS INTEGER)
    FROM meta, json_each(CASE WHEN meta.key = 'sign-ins' AND json_valid(meta.value) AND json_type(meta.value) = 'object' THEN meta.value ELSE '{}' END) AS s
    WHERE meta.key = 'sign-ins' AND length(s.key) = 64 AND s.key NOT GLOB '*[^0-9a-f]*' AND s.type IN ('integer', 'real')
      AND s.key NOT IN (SELECT cookie_hash FROM devices);
  DELETE FROM meta WHERE key = 'sign-ins';
  `,
  // Allow always (issue #225): a refused call the person allowed for good, per project, as the exact command; who
  // allowed it, when and on which question, and whether they also let it past the project's sensitive list. Removed
  // from the project's settings by deleting the row. One rule per project, tool and command.
  `
  CREATE TABLE allowed_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    command TEXT NOT NULL,
    sensitive INTEGER NOT NULL DEFAULT 0,
    allowed_by TEXT NOT NULL,
    question_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (project, tool_name, command)
  );
  `,
  // The link a device paired through the link came by (issue #313): its id in this computer's links, so a computer
  // that trusts that link's own screen knows the device is its frame. Null: paired here, or before this column.
  `
  ALTER TABLE devices ADD COLUMN paired_via_link TEXT;
  `,
  // The fork a run is in (issue #193), as JSON RunFork (src/shared/flow-run.ts): a position per branch, each moving on
  // its own until the join. Null: the run holds one position, at.
  `
  ALTER TABLE flow_runs ADD COLUMN fork TEXT;
  `,
  // A "Waiting for you" line in a manager's chat (issue #350): the one message per question or permission request, so
  // a line is never added twice (Done looks like 8) and is found to update in place when it is decided.
  `
  CREATE TABLE waiting_lines (
    item TEXT NOT NULL,
    ref TEXT NOT NULL,
    message_id INTEGER NOT NULL REFERENCES messages(id),
    PRIMARY KEY (item, ref)
  );
  `,
  // Accounts show no email or organisation any more (issue #378): Claude Code reported the computer's own login's for
  // every account. Who sessions found themselves logged in as is forgotten, the default login's too; the columns stay.
  `
  UPDATE accounts SET email = NULL, organization = NULL, plan = NULL, seen_at = NULL;
  DELETE FROM meta WHERE key = 'default-account-identity';
  `,
  // An account switch waiting for a quiet moment, or one that failed (issue #395): JSON { to, failed? }; null: none.
  // On the session, so a pending switch outlives Restart Ledung and the page gets it with the session. account_chosen:
  // a chat whose account was picked in New chat, which keeps it when Settings' account for chats changes.
  `
  ALTER TABLE sessions ADD COLUMN account_switch TEXT;
  ALTER TABLE sessions ADD COLUMN account_chosen INTEGER NOT NULL DEFAULT 0;
  `,
  // A run's sessions archived when a new session took their block (issue #402), as a JSON array of ids: the run's end
  // leaves them as they are, so one the coordinator has resumed since is not archived again. Null: none.
  `
  ALTER TABLE flow_runs ADD COLUMN retired TEXT;
  `,
  // A renewed device cookie whose answer may have been lost (issue #468): the new value, sealed with the cookie it
  // replaced, until the new one is first used. Till then the old one still works and gets the same new value again,
  // so a lost answer costs no pairing and a copy of the old one can't push the new one out. Null: none waiting.
  `
  ALTER TABLE devices ADD COLUMN new_cookie_sealed TEXT;
  `,
  // How long shell calls take, per project and command kind (resource limits round 2, R4): a kind whose calls usually
  // finish within 10 s is never refused. Only the latest few per kind are kept (JobStore.addCall).
  `
  CREATE TABLE command_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project TEXT NOT NULL,
    kind TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE INDEX command_calls_by_kind ON command_calls(project, kind, at);
  `,
  // Which job records learned their commands from the calls whose own processes were busy (R4; acceptance test round
  // 1). Older records took every call made during the job, so `git status` or a 3-second script got a build's peak:
  // those count only for a kind Ledung has since seen take longer than 10 s (JobStore.heavyCommands).
  `
  ALTER TABLE job_runs ADD COLUMN by_call INTEGER NOT NULL DEFAULT 0;
  `,
  // A request's answer as data (issue #502), beside the text the asker reads: what a run reads to move, part by part.
  // And the person's draft of an open request (D4: kept in Ledung, so it follows them from the PC to the phone).
  `
  ALTER TABLE questions ADD COLUMN answer_parts TEXT;
  CREATE TABLE request_drafts (
    question_id INTEGER PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
    data TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  `,
  // Every stored question in one shape, its blocks (issue #509): see questionsInBlocks above.
  questionsInBlocks,
  // Other trackers (issue #513 part 3): each project's write tools of other MCP servers with the field the person chose
  // for the signature (answered 0: still to be asked; field NULL when answered: None, never signed), and every write
  // that went out, with no body (a hash for the repeat check). `listed` 0: the project doesn't record, and the row is
  // only there for the repeat check of a signed call.
  `
  CREATE TABLE tracker_tools (
    project TEXT NOT NULL,
    tool TEXT NOT NULL,
    label TEXT NOT NULL,
    fields TEXT NOT NULL,
    field TEXT,
    answered INTEGER NOT NULL DEFAULT 0,
    at INTEGER NOT NULL,
    PRIMARY KEY (project, tool)
  );
  CREATE TABLE tracker_posts (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    project TEXT NOT NULL,
    session_id TEXT NOT NULL,
    run TEXT,
    server TEXT NOT NULL,
    tool TEXT NOT NULL,
    target TEXT NOT NULL,
    url TEXT,
    signed INTEGER NOT NULL,
    body_hash TEXT,
    ok INTEGER NOT NULL,
    listed INTEGER NOT NULL
  );
  CREATE INDEX tracker_posts_by_project ON tracker_posts(project, at);
  CREATE INDEX tracker_posts_by_at ON tracker_posts(at);
  `,
  // The Outbox (issue #513 part 4): what the stand-in gh's journals recorded and the board posts that went out, with no
  // body; tracker writes stay in tracker_posts. Kept 30 days. `kind` 'passed' is a gh call the stand-in handed on
  // unrecorded (counted, not listed). outbox_journals: how far each session's journal has been read, and `head`, a hash
  // of the read part's start (at most 4 KB), so that a different file under the same name is read from its start.
  `
  CREATE TABLE outbox_posts (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    project TEXT NOT NULL,
    session_id TEXT,
    run TEXT,
    source TEXT NOT NULL,
    kind TEXT NOT NULL,
    repo TEXT,
    url TEXT,
    label TEXT,
    signed INTEGER NOT NULL
  );
  CREATE INDEX outbox_posts_by_at ON outbox_posts(at);
  CREATE TABLE outbox_journals (
    session_id TEXT PRIMARY KEY,
    offset INTEGER NOT NULL,
    head TEXT
  );
  `,
  // The calls without a price in each day's totals (issue #540): a total that leaves such calls out says so, rather
  // than showing $0 or a sum that looks complete. Counted from the calls so far, then kept up by the triggers, made
  // again with the count. The column only when missing, the triggers IF EXISTS: tests wind a database back and start it
  // again, and the count is made afresh from the calls either way.
  (db) => {
    const columns = db.prepare('PRAGMA table_info(usage_daily)').all() as { name: string }[];
    if (!columns.some((c) => c.name === 'unpriced')) db.exec('ALTER TABLE usage_daily ADD COLUMN unpriced INTEGER NOT NULL DEFAULT 0');
    db.exec(UNPRICED_DAILY);
  },
  // Calls the auto mode classifier refused (issue #548): recorded on the session rather than asked of the person at
  // once. `refusal` is the call as a question would carry it (RefusalDetails); state pending, passed, ran or asked.
  // The session's count is kept on the session, so the page gets it with the session. Only what is missing: tests wind
  // a database back and start it again, as for #540 above.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS refused_calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES sessions(id),
        tool_use_id TEXT NOT NULL,
        at INTEGER NOT NULL,
        refusal TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending',
        question_id INTEGER
      );
      CREATE INDEX IF NOT EXISTS refused_calls_session ON refused_calls(session_id, at);
    `);
    const columns = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
    if (!columns.some((c) => c.name === 'refused_calls')) db.exec('ALTER TABLE sessions ADD COLUMN refused_calls INTEGER NOT NULL DEFAULT 0');
  },
  // A run's latest step an outcome check refused (issue #497), as JSON (RunRefusal): kept apart from its history,
  // which code reads as the steps taken. Null: none. Only when missing, as the entry above.
  (db) => {
    const columns = db.prepare('PRAGMA table_info(flow_runs)').all() as { name: string }[];
    if (!columns.some((c) => c.name === 'refused')) db.exec('ALTER TABLE flow_runs ADD COLUMN refused TEXT');
  },
  // Codex sessions (issue #579, card 2 of #56): which agent runs a session, `claude` for every session before, and the
  // Codex thread it resumes (Claude Code's own id stays in claude_session_id). A permission request's own choices when
  // the agent offers less than Allow once, Allow for this session and Deny (spike change 4), as JSON
  // (PermissionChoices); null: those three. Only what is missing, as the entries above.
  (db) => {
    const sessions = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
    if (!sessions.some((c) => c.name === 'provider')) db.exec("ALTER TABLE sessions ADD COLUMN provider TEXT NOT NULL DEFAULT 'claude'");
    if (!sessions.some((c) => c.name === 'thread_id')) db.exec('ALTER TABLE sessions ADD COLUMN thread_id TEXT');
    const permissions = db.prepare('PRAGMA table_info(permissions)').all() as { name: string }[];
    if (!permissions.some((c) => c.name === 'choices')) db.exec('ALTER TABLE permissions ADD COLUMN choices TEXT');
  },
  // What a countdown in clear_due ends in (issue #597): 'restart' for restart_self; null, as every one before, a clear.
  (db) => {
    const sessions = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
    if (!sessions.some((c) => c.name === 'clear_kind')) db.exec('ALTER TABLE sessions ADD COLUMN clear_kind TEXT');
  },
  // The key of the window a computer device's frame is in on the linked computer that paired it (issue #663), as a
  // hash: pairing that window again removes its earlier device, so Settings lists one row per window. Null: unknown.
  // Checked first, as the entry before it: tests that wind user_version back run it again on a database that has it.
  (db) => {
    const devices = db.prepare('PRAGMA table_info(devices)').all() as { name: string }[];
    if (!devices.some((c) => c.name === 'window_hash')) db.exec('ALTER TABLE devices ADD COLUMN window_hash TEXT');
  },
  // Ask about this (issue #575, docs/steps/side-chat.md): one side chat per question, a fork of the session that asked,
  // and its messages as text. No sessions row: a side chat is not a session. `conversation` and `fork_at` are where it
  // forks from (the asker's Claude Code conversation and the ask_user result's uuid; null: its current state), `fork_id`
  // the fork's own conversation once started. Only what is missing, as the entries above.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS side_chats (
        question_id INTEGER PRIMARY KEY,
        asker_id TEXT NOT NULL,
        conversation TEXT,
        fork_at TEXT,
        fork_id TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        error TEXT,
        created_at INTEGER NOT NULL,
        ended_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS side_chat_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        question_id INTEGER NOT NULL,
        at INTEGER NOT NULL,
        kind TEXT NOT NULL,
        text TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS side_chat_messages_by_question ON side_chat_messages(question_id, id);
    `);
  },
  // A sensitive prompt's explanation in plain words (issue #730), as JSON (PermissionExplanation), kept with the prompt
  // so a reload or another device shows it without a second model call. Null: none asked for. Only what is missing.
  (db) => {
    const permissions = db.prepare('PRAGMA table_info(permissions)').all() as { name: string }[];
    if (!permissions.some((c) => c.name === 'explanation')) db.exec('ALTER TABLE permissions ADD COLUMN explanation TEXT');
  },
  // An order for an MCP call (issue #736): the tool's full name, its arguments as JSON in `command`. Null: a shell
  // order, as every order before. Only what is missing.
  (db) => {
    const orders = db.prepare('PRAGMA table_info(orders)').all() as { name: string }[];
    if (!orders.some((c) => c.name === 'tool')) db.exec('ALTER TABLE orders ADD COLUMN tool TEXT');
  },
  // A project's boards after its first (issue #755): as JSON, a list of { repo, enabled, allow, channels }, each repo
  // once. The first board stays in the row's own columns, so a project with one board is stored exactly as before and
  // its setting carries over unchanged; the column moves with a rename and goes with a removal, as the row does. Null:
  // no more boards. Only what is missing, as the entries above.
  (db) => {
    const cols = db.prepare('PRAGMA table_info(board_projects)').all() as { name: string }[];
    if (!cols.some((c) => c.name === 'more_boards')) db.exec('ALTER TABLE board_projects ADD COLUMN more_boards TEXT');
  },
  // When this computer's own screen, or a phone with its passkey, allowed a device paired through a link to set up its
  // passkey (Fluffy-Fluffy-and-Bouncy/Project-Ledung#498). Null: not allowed yet. Only what is missing.
  (db) => {
    const cols = db.prepare('PRAGMA table_info(devices)').all() as { name: string }[];
    if (!cols.some((c) => c.name === 'passkey_allowed_at')) db.exec('ALTER TABLE devices ADD COLUMN passkey_allowed_at INTEGER');
  },
  // A snapshot of the asking conversation per question (issue #781): a copy of its Claude Code transcript up to the
  // ask_user result (`fork_at`), under the new conversation id `snapshot_id`, which the side chat forks instead of the
  // live conversation. 'pending' until the copy is made, then 'ready'. Only Ledung's own copies: removed by that id.
  `CREATE TABLE IF NOT EXISTS question_snapshots (
    question_id INTEGER PRIMARY KEY,
    asker_id TEXT NOT NULL,
    snapshot_id TEXT NOT NULL,
    fork_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL
  )`,
  // The person's answers to merge questions that Ledung posts on the pull request (issue #794), one row per question so
  // one answer gives one comment. 'pending' until the pull request is known, 'posting' with what is sent and where, then
  // 'posted' (its link) or 'failed' (why). A stop leaves the first two, which the next start takes up.
  `CREATE TABLE IF NOT EXISTS merge_records (
    question_id INTEGER PRIMARY KEY,
    status TEXT NOT NULL,
    pr INTEGER,
    body TEXT,
    url TEXT,
    problem TEXT,
    at INTEGER NOT NULL
  )`,
  // A manager replaced by a new one because Claude Code no longer had its conversation (#810, code review): the new
  // one's id. Nothing resumes it again, and what is sent to it is pointed at the new one. Null: not replaced that way.
  // Only when missing: tests wind a database back and start it again.
  (db) => {
    const sessions = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
    if (!sessions.some((c) => c.name === 'replaced_by')) db.exec('ALTER TABLE sessions ADD COLUMN replaced_by TEXT');
  },
  // The explanation of the call a question is about (issue #891), as JSON (PermissionExplanation), as a prompt's is kept
  // (issue #730). A column of its own: a question's details are rewritten by others. Null: none asked for. Only what is missing.
  (db) => {
    const questions = db.prepare('PRAGMA table_info(questions)').all() as { name: string }[];
    if (!questions.some((c) => c.name === 'explanation')) db.exec('ALTER TABLE questions ADD COLUMN explanation TEXT');
  },
];

const UNPRICED_DAILY = `
  UPDATE usage_daily SET unpriced = (
    SELECT COUNT(*) FROM usage u WHERE u.cost IS NULL AND date(u.at / 1000, 'unixepoch', 'localtime') = usage_daily.day
      AND u.account = usage_daily.account AND u.machine = usage_daily.machine AND u.model = usage_daily.model
      AND u.project = usage_daily.project AND u.role = usage_daily.role AND u.trigger = usage_daily.trigger);
  DROP TRIGGER IF EXISTS usage_daily_insert;
  DROP TRIGGER IF EXISTS usage_daily_delete;
  DROP TRIGGER IF EXISTS usage_daily_update;
  CREATE TRIGGER usage_daily_insert AFTER INSERT ON usage BEGIN ${dailyAdd('new', true)} END;
  CREATE TRIGGER usage_daily_delete AFTER DELETE ON usage BEGIN ${dailyTake('old', true)} END;
  CREATE TRIGGER usage_daily_update AFTER UPDATE ON usage
    WHEN ${DAILY_COLUMNS.map((c) => `old.${c} IS NOT new.${c}`).join(' OR ')}
    BEGIN ${dailyTake('old', true)} ${dailyAdd('new', true)} END;
  `;

export function databaseFile(dir = userDataDir()): string {
  return path.join(dir, 'ledung.db');
}

export function openDatabase(file = databaseFile()): DatabaseSync {
  const db = new DatabaseSync(file);
  // A new database gives freed space back bit by bit (issue #349); before the first table is the only time this
  // needs no VACUUM. An older one is switched at a start (compactAtStart, src/store/trim.ts).
  if (db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get() === undefined) db.exec('PRAGMA auto_vacuum = INCREMENTAL;');
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  try {
    migrate(db);
  } catch (e) {
    // Rolled back (migrate): closed too, so the file isn't held open by a start that can't go on.
    db.close();
    throw e;
  }
  return db;
}

function migrate(db: DatabaseSync): void {
  const current = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      const m = MIGRATIONS[v]!;
      if (typeof m === 'string') db.exec(m);
      else m(db);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}
