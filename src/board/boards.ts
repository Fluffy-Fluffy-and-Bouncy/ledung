// The boards of this Ledung (docs/steps/message-board.md, "Per project", 2026-10-14): each project names
// its own board repo and allowlist; several projects may share a repo. One Board per repo a project names,
// polled only while some project there has the board on, so a shared repo is polled once. The page's
// settings and the managers' tools come here and go to the project's board.
import { BOARD_REPO, type BoardConfig } from '../config.ts';
import type { BoardOwnersView, BoardRepoChoicesView, BoardStatus, BoardThreadsView, BoardThreadView, ProjectBoardEntryView, ProjectBoardView, QuestionInfo } from '../shared/protocol.ts';
import { formatAddress, parseAddress, sameLogin, type Address } from './address.ts';
import { BOARD_FILE_PREFIX, parseBoardFile, readCachedImage, readEvidence, repoCacheDir, type AttachmentKind } from './attachments.ts';
import { FileError, type ProjectImage } from '../sessions/files.ts';
import { Board, type BoardContext, type PostArgs } from './board.ts';
import type { RepoDirectory } from './repos.ts';
import type { BoardStore, ProjectBoardSetting } from './store.ts';
import { BoardError, type BoardBackend, type BoardPeople } from './types.ts';

/** A cached attachment of a received post, as cacheFile names it: <thread>/<post>-<n>.<ext>. */
const CACHED_POST_FILE = /^(?!outbox\/)[A-Za-z0-9_-]{1,40}\/[A-Za-z0-9-]{1,60}-[1-5]\.(png|jpg|txt)$/;

export interface BoardsContext extends Omit<BoardContext, 'repo' | 'store' | 'settings' | 'backend' | 'publish'> {
  store: BoardStore;
  /** A backend for a repo (GitHub in Ledung, a fake board in tests). */
  backendFor(repo: string): BoardBackend;
  publish(status: BoardStatus): void;
  /** The GitHub repos the picker offers, and the create call; none: the picker offers only typing. */
  directory?: RepoDirectory;
}

/** What the page sends for a project ("Per project"): the whole setting at once, so "copy from" is a filled-in form. */
export interface ProjectBoardInput {
  enabled: boolean;
  repo: string | null;
  allow: string[];
  channels: string[];
  /** true: this project gets posts to just "@me" on its repo; false: it gives that up. */
  frontDesk: boolean;
}

/** One board of a project, its whole setting, as a manager's proposal reads and shows it (issue #873). */
export interface PlannedBoard extends ProjectBoardInput {
  repo: string;
}

/** What a proposal would do to a project's boards: the one it changes, before (null: added) and after, and the rest. */
export interface BoardPlan {
  before: PlannedBoard | null;
  after: PlannedBoard;
  others: PlannedBoard[];
  /** What the page saved for a board with no repo chosen yet, which the added one takes the place of; null: nothing. */
  replaced: ProjectBoardSetting | null;
  /** Every board as setProjectBoards takes them, in the project's order. */
  inputs: ProjectBoardInput[];
}

/** A project has at most this many boards, from the page (server.ts) and from a proposal alike. */
export const MAX_PROJECT_BOARDS = 10;

/** Done once per old repo, so a later change in the page is never overwritten. */
const LEGACY_MOVED = 'board-legacy-moved:';
/** The Board view lists this many threads, and shows this many posts of one. */
const THREAD_LIST_MAX = 300;
const THREAD_POSTS_MAX = 200;

export class Boards {
  private readonly ctx: BoardsContext;
  private readonly boards = new Map<string, Board>();
  private running = false;

  constructor(ctx: BoardsContext) {
    this.ctx = ctx;
    this.refresh();
  }

  private get settings(): BoardStore {
    return this.ctx.store;
  }

  /**
   * The config's board block from before boards were per project: its repo, the allowlist and front desk
   * (the page's, else the block's) go to every project that has the board on, and to the front desk; the
   * front desk becomes that repo's; posts, threads and the cursor become that repo's. Once per repo.
   */
  adoptLegacy(legacy: BoardConfig | undefined): string[] {
    const repo = legacy?.repo;
    if (!repo || this.settings.getMeta(LEGACY_MOVED + repo)) return [];
    const storedAllow = this.settings.getMeta('board-allow');
    const allow = storedAllow ? JSON.parse(storedAllow) as string[] : legacy.allow;
    const storedDesk = this.settings.getMeta('board-front-desk');
    const names = this.ctx.projectNames();
    const deskName = storedDesk !== null ? storedDesk || null : legacy.frontDesk ?? null;
    const desk = deskName && names.includes(deskName) ? deskName : null;
    const moved: string[] = [];
    for (const name of names) {
      const s = this.settings.projectSetting(name);
      if (s.repo || !(s.enabled || name === desk)) continue;
      this.settings.setProjectSetting(name, { ...s, repo, allow });
      moved.push(name);
    }
    if (desk) this.settings.setFrontDesk(repo, desk);
    this.settings.adoptLegacy(repo, this.settings.getMeta('board-cursor'));
    this.settings.setMeta(LEGACY_MOVED + repo, String(this.ctx.now?.() ?? Date.now()));
    this.refresh();
    return moved;
  }

  /** A Board for every repo a project names; polling only where some project has it on. Again after a project is removed. */
  refresh(): void {
    const repos = new Set<string>();
    for (const name of this.ctx.projectNames()) for (const b of this.settings.projectBoards(name)) repos.add(b.repo);
    for (const repo of repos) if (!this.boards.has(repo)) this.boards.set(repo, this.create(repo));
    for (const [repo, board] of this.boards) {
      if (!repos.has(repo)) {
        board.stop();
        this.boards.delete(repo);
      } else if (this.running && board.active()) board.start();
      else board.stop();
    }
  }

  private create(repo: string): Board {
    const { store, backendFor, publish, ...rest } = this.ctx;
    return new Board({ ...rest, repo, store: store.repo(repo), settings: store, backend: backendFor(repo), publish: () => this.publish() });
  }

  start(): void {
    this.running = true;
    this.refresh();
  }

  stop(): void {
    this.running = false;
    for (const b of this.boards.values()) b.stop();
  }

  /** Some project names a board repo. */
  inUse(): boolean {
    return this.boards.size > 0;
  }

  /** The repos that are polled now (one poller each, however many projects share it). */
  polled(): string[] {
    return [...this.boards.values()].filter((b) => b.polling).map((b) => b.repo);
  }

  board(repo: string): Board | undefined {
    return this.boards.get(repo);
  }

  /** The board of a project's first repo, whether the project has it on or not. */
  private boardOf(project: string): Board | undefined {
    const repo = this.settings.projectSetting(project).repo;
    return repo ? this.boards.get(repo) : undefined;
  }

  /** Every board of a project, in its order, on or off (issue #755). */
  private boardsOf(project: string): Board[] {
    return this.settings.projectBoards(project).map((b) => this.boards.get(b.repo)).filter((b): b is Board => !!b);
  }

  /** A manager gets the board tools when its project has a board on that names a repo (decision 9); any of its boards. */
  availableFor(project: string): boolean {
    return this.boardsOf(project).some((b) => b.availableFor(project));
  }

  status(): BoardStatus {
    const projects: Record<string, ProjectBoardView> = {};
    const unread: Record<string, number> = {};
    for (const name of this.ctx.projectNames()) projects[name] = this.projectView(name);
    for (const name of this.ctx.projectNames()) {
      const n = this.boardsOf(name).reduce((sum, b) => sum + b.unread(name), 0);
      if (n) unread[name] = n;
    }
    const boards = [...this.boards.values()].map((b) => b.status()).sort((a, b) => a.repo.localeCompare(b.repo));
    return { configured: boards.length > 0, identity: boards.find((b) => b.identity)?.identity ?? null, boards, projects, unread };
  }

  // --- the page's Board view (read-only; read state stays the managers') ---------------------------

  /** Threads of every board here, newest activity first. */
  viewThreads(): BoardThreadsView {
    const all = [...this.boards.values()].flatMap((b) => b.threadList(THREAD_LIST_MAX + 1));
    all.sort((a, b) => b.updatedAt - a.updatedAt);
    return { threads: all.slice(0, THREAD_LIST_MAX), truncated: all.length > THREAD_LIST_MAX };
  }

  viewThread(repo: string, id: string): BoardThreadView {
    const board = this.boards.get(repo);
    if (!board) throw new BoardError('access', `No project here uses the board "${repo}".`);
    return board.threadDetail(id, THREAD_POSTS_MAX);
  }

  private publish(): void {
    this.ctx.publish(this.status());
  }

  /**
   * A project's setting as the page shows it: its first board in the fields it always had, and, when it has
   * several, every board in `boards` (issue #755), each with its front desk and the posts its allowlist refused.
   */
  private projectView(project: string): ProjectBoardView {
    const first = this.settings.projectSetting(project);
    const entry = (s: ProjectBoardSetting): ProjectBoardEntryView => ({
      ...s, frontDesk: !!s.repo && this.settings.frontDesk(s.repo) === project, ignored: (s.repo ? this.boards.get(s.repo)?.ignoredFor(project) : undefined) ?? [],
    });
    const boards = this.settings.projectBoards(project);
    // One board or none: the fields above say it all, as before several boards.
    return { ...first, ignored: this.boardOf(project)?.ignoredFor(project) ?? [], ...(boards.length > 1 ? { boards: boards.map(entry) } : {}) };
  }

  /**
   * Saves a project's first board from the page, as one board always was; its other boards stay as they are
   * (issue #755). Checks every part first, so a bad one changes nothing.
   */
  setProjectSetting(project: string, input: ProjectBoardInput): ProjectBoardView {
    if (!this.ctx.projectNames().includes(project)) throw new BoardError('access', `There is no project named "${project}".`);
    const more = this.settings.projectBoards(project).filter((b) => b.repo !== this.settings.projectSetting(project).repo)
      .map((b): ProjectBoardInput => ({ ...b, frontDesk: this.settings.frontDesk(b.repo) === project }));
    // No repo for the first board while others remain: the first is taken off, and the next one is first.
    return this.setProjectBoards(project, input.repo?.trim() || !more.length ? [input, ...more] : more);
  }

  /**
   * Saves all of a project's boards from the page (issue #755): each repo once, each with its own on/off,
   * allowlist, channels and front desk; only a lone board may name no repo yet. A board left out is removed, and
   * its front desk given up. Checks every part first, so a bad one changes nothing.
   */
  setProjectBoards(project: string, inputs: ProjectBoardInput[]): ProjectBoardView {
    if (!this.ctx.projectNames().includes(project)) throw new BoardError('access', `There is no project named "${project}".`);
    const checked = this.checkBoards(inputs);
    const repos = checked.map((c) => c.setting.repo);
    const before = this.settings.projectBoards(project).map((b) => b.repo);
    this.settings.setProjectBoards(project, checked.map((c) => c.setting));
    // The front desk follows the project: leaving a repo gives up its desk there; asking for it moves it here.
    for (const repo of before) {
      if (!repos.includes(repo) && this.settings.frontDesk(repo) === project) this.settings.setFrontDesk(repo, null);
    }
    for (const { input, setting: { repo } } of checked) {
      if (repo && input.frontDesk) this.settings.setFrontDesk(repo, project);
      else if (repo && this.settings.frontDesk(repo) === project) this.settings.setFrontDesk(repo, null);
    }
    this.refresh();
    this.publish();
    return this.projectView(project);
  }

  /** All of a project's boards, checked: each one, and each repo once. */
  private checkBoards(inputs: ProjectBoardInput[]): { input: ProjectBoardInput; setting: ProjectBoardSetting }[] {
    const checked = inputs.map((input) => ({ input, setting: this.checkBoard(input) }));
    const repos = checked.map((c) => c.setting.repo);
    if (repos.length > 1 && repos.includes(null)) throw new BoardError('access', 'Name the repo (owner/name) of every board, or remove the one without.');
    const dup = repos.find((r, i) => r && repos.findIndex((x) => x?.toLowerCase() === r.toLowerCase()) !== i);
    if (dup) throw new BoardError('access', `"${dup}" is listed twice: a project uses each board repo once.`);
    return checked;
  }

  // --- a manager's proposal (issue #873; projects/board-proposal.ts) --------------------------------

  /** A project's boards with everything that is set for each, in its order. */
  projectBoards(project: string): PlannedBoard[] {
    return this.settings.projectBoards(project).map((b) => ({
      enabled: b.enabled, repo: b.repo, allow: b.allow, channels: b.channels, frontDesk: this.settings.frontDesk(b.repo) === project,
    }));
  }

  /**
   * What a proposed change would make of a project's boards, with the page's checks, saving nothing; throws with the
   * reason. The board is found by its repo: one the project has is changed, any other added. A front desk another
   * project holds is refused, not moved as the page's form does: that would change a project the request isn't about.
   * `shown`: whether a project's boards may be known from the answer; not a locked one's (issue #873).
   */
  planProjectBoard(project: string, change: {
    repo: string; newRepo?: string; enabled?: boolean; allow?: string[]; channels?: string[]; frontDesk?: boolean; copyFrom?: string;
  }, shown: (project: string) => boolean): BoardPlan {
    const { projectNames } = this.ctx;
    if (!projectNames().includes(project)) throw new BoardError('access', `There is no project named "${project}".`);
    const boards = this.projectBoards(project);
    const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    // As the projects here already write it: GitHub's names have no case, but a board is found by it. Never as only a
    // locked project does: its spelling, in a refusal, the request or the saved board, would tell a guess was right.
    const spelled = (raw: string): string => {
      const repo = raw.trim();
      const known = [project, ...projectNames().filter(shown)].flatMap((n) => this.settings.projectBoards(n).map((b) => b.repo));
      return known.find((r) => sameRepo(r, repo)) ?? repo;
    };
    const repo = spelled(change.repo);
    const at = boards.findIndex((b) => b.repo === repo);
    const before = boards[at] ?? null;
    if (change.newRepo !== undefined && !before) throw new BoardError('access', `"${project}" has no board ${repo} to move to another repo.`);
    let { allow, channels } = change;
    if (change.copyFrom !== undefined) {
      if (allow || channels || change.newRepo !== undefined) throw new BoardError('access', 'Give copyFrom alone, or allow, channels and newRepo without it.');
      const source = this.settings.projectBoards(change.copyFrom).find((b) => sameRepo(b.repo, repo));
      if (!source) throw new BoardError('access', `"${change.copyFrom}" has no board ${repo} to copy.`);
      ({ allow, channels } = source);
    }
    const wanted: ProjectBoardInput = {
      enabled: change.enabled ?? before?.enabled ?? true,
      repo: change.newRepo !== undefined ? spelled(change.newRepo) : repo,
      allow: allow ?? before?.allow ?? [],
      channels: channels ?? before?.channels ?? [],
      frontDesk: change.frontDesk ?? before?.frontDesk ?? false,
    };
    const inputs: ProjectBoardInput[] = before ? boards.map((b, i) => (i === at ? wanted : b)) : [...boards, wanted];
    if (inputs.length > MAX_PROJECT_BOARDS) throw new BoardError('access', `"${project}" has ${MAX_PROJECT_BOARDS} boards already, the most a project can have.`);
    const { setting } = this.checkBoards(inputs)[before ? at : boards.length]!;
    const after: PlannedBoard = { ...setting, repo: setting.repo!, frontDesk: wanted.frontDesk };
    // By any spelling, as another project may write the same repo otherwise.
    const taken = projectNames().some((n) => n !== project && this.projectBoards(n).some((b) => b.frontDesk && sameRepo(b.repo, after.repo)));
    if (after.frontDesk && taken) {
      // Not named: it may be a locked project, whose boards no manager is shown.
      throw new BoardError('access', `Another project is the front desk on ${after.repo}, and a board has one. ${this.ctx.userName} moves it in the project's settings, or leave frontDesk false.`);
    }
    const same = (b: PlannedBoard) => JSON.stringify([b.enabled, b.repo, b.allow.map((l) => l.toLowerCase()).sort(), [...b.channels].sort(), b.frontDesk]);
    if (before && same(before) === same(after)) throw new BoardError('access', `Nothing to change: the board ${after.repo} of "${project}" is set like this already.`);
    const first = this.settings.projectSetting(project);
    const replaced = !first.repo && (first.allow.length || first.channels.length) ? first : null;
    return { before, after, replaced, others: boards.filter((_, i) => i !== at), inputs: inputs.map((b) => (b === wanted ? after : b)) };
  }

  /** Whether this computer's login can read a repo as a board, asked of the service now; throws with the reason. */
  async checkReadable(repo: string): Promise<void> {
    // identity() reads the repo too (github.ts), so a wrong name shows here as it does at a board's first check.
    await this.ctx.backendFor(repo).identity();
  }

  /** One board of a project's setting, checked: the repo, each login and each channel. */
  private checkBoard(input: ProjectBoardInput): ProjectBoardSetting {
    const repo = input.repo?.trim() || null;
    if (repo && !BOARD_REPO.test(repo)) throw new BoardError('access', `"${repo}" is not a repo: write it as owner/name.`);
    if (input.enabled && !repo) throw new BoardError('access', 'Name the board repo (owner/name) to turn the board on.');
    const allow: string[] = [];
    for (const raw of input.allow) {
      const login = raw.trim().replace(/^@/, '');
      const a = parseAddress(`@${login}`);
      if (typeof a === 'string' || a.kind !== 'person') throw new BoardError('access', `"${raw}" is not a login.`);
      if (!allow.some((c) => sameLogin(c, login))) allow.push(login);
    }
    const channels: string[] = [];
    for (const c of input.channels) {
      const a = parseAddress(c.trim().startsWith('#') ? c : `#${c.trim()}`);
      if (typeof a === 'string' || a.kind !== 'channel') throw new BoardError('access', typeof a === 'string' ? a : `"${c}" is not a channel.`);
      if (!channels.includes(formatAddress(a))) channels.push(formatAddress(a));
    }
    return { enabled: input.enabled, repo, allow, channels };
  }

  /**
   * Who has access to one of a project's board repos (its first when none is named), for that board's allowlist
   * picker and the warning that they can all read it.
   */
  async people(project: string, repo?: string): Promise<BoardPeople & { lostAccess: string[] }> {
    if (!this.ctx.projectNames().includes(project)) throw new BoardError('access', `There is no project named "${project}".`);
    const s = repo ? this.settings.projectBoard(project, repo) : this.settings.projectSetting(project);
    const board = s?.repo ? this.boards.get(s.repo) : undefined;
    if (!s || !board) throw new BoardError('access', repo ? `"${project}" has no board ${repo}.` : `"${project}" names no board repo yet.`);
    return board.people(s.allow);
  }

  /**
   * A board attachment's image from the board cache ("board:owner/name/<thread>/<file>"), with the file
   * viewer's rules (inside that repo's cache folder, PNG or JPEG by its bytes, size); only of a board some
   * project here uses. project: also only of that project's own board (ask_user's screenshots).
   */
  attachmentImage(link: string, project?: string): ProjectImage & { file: string } {
    return this.fromCache(link, project, (cacheDir, f) => {
      const img = readCachedImage(cacheDir, f.repo, f.rel);
      return { ...img, file: `${BOARD_FILE_PREFIX}${f.repo}/${img.path}` };
    });
  }

  /**
   * A board attachment as a review's evidence (docs/steps/pr-review.md): an image or a text file, by its
   * first bytes, with attachmentImage's rules on where it may come from.
   */
  attachmentEvidence(link: string, project?: string): { file: string; kind: AttachmentKind; bytes: Buffer } {
    return this.fromCache(link, project, (cacheDir, f) => {
      // Only a received post's file (cacheFile's form), never a held post's copy in outbox/ (review finding 3).
      if (!CACHED_POST_FILE.test(f.rel)) throw new FileError('Only a file received with a board post can be evidence.');
      const ev = readEvidence(repoCacheDir(cacheDir, f.repo), f.rel);
      return { file: `${BOARD_FILE_PREFIX}${f.repo}/${ev.path}`, kind: ev.kind, bytes: ev.bytes };
    });
  }

  private fromCache<T>(link: string, project: string | undefined, read: (cacheDir: string, f: { repo: string; rel: string }) => T): T {
    const f = parseBoardFile(link);
    if (!f || !this.ctx.cacheDir) throw new BoardError('access', 'That is not a board attachment.');
    if (!this.boards.has(f.repo)) throw new BoardError('access', `No project here uses the board "${f.repo}".`);
    if (project !== undefined && !this.settings.projectBoard(project, f.repo)) throw new BoardError('access', `That attachment is on the board ${f.repo}, not on the board of "${project}".`);
    // A locked project, or one with that board off, is off the board for its attachments too (issue #109).
    if (project !== undefined && !this.boards.get(f.repo)!.availableFor(project)) throw new BoardError('access', `The board is off for "${project}".`);
    try {
      return read(this.ctx.cacheDir, f);
    } catch (e) {
      throw e instanceof FileError ? new BoardError('access', e.message) : e;
    }
  }

  // --- the repo picker of a project's settings (page only; no manager tool reaches these) ----------

  private directory(): RepoDirectory {
    if (!this.ctx.directory) throw new BoardError('access', 'Listing GitHub repositories is not available in this Ledung; type owner/name.');
    return this.ctx.directory;
  }

  /** Boards other projects use first (not the asking project's own, which the form shows), then what the login can reach. */
  async repoChoices(project: string, refresh: boolean): Promise<BoardRepoChoicesView> {
    const byRepo = new Map<string, string[]>();
    for (const name of this.ctx.projectNames()) {
      if (name === project) continue;
      for (const { repo } of this.settings.projectBoards(name)) byRepo.set(repo, [...(byRepo.get(repo) ?? []), name]);
    }
    const used = [...byRepo].map(([repo, projects]) => ({ repo, projects })).sort((a, b) => a.repo.localeCompare(b.repo));
    try {
      const c = await this.directory().choices(refresh);
      return { used, repos: c.repos, truncated: c.truncated, error: null };
    } catch (e) {
      if (!(e instanceof BoardError)) throw e;
      // The used boards and typing still work without GitHub's list.
      return { used, repos: [], truncated: false, error: e.message };
    }
  }

  async repoOwners(): Promise<BoardOwnersView> {
    return { owners: await this.directory().owners() };
  }

  /** The one GitHub write of the picker: a private repo for a board, after the user's own Confirm in the page. */
  async createRepo(owner: string, name: string, confirmed: boolean): Promise<{ repo: string; private: boolean }> {
    if (!confirmed) throw new BoardError('access', 'Creating a repository on GitHub needs your confirmation.');
    return this.directory().create(owner, name);
  }

  // --- the managers' tools, sent to the project's board, or to the right one of its boards (issue #755) ---

  /** The project's boards that are on, in its order; none: the board is off for it. */
  private require(project: string): Board[] {
    const on = this.boardsOf(project).filter((b) => b.availableFor(project));
    if (!on.length) throw new BoardError('access', `The board is off for "${project}"; ${this.ctx.userName} turns it on in the project's settings.`);
    return on;
  }

  /** The board a manager named (board: "owner/name"), among the project's boards that are on. */
  private named(project: string, on: Board[], name: string): Board {
    const board = on.find((b) => b.repo.toLowerCase() === name.trim().toLowerCase());
    if (!board) throw new BoardError('access', `"${name}" is not one of the boards of "${project}" that are on: ${on.map((b) => b.repo).join(', ')}.`);
    return board;
  }

  /** A refusal that names the boards, so the manager can say which with board. */
  private ambiguous(project: string, boards: Board[], what: string): BoardError {
    return new BoardError('access', `Not done: ${what}, on more than one board of "${project}" (${boards.map((b) => b.repo).join(', ')}). Name the board with board: "owner/name".`);
  }

  /** The board of a thread a manager names: the one that knows it; refused when several or none do. */
  private ofThread(project: string, on: Board[], thread: string): Board {
    const known = on.filter((b) => b.knowsThread(thread));
    if (known.length === 1) return known[0]!;
    if (known.length) throw this.ambiguous(project, known, `thread "${thread}" is known`);
    throw new BoardError('access', `There is no thread "${thread}" on the boards of "${project}" (${on.map((b) => b.repo).join(', ')}) that Ledung has seen. board_threads lists them; for a thread Ledung has not seen, name its board with board.`);
  }

  /**
   * A new thread's board: the one whose allowlist names every person it is to (a channel-only post: the one
   * following every channel it is to). Several or none: refused with the boards' names. Addresses that don't
   * parse go to the first board, whose own checks refuse them as before.
   */
  private forRecipients(project: string, on: Board[], to: string[]): Board {
    const parsed = to.map(parseAddress);
    if (parsed.some((a) => typeof a === 'string')) return on[0]!;
    const addresses = parsed as Address[];
    const people = addresses.filter((a) => a.kind !== 'channel');
    const fits = on.filter((b) => {
      const s = this.settings.projectBoard(project, b.repo)!;
      return people.length
        ? people.every((a) => s.allow.some((l) => sameLogin(l, a.login)))
        : addresses.every((a) => a.kind === 'channel' && s.channels.includes(formatAddress(a)));
    });
    if (fits.length === 1) return fits[0]!;
    if (fits.length) throw this.ambiguous(project, fits, `the recipients are allowed`);
    if (people.length) {
      throw new BoardError('access', `Not posted: no board of "${project}" (${on.map((b) => b.repo).join(', ')}) has ${people.map(formatAddress).join(', ')} on its allowlist. ${this.ctx.userName} adds people in the project's board settings.`);
    }
    throw new BoardError('access', `Not posted: name the board for this channel post with board: "owner/name" (${on.map((b) => b.repo).join(', ')}).`);
  }

  async post(managerId: string, project: string, args: PostArgs & { board?: string }): Promise<string> {
    const on = this.require(project);
    const { board: name, ...rest } = args;
    const board = name?.trim() ? this.named(project, on, name)
      : on.length === 1 ? on[0]!
        : rest.thread ? this.ofThread(project, on, rest.thread)
          : rest.to?.length ? this.forRecipients(project, on, rest.to)
            : on[0]!;
    return board.post(managerId, project, rest);
  }

  async read(project: string, args: { thread?: string; last?: number; board?: string }): Promise<string> {
    const on = this.require(project);
    const { board: name, ...rest } = args;
    if (name?.trim()) return this.named(project, on, name).read(project, rest);
    if (on.length === 1) return on[0]!.read(project, rest);
    if (rest.thread) return this.ofThread(project, on, rest.thread).read(project, rest);
    // Everything unread, from every board, each post marked with its board.
    const parts: string[] = [];
    for (const b of on) parts.push(...await b.readParts(project, rest));
    if (!parts.length) return 'Nothing unread on the board for you.';
    return `${parts.join('\n\n')}\n\n${on[0]!.trustLine()}`;
  }

  threads(project: string, all: boolean): string {
    const on = this.require(project);
    if (on.length === 1) return on[0]!.threads(project, all);
    // Every board's threads, each marked with its board, newest first; as many as one board lists.
    const lines = on.flatMap((b) => b.threadLines(project, all)).sort((a, b) => b.at - a.at).slice(0, all ? 30 : undefined);
    if (!lines.length) return all ? 'No threads on the board yet.' : 'No unread threads. board_threads with all: true lists recent ones.';
    return lines.map((l) => l.line).join('\n');
  }

  /** The user answered a question; one about a held post goes to the board it was held on. */
  async onUserAnswered(q: QuestionInfo): Promise<void> {
    const item = this.settings.outboxByQuestion(q.id);
    if (!item) return;
    const board = this.boards.get(item.board);
    if (board) return board.onUserAnswered(q, item);
    if (item.status !== 'waiting' || q.answeredBy !== 'user') return;
    // Its project has left that repo meanwhile: nothing is sent.
    this.settings.repo(item.board).setOutboxStatus(item.id, 'failed');
    this.ctx.inbox(item.managerId, 'board', `Ledung: your held board post to ${item.recipients.join(', ')} was not sent: no project here uses the board ${item.board} any more.`);
  }
}
