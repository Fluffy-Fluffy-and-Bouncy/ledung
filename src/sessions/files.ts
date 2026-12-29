// Reading files from a session's project folder, for the page's file viewer. Read-only, and only
// inside the project folder: the page can be reachable from the local network without sign-in.
import path from 'node:path';
import { SECRET_RUNTIME_PATTERN } from '../shared/secrets.ts';
import { folderFs as fs, unanswered } from '../platform/folder-fs.ts';

const MAX_BYTES = 2 * 1024 * 1024;

export interface ProjectFile {
  /** The path relative to the project folder, with forward slashes. */
  path: string;
  kind: 'markdown' | 'text';
  content: string;
}

export class FileError extends Error {}

/** Passes a folder that isn't answering on as a refusal that says so (issue #840), never as a file that isn't there. */
export function heldFileError(e: unknown): void {
  if (unanswered(e)) throw new FileError(e.message);
}

/**
 * Why a file the viewer would show is not shown, or null: it matches one of the sensitive path patterns (the config's
 * and the project's, case-insensitive regular expressions, as tool calls are matched), on its real path or its path
 * inside the project. The same rule for a local and a container project (issue #732, acceptance round 1), so a .env
 * the suggested pattern names stays shut in both while other hidden files (.github/x.md) open in both.
 */
export function sensitivePathProblem(patterns: readonly string[], real: string, inside: string): string | null {
  const slashed = real.split(path.sep).join('/');
  for (const p of patterns) {
    let re: RegExp;
    try {
      re = new RegExp(p, 'i');
    } catch {
      continue;
    }
    if (re.test(real) || re.test(slashed) || re.test(inside)) return `${inside} is not shown: it matches a sensitive path pattern.`;
  }
  return null;
}

/** Resolves `link` (see readProjectFile) to a file inside `root`: its real path and its project-relative path. */
function resolveInside(root: string, link: string): { real: string; inside: string } {
  let wanted = link.replace(/[?#].*$/, '');
  try {
    wanted = decodeURIComponent(wanted);
  } catch {
    // Not encoded; use as is.
  }
  if (!wanted.trim()) throw new FileError('No file given.');

  let realRoot: string;
  let real: string;
  try {
    realRoot = fs.realpathSync(root);
    // realpath also resolves links, so a link inside the folder can't lead outside it.
    real = fs.realpathSync(path.resolve(realRoot, wanted));
  } catch (e) {
    heldFileError(e);
    throw new FileError(`There is no file ${wanted} in the project.`);
  }
  const inside = path.relative(realRoot, real);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) {
    throw new FileError('Only files inside the project folder can be shown.');
  }
  // A running session's file of locked secrets is never shown, wherever its folder is (issue #468).
  if (SECRET_RUNTIME_PATTERN.test(real)) throw new FileError('Only files inside the project folder can be shown.');
  if (fs.statSync(real).isDirectory()) throw new FileError(`${inside} is a folder; only files can be shown.`);
  return { real, inside: inside.split(path.sep).join('/') };
}

/**
 * Why `link` in `root` is not shown to a chat (issue #211, Martin 18:14 on question #293), or null: a chat
 * can run in the whole home folder and the page can be reached from a phone, so nothing under a folder or
 * file whose name starts with a dot (.ssh, .claude, .aws, .npmrc …) is shown. Checked on the real path,
 * from the browse root it is under, so a link to one, or a chat started inside one, can't get around it.
 */
export function hiddenProblem(root: string, link: string, roots: readonly string[], refused: readonly string[] = []): string | null {
  const { real: typed, inside } = resolveInside(root, link);
  // The native realpath on every side (review round 2, finding 1): the JS one keeps a Windows 8.3 short name
  // as typed, so SSH~1 for .ssh has no dot; the native one gives the long name and the case on disk.
  const longName = (p: string): string | null => {
    try {
      return fs.realpathSync.native(p);
    } catch (e) {
      // A folder that can't be checked now is no reason to show what is in it (issue #840).
      heldFileError(e);
      return null;
    }
  };
  const real = longName(typed) ?? typed;
  // Folders that hold settings and tokens without a dot in their name (Martin, question #317): on the real path,
  // so a link into one or a chat started inside one is refused too. path.relative ignores case on Windows.
  for (const folder of refused) {
    const at = fs.realpathKnown(folder);
    if (!at) continue;
    const rel = path.relative(at, real);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return `${inside} is not shown: it is inside ${folder}, where settings and sign-ins are kept.`;
  }
  const from = (r: string): string | null => {
    const at = fs.realpathKnown(r);
    return at === null ? null : path.relative(at, real);
  };
  const under = roots.map(from).find((rel) => rel !== null && rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel));
  const parts = (under ?? from(root) ?? inside).split(/[\\/]/);
  return parts.some((p) => p.startsWith('.')) ? `${inside} is in a hidden folder or is a hidden file; a chat's file viewer doesn't show those.` : null;
}

/**
 * Reads `link` (as it appears in a chat: relative to the project folder, or an absolute path inside
 * it, possibly URL-encoded and with a #fragment) from the project folder `root`.
 */
export function readProjectFile(root: string, link: string): ProjectFile {
  const { real, inside } = resolveInside(root, link);
  const size = fs.statSync(real).size;
  if (size > MAX_BYTES) throw new FileError(`${inside} is too large to show (${Math.round(size / 1024)} KB).`);

  const bytes = fs.readFileSync(real);
  if (bytes.subarray(0, 8192).includes(0)) throw new FileError(`${inside} is not a text file.`);
  return { path: inside, kind: /\.(md|markdown)$/i.test(inside) ? 'markdown' : 'text', content: bytes.toString('utf8') };
}

export interface ProjectImage {
  path: string;
  type: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  bytes: Buffer;
}

/** Only PNG and JPEG are shown (decision 2026-10-14); SVG in particular can carry script. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

/**
 * GIF and WebP, which a question's screenshots and a review's evidence also take (issue #552), so a person can judge
 * an animation: kept and shown as they came, never flattened to a still. The file viewer stays PNG and JPEG
 * (decision 2026-10-14). Like those, never a kind a browser could run as a page.
 */
export type MotionKind = 'gif' | 'webp';
export const MOTION_NAME = /\.(gif|webp)$/i;

/** A GIF or WebP by its first bytes, named as one; null: neither, or named as the other. */
export function motionKind(bytes: Buffer, name: string): MotionKind | null {
  if (/\.gif$/i.test(name)) return /^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6)) ? 'gif' : null;
  if (/\.webp$/i.test(name)) return bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP' ? 'webp' : null;
  return null;
}

/** "PNG or JPEG", or with a question's moving kinds "PNG, JPEG, GIF or WebP". */
export const imageKindsWords = (motion: boolean): string => (motion ? 'PNG, JPEG, GIF or WebP' : 'PNG or JPEG');

/**
 * Reads a PNG or JPEG from the project folder with the same path rules as readProjectFile. The type
 * comes from the file's first bytes, which must agree with its extension, so a renamed file of
 * another kind is never served as an image. `motion`: a GIF or WebP too, for a question's shot (issue #552).
 */
export function readProjectImage(root: string, link: string, motion = false): ProjectImage {
  const { real, inside } = resolveInside(root, link);
  const wantPng = /\.png$/i.test(inside);
  const wantMotion = motion && MOTION_NAME.test(inside);
  if (!wantPng && !wantMotion && !/\.jpe?g$/i.test(inside)) throw new FileError(`${inside} is not a ${imageKindsWords(motion)} image.`);
  const size = fs.statSync(real).size;
  if (size > MAX_IMAGE_BYTES) {
    throw new FileError(`${inside} is too large to show (${(size / 1048576).toFixed(1)} MB; the limit is 10 MB).`);
  }
  const bytes = fs.readFileSync(real);
  if (wantMotion) {
    const kind = motionKind(bytes, inside);
    if (!kind) throw new FileError(`${inside} is not really a ${/\.gif$/i.test(inside) ? 'GIF' : 'WebP'} image.`);
    return { path: inside, type: kind === 'gif' ? 'image/gif' : 'image/webp', bytes };
  }
  const isPng = bytes.subarray(0, 8).equals(PNG_SIGNATURE);
  const isJpeg = bytes.subarray(0, 3).equals(JPEG_SIGNATURE);
  if (wantPng ? !isPng : !isJpeg) throw new FileError(`${inside} is not really a ${wantPng ? 'PNG' : 'JPEG'} image.`);
  return { path: inside, type: wantPng ? 'image/png' : 'image/jpeg', bytes };
}

/**
 * A file's bytes from the project folder, with readProjectFile's path rules; refused above `maxBytes`
 * before it is read. For callers that decide the kind from the bytes (board attachments, review M3).
 */
export function readProjectBytes(root: string, link: string, maxBytes: number): { path: string; bytes: Buffer } {
  const { real, inside } = resolveInside(root, link);
  const size = fs.statSync(real).size;
  if (size > maxBytes) throw new FileError(`${inside} is too large (${Math.round(size / 1024)} KB).`);
  return { path: inside, bytes: fs.readFileSync(real) };
}

/**
 * A file in the project folder, with readProjectFile's path rules, that is streamed rather than read (issue #159): its
 * real path, its size and its first `headBytes` bytes, for the kind. Nothing more of it is read here.
 */
export function openProjectFile(root: string, link: string, headBytes: number): { path: string; real: string; size: number; head: Buffer } {
  const { real, inside } = resolveInside(root, link);
  const { size, bytes: head } = fs.headSync(real, headBytes);
  return { path: inside, real, size, head };
}

/** A video or an audio file opened for the page's player: streamed in parts (Range), never read here whole. */
export interface ProjectMedia<T extends string = VideoType | AudioType> {
  path: string;
  /** The file's real path, streamed from in parts (Range) rather than read here. */
  real: string;
  size: number;
  type: T;
}
export type ProjectVideo = ProjectMedia<VideoType>;
export type ProjectAudio = ProjectMedia<AudioType>;

type VideoType = 'video/mp4' | 'video/quicktime' | 'video/webm' | 'video/ogg';
type AudioType = 'audio/wav' | 'audio/mpeg' | 'audio/ogg' | 'audio/flac' | 'audio/mp4' | 'audio/aac';

/** One kind of media file: its extensions, its name in a refusal, its type and the first bytes its files start with. */
interface MediaKind<T> { ext: RegExp; name: string; type: T; starts: (head: Buffer) => boolean }

/** An MP4-family file's first box type, at bytes 4–8 (ISO/IEC 14496-12 §4.2). */
const boxType = (head: Buffer): string => head.toString('latin1', 4, 8);
/**
 * The video kinds Chromium plays (Martin, 2026-11-28 08:13, question #1192: "b — Every format Chromium can play"), each
 * with the first bytes its files start with. A QuickTime file from before the MP4 family may start with another atom
 * than "ftyp" (QuickTime File Format, "Atoms"). A .mov whose codec the browser can't decode (HEVC, ProRes) is still
 * served, and the page says it can't be played.
 */
const VIDEO_KINDS: MediaKind<VideoType>[] = [
  { ext: /\.(mp4|m4v)$/i, name: 'an MP4', type: 'video/mp4', starts: (h) => boxType(h) === 'ftyp' },
  { ext: /\.mov$/i, name: 'a QuickTime', type: 'video/quicktime', starts: (h) => ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'].includes(boxType(h)) },
  // Matroska's EBML header (RFC 8794 §8.1).
  { ext: /\.webm$/i, name: 'a WebM', type: 'video/webm', starts: (h) => h.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) },
  // An Ogg page's capture pattern (RFC 3533 §6).
  { ext: /\.ogv$/i, name: 'an Ogg', type: 'video/ogg', starts: (h) => h.toString('latin1', 0, 4) === 'OggS' },
];

/** An ID3v2 tag (ID3v2.4 §3.1), which MP3s, and some AAC and FLAC files, carry before their first frame. */
const id3 = (h: Buffer): boolean => h.toString('latin1', 0, 3) === 'ID3';
/** An MPEG audio frame's sync, 11 set bits, with a layer other than 00 (ISO/IEC 11172-3 §2.4.1.3); layer 00 is ADTS's. */
const mpegFrame = (h: Buffer): boolean => h[0] === 0xff && (h[1]! & 0xe0) === 0xe0 && (h[1]! & 0x06) !== 0;
/** A raw AAC file: an ADTS frame's sync, 12 set bits and layer 00 (ISO/IEC 13818-7 §6.2), or an ADIF header. */
const aacStart = (h: Buffer): boolean => (h[0] === 0xff && (h[1]! & 0xf6) === 0xf0) || h.toString('latin1', 0, 4) === 'ADIF';
/** An Ogg page's capture pattern (RFC 3533 §6). */
const oggS = (h: Buffer): boolean => h.toString('latin1', 0, 4) === 'OggS';
/**
 * The audio kinds Chromium plays (issue #569; Martin, 2026-12-09 00:36, Ledung question #2208: "a — Audio files,
 * Ready"), each with the first bytes its files start with, as VIDEO_KINDS. An .opus file is Ogg (RFC 7845 §3). A FLAC
 * may carry an ID3 tag before "fLaC"; refusing those would refuse real files, so a renamed MP3 there gets the page's
 * "can't play" sentence instead.
 */
const AUDIO_KINDS: MediaKind<AudioType>[] = [
  // A RIFF chunk of form type "WAVE".
  { ext: /\.wav$/i, name: 'a WAV', type: 'audio/wav', starts: (h) => h.toString('latin1', 0, 4) === 'RIFF' && h.toString('latin1', 8, 12) === 'WAVE' },
  { ext: /\.mp3$/i, name: 'an MP3', type: 'audio/mpeg', starts: (h) => id3(h) || mpegFrame(h) },
  { ext: /\.(ogg|oga)$/i, name: 'an Ogg', type: 'audio/ogg', starts: oggS },
  { ext: /\.opus$/i, name: 'an Opus', type: 'audio/ogg', starts: oggS },
  // "fLaC" (RFC 9639 §6).
  { ext: /\.flac$/i, name: 'a FLAC', type: 'audio/flac', starts: (h) => h.toString('latin1', 0, 4) === 'fLaC' || id3(h) },
  { ext: /\.m4a$/i, name: 'an M4A', type: 'audio/mp4', starts: (h) => boxType(h) === 'ftyp' },
  { ext: /\.aac$/i, name: 'an AAC', type: 'audio/aac', starts: (h) => aacStart(h) || id3(h) },
];

/**
 * A media file in the project folder for the page's player, with readProjectFile's path rules. Only the first `need`
 * bytes are read, and they must be those of its extension's kind, so another kind of file renamed is never served as
 * media. No size limit, since it is streamed in parts and never held.
 */
function openProjectMedia<T extends string>(root: string, link: string, kinds: MediaKind<T>[], need: number, unknown: string, noun: string): ProjectMedia<T> {
  const { real, inside } = resolveInside(root, link);
  const kind = kinds.find((k) => k.ext.test(inside));
  if (!kind) throw new FileError(`${inside} ${unknown}`);
  const { size, bytes: head } = fs.headSync(real, need);
  if (head.length < need || !kind.starts(head)) throw new FileError(`${inside} is not really ${kind.name} ${noun}.`);
  return { path: inside, real, size, type: kind.type };
}

/** A video for the page's player (issue #520): .mp4, .m4v, .mov, .webm or .ogv, by openProjectMedia's rules. */
export function openProjectVideo(root: string, link: string): ProjectVideo {
  return openProjectMedia(root, link, VIDEO_KINDS, 8, 'is not a video Ledung plays (MP4, M4V, MOV, WebM or OGV).', 'video');
}

/**
 * An audio file for the page's player (issue #569): .wav, .mp3, .ogg, .oga, .opus, .flac, .m4a or .aac, by
 * openProjectMedia's rules. Twelve bytes, for a WAV's form type at bytes 8–12; any real audio file is longer.
 */
export function openProjectAudio(root: string, link: string): ProjectAudio {
  return openProjectMedia(root, link, AUDIO_KINDS, 12, 'is not an audio file Ledung plays (WAV, MP3, Ogg, Opus, FLAC, M4A or AAC).', 'audio file');
}

/**
 * An HTML page a session wrote (issue #683; Martin, 2026-12-16 16:53, Ledung question #2614: "a — Ready, as described"):
 * a mockup or a report, shown live, its scripts running, but only ever in a sandboxed frame with the page's own strict
 * headers (pageHeaders in src/server/security.ts), so it can't reach Ledung or send anything out.
 */
export const PAGE_NAME = /\.html?$/i;
/** As large as a text file the viewer shows: a mockup with its pictures inline as data: URLs fits. */
export const MAX_PAGE_BYTES = MAX_BYTES;

/** A page's bytes are text: no NUL in its first 8 KB, as for any text file the viewer shows. */
export const pageBytesOk = (bytes: Buffer): boolean => !bytes.subarray(0, 8192).includes(0);

/** An .html or .htm file from the project folder, with readProjectFile's path rules, for the sandboxed frame only. */
export function readProjectPage(root: string, link: string): { path: string; bytes: Buffer } {
  const { real, inside } = resolveInside(root, link);
  if (!PAGE_NAME.test(inside)) throw new FileError(`${inside} is not an HTML page (.html or .htm).`);
  const size = fs.statSync(real).size;
  if (size > MAX_PAGE_BYTES) throw new FileError(`${inside} is too large to show (${Math.round(size / 1024)} KB; the limit is ${MAX_PAGE_BYTES / 1048576} MB).`);
  const bytes = fs.readFileSync(real);
  if (!pageBytesOk(bytes)) throw new FileError(`${inside} is not a text file.`);
  return { path: inside, bytes };
}

/**
 * A 3D model file for the page's own viewer (issue #545; Martin, 2026-12-03, Ledung question #1143: "a — Model files").
 * The page reads the bytes and draws them itself, so nothing here is ever a kind a browser could run.
 */
export interface ProjectModel {
  path: string;
  bytes: Buffer;
}

/** Read whole, here and in the page, so it has a limit, unlike the players' files. */
export const MAX_MODEL_BYTES = 50 * 1024 * 1024;

/** No NUL in its first 8 KB, as for any text file the viewer shows; a compiler's .obj (COFF, ELF) has them. */
const looksText = (b: Buffer): boolean => !b.subarray(0, 8192).includes(0);
/** A binary STL: an 80-byte header, the triangle count, then 50 bytes for each; some programs add bytes after them. */
const binaryStl = (b: Buffer): boolean => {
  if (b.length < 84) return false;
  const triangles = b.readUInt32LE(80);
  return triangles === 0 ? b.length === 84 : b.length >= 84 + triangles * 50;
};

/** One kind of model file by its extension: its name in a refusal, and whether the bytes are that kind's. */
const MODEL_KINDS: { ext: RegExp; name: string; is: (b: Buffer) => boolean }[] = [
  { ext: /\.stl$/i, name: 'an STL model', is: (b) => binaryStl(b) || (looksText(b) && /^\s*solid\b/i.test(b.toString('latin1', 0, 1024))) },
  // A 3MF is a ZIP package (3MF Core Specification §1.1).
  { ext: /\.3mf$/i, name: 'a 3MF model', is: (b) => b.toString('latin1', 0, 4) === 'PK\x03\x04' },
  // Text with at least one vertex line; "v" lines come first or after a few comments, so all of it is looked through.
  { ext: /\.obj$/i, name: 'an OBJ model', is: (b) => looksText(b) && /^[ \t]*v[ \t]/m.test(b.toString('latin1')) },
  { ext: /\.glb$/i, name: 'a GLB model', is: (b) => b.toString('latin1', 0, 4) === 'glTF' },
  { ext: /\.gltf$/i, name: 'a glTF model', is: (b) => looksText(b) && /^(\xef\xbb\xbf)?\s*\{/.test(b.toString('latin1', 0, 1024)) },
  // The buffer a .gltf names beside it: raw numbers, with nothing to tell them by.
  { ext: /\.bin$/i, name: 'a glTF buffer', is: () => true },
];

/** Why the file named `inside` is not one the 3D viewer reads, by its name alone, or null. */
export const modelNameProblem = (inside: string): string | null =>
  MODEL_KINDS.some((k) => k.ext.test(inside)) ? null : `${inside} is not a 3D model Ledung shows (STL, 3MF, OBJ, GLB or glTF).`;

/** The file as a model when its bytes are its extension's kind; a renamed file of another kind is refused. */
export function asModel(inside: string, bytes: Buffer): ProjectModel {
  const kind = MODEL_KINDS.find((k) => k.ext.test(inside));
  if (!kind) throw new FileError(modelNameProblem(inside)!);
  if (!kind.is(bytes)) throw new FileError(`${inside} is not really ${kind.name}, or it is damaged.`);
  return { path: inside, bytes };
}

/** A 3D model file, or a .gltf's buffer, from the project folder with readProjectFile's path rules. */
export function readProjectModel(root: string, link: string): ProjectModel {
  const { real, inside } = resolveInside(root, link);
  const problem = modelNameProblem(inside);
  if (problem) throw new FileError(problem);
  const size = fs.statSync(real).size;
  if (size > MAX_MODEL_BYTES) throw new FileError(`${inside} is too large to show (${(size / 1048576).toFixed(1)} MB; the limit is ${MAX_MODEL_BYTES / 1048576} MB).`);
  return asModel(inside, fs.readFileSync(real));
}

/**
 * A PDF file for the page's own viewer (issue #913). The page reads the bytes and draws the pages itself, so they are
 * never sent as a type the browser would open.
 */
export const PDF_NAME = /\.pdf$/i;
/** Read whole, here and in the page, as a 3D model is. */
export const MAX_PDF_BYTES = 50 * 1024 * 1024;

/** A PDF starts with its header (ISO 32000-1 §7.5.2); some programs put a byte order mark or an empty line before it. */
export const pdfBytesOk = (bytes: Buffer): boolean => /^(\xef\xbb\xbf)?\s*%PDF-\d/.test(bytes.toString('latin1', 0, 64));

/** The file as a PDF when its bytes are one's; a renamed file of another kind is refused. */
export function asPdf(inside: string, bytes: Buffer): { path: string; bytes: Buffer } {
  if (!pdfBytesOk(bytes)) throw new FileError(`${inside} is not really a PDF, or it is damaged.`);
  return { path: inside, bytes };
}

/** Why the file named `inside` is not one the PDF viewer reads, by its name alone, or null. */
export const pdfNameProblem = (inside: string): string | null => (PDF_NAME.test(inside) ? null : `${inside} is not a PDF file.`);

/** A PDF file from the project folder, with readProjectFile's path rules. */
export function readProjectPdf(root: string, link: string): { path: string; bytes: Buffer } {
  const { real, inside } = resolveInside(root, link);
  const problem = pdfNameProblem(inside);
  if (problem) throw new FileError(problem);
  const size = fs.statSync(real).size;
  if (size > MAX_PDF_BYTES) throw new FileError(`${inside} is too large to show (${(size / 1048576).toFixed(1)} MB; the limit is ${MAX_PDF_BYTES / 1048576} MB).`);
  return asPdf(inside, fs.readFileSync(real));
}

/** A handoff must be fresh, so an old file can't stand in for one (clear_self, docs/steps/clear-and-compact.md). */
export const HANDOFF_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * Why `file` can't serve as a session's handoff before it clears itself, or null if it can: the file
 * viewer's rules (inside the project folder, no way out through `..` or links), not empty, changed
 * within the last hour.
 */
export function handoffProblem(root: string, file: string, now = Date.now()): string | null {
  let found: ProjectFile;
  try {
    found = readProjectFile(root, file);
  } catch (e) {
    if (e instanceof FileError) return `The handoff file can't be used: ${e.message}`;
    throw e;
  }
  if (!found.content.trim()) return `The handoff file ${found.path} is empty; write the handoff first.`;
  const age = now - fs.statSync(path.join(fs.realpathSync(root), found.path)).mtimeMs;
  if (age > HANDOFF_MAX_AGE_MS) {
    return `The handoff file ${found.path} was last changed ${Math.round(age / 60000)} minutes ago; write the handoff first (it must be changed within the last hour).`;
  }
  return null;
}
