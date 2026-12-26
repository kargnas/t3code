// oxlint-disable effecttsgo/node-builtin-import -- O_NOFOLLOW, O_NONBLOCK and link(2) are needed for safe, exclusive file installation.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  referencedReply,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";
import type { BotChange, BotDocument, BotSyncSkippedFile } from "@t3tools/contracts/botSync";
import type {
  OrchestrationMessageContext,
  ResponseContextRecord,
} from "@t3tools/contracts/composerContext";

export const digest = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

const MAX_BYTES = 2 * 1024 * 1024;
const CONFLICT_SUFFIX = /\.conflict-[a-f0-9]{64}\.txt$/;

/** High-confidence credential literals blocked across every synced file and message. */
const hardSecret =
  /-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:sk-[\w-]{12,}|gh[pousr]_[\w]{12,}|github_pat_\w+|AKIA[A-Z0-9]{16}|xox[baprs]-[\w-]+)|\{\{(?:SECRET|PASSWORD)_/i;
const bearer = /\bBearer\s+\S{8,}/i;
const bearerTemplate =
  /`Bearer[ \t]+\$\{\s*[a-z_$][\w$]*(?:\.[a-z_$][\w$]*)*(?:\(\s*(?:[a-z_$][\w$.]*\s*)?\))?\s*\}`/gi;

/** Broader key/value secret pattern applied to prose docs and conversation messages. */
const proseSecret =
  /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|authorization|cookie|token)["']?\s*[:=]/i;

export const sensitive = (text: string) =>
  hardSecret.test(text) || bearer.test(text) || proseSecret.test(text);

const sensitiveReply = ({ citation }: ResponseContextRecord) =>
  sensitive(`${citation.prefix}${citation.text}${citation.suffix}`);

/**
 * What a peer gets of a message, or null when its own words hold a secret. A quote that holds one
 * goes, together with its opening in the text's reference, and the message stays.
 */
export function sendableMessage(message: {
  readonly text: string;
  readonly context?: OrchestrationMessageContext | undefined;
}): { readonly text: string; readonly reply?: ResponseContextRecord } | null {
  const reply = referencedReply(message.text, message.context?.records ?? []);
  if (!sensitive(message.text) && (reply === undefined || !sensitiveReply(reply))) {
    return { text: message.text, ...(reply === undefined ? {} : { reply }) };
  }
  if (reply === undefined) return null;
  const text = replaceComposerContextReferences(message.text, (reference) =>
    reference.contextId === reply.contextId ? "" : reference.source,
  ).trimStart();
  return text === "" || sensitive(text) ? null : { text };
}

const CODE_OR_CONFIG_EXT = /\.(?:json|jsonc|yml|yaml|mjs|js|cjs|ts|mts|sh)$/i;
const SCRIPT_EXT = /\.(?:sh|mjs|js|cjs|ts|mts)$/i;
const PROSE_EXT = /\.(?:txt|md|markdown|csv|tsv|rst)$/i;
const ALLOWED_EXT = /\.(?:txt|md|markdown|csv|tsv|rst|json|jsonc|yml|yaml|mjs|js|cjs|ts|mts|sh)$/i;
const ROOT_DOTFILES = new Set([".gitignore", ".env.example"]);
const WORKSPACE_STATE_DOTFILES = new Set([".rules.json", ".send-guard.json"]);
/** The bot keeps its notes on a repository in `memory/projects/<owner>/<repository>/`. */
const REPOSITORY_OWNER_MEMORY = /^memory\/projects\/[^/]+$/;

/** Directories whose contents stay strictly local (git metadata, deps, rolling backups, task scratch). */
const SKIPPED_DIRS = new Set([".git", "node_modules", ".DS_Store", "tmp"]);
const SKIPPED_REL_PREFIXES = ["workspace/backup", ".agents/ai-tasks"];

/** Filenames that stay machine-local or are synced through dedicated handlers (SQLite). */
const SKIPPED_FILE_PATTERNS = [
  /^\.env(?!\.example$)/i,
  /\.sqlite(?:-(?:wal|shm|journal))?$/i,
  /\.db(?:-(?:wal|shm|journal))?$/i,
  /\.bak$/i,
  /^\.DS_Store$/,
  /^\.sync-/,
];

const PRIVATE_SEGMENT =
  /(?:^secret|credential|password|passwd|private[-_ ]?key|cookie|^keys?$|^cache$|^logs?$)/i;

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

function validSegment(
  part: string,
  depth: number,
  parentRel: string,
  isDirectory: boolean,
): boolean {
  if (!part || part === "." || part === ".." || /[ .]$/.test(part)) return false;
  if (WINDOWS_RESERVED.test(part) || SKIPPED_DIRS.has(part)) return false;
  let name = part;
  if (part.startsWith(".")) {
    if (depth === 0 && (part === ".claude" || ROOT_DOTFILES.has(part))) return true;
    if (parentRel === "workspace/state" && WORKSPACE_STATE_DOTFILES.has(part)) return true;
    if (!isDirectory || !REPOSITORY_OWNER_MEMORY.test(parentRel)) return false;
    name = part.slice(1);
  }
  if (!/^[\p{L}\p{M}\p{N}_-][\p{L}\p{M}\p{N}_ .()-]*$/u.test(name)) return false;
  if (PRIVATE_SEGMENT.test(name)) return false;
  return true;
}

function allowed(name: string): boolean {
  if (!name || name.startsWith("/") || name.endsWith("/") || name.includes("\\")) return false;
  const parts = name.split("/");
  if (parts.length > 12) return false;
  for (let i = 0; i < parts.length; i += 1) {
    const parentRel = parts.slice(0, i).join("/");
    if (!validSegment(parts[i]!, i, parentRel, i < parts.length - 1)) return false;
  }
  if (SKIPPED_REL_PREFIXES.some((prefix) => name === prefix || name.startsWith(prefix + "/"))) {
    return false;
  }
  if (name === ".claude/settings.local.json") return false;
  if (name.startsWith("workspace/tracking/.watch")) return false;
  const last = parts.at(-1)!;
  if (CONFLICT_SUFFIX.test(last)) return false;
  if (SKIPPED_FILE_PATTERNS.some((pattern) => pattern.test(last))) return false;
  if (parts.length === 1 && ROOT_DOTFILES.has(last)) return true;
  if (
    parts.length === 3 &&
    parts[0] === "workspace" &&
    parts[1] === "state" &&
    WORKSPACE_STATE_DOTFILES.has(last)
  ) {
    return true;
  }
  return ALLOWED_EXT.test(last);
}

function isProseDocument(relPath: string): boolean {
  return PROSE_EXT.test(relPath) && !CODE_OR_CONFIG_EXT.test(relPath);
}

function canExecute(relPath: string): boolean {
  return SCRIPT_EXT.test(relPath);
}

type SkipReason = BotSyncSkippedFile["reason"];

function textIssue(relPath: string, text: string): SkipReason | null {
  if (Buffer.byteLength(text) > MAX_BYTES) return "too-large";
  if (!text.isWellFormed() || text.includes("\0")) return "invalid-text";
  if (hardSecret.test(text) || (isProseDocument(relPath) && proseSecret.test(text))) {
    return "secret";
  }
  if (
    bearer.test(text) &&
    (!canExecute(relPath) || bearer.test(text.replace(bearerTemplate, "")))
  ) {
    return "secret";
  }
  return null;
}

const missing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

async function readDocument(
  file: string,
  relPath: string,
): Promise<{ text: string; executable: boolean } | SkipReason> {
  const handle = await NodeFSP.open(
    file,
    NodeFSP.constants.O_RDONLY | NodeFSP.constants.O_NOFOLLOW | NodeFSP.constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1) return "unsafe-file";
    if (stat.size > MAX_BYTES) return "too-large";
    const executable = Boolean(stat.mode & 0o111);
    if (executable && !canExecute(relPath)) return "executable";
    const bytes = await handle.readFile();
    const text = bytes.toString("utf8");
    if (!Buffer.from(text).equals(bytes)) return "invalid-text";
    return textIssue(relPath, text) ?? { text, executable };
  } finally {
    await handle.close();
  }
}

export async function checkDirectory(dir: string) {
  if (
    !(await NodeFSP.lstat(dir)).isDirectory() ||
    (await NodeFSP.realpath(dir)).normalize() !== dir.normalize()
  ) {
    throw new Error("Unsafe bot directory");
  }
}

/** Whether the file exists. Fails for a link, which a write could follow out of the bot folder. */
export async function checkFile(file: string): Promise<boolean> {
  const stat = await NodeFSP.lstat(file).catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });
  if (stat !== null && (!stat.isFile() || stat.nlink !== 1)) throw new Error("Unsafe bot file");
  return stat !== null;
}

/** Replaces a file in one step, also inside a `node:sqlite` transaction, which cannot wait. */
export function writeAtomicallySync(filePath: string, contents: string, mode: number): void {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${NodeCrypto.randomUUID()}.tmp`;
  try {
    NodeFS.writeFileSync(tempPath, contents, { flag: "wx", mode, flush: true });
    NodeFS.renameSync(tempPath, filePath);
  } finally {
    NodeFS.rmSync(tempPath, { force: true });
  }
}

export async function scan(root: string) {
  await checkDirectory(root);
  const files: BotDocument[] = [];
  const blocked: string[] = [];
  const skippedFiles: BotSyncSkippedFile[] = [];

  async function visit(parts: string[]) {
    const dir = NodePath.join(root, ...parts);
    await checkDirectory(dir);
    const parentRel = parts.join("/");
    for (const entry of await NodeFSP.readdir(dir, { withFileTypes: true })) {
      const relPath = [...parts, entry.name].join("/");
      if (
        SKIPPED_REL_PREFIXES.some(
          (prefix) => relPath === prefix || relPath.startsWith(prefix + "/"),
        )
      ) {
        continue;
      }
      if (!validSegment(entry.name, parts.length, parentRel, entry.isDirectory())) {
        if (entry.isSymbolicLink()) blocked.push(digest(relPath));
        continue;
      }
      if (entry.isDirectory() && parts.length < 11) {
        await visit([...parts, entry.name]);
        continue;
      }
      if (!allowed(relPath)) {
        if (entry.isSymbolicLink()) blocked.push(digest(relPath));
        continue;
      }
      const doc = entry.isFile()
        ? await readDocument(NodePath.join(root, relPath), relPath)
        : "unsafe-file";
      if (typeof doc === "string") {
        const hash = digest(relPath);
        blocked.push(hash);
        skippedFiles.push({
          path: sensitive(relPath) ? `…${hash.slice(0, 8)}` : relPath,
          reason: doc,
        });
        continue;
      }
      files.push({
        path: relPath,
        hash: digest(doc.text),
        text: doc.text,
        ...(doc.executable ? { executable: true } : {}),
      });
    }
  }

  await visit([]);
  return { files, blocked, skippedFiles };
}

async function install(file: string, text: string, executable: boolean) {
  const temp = NodePath.join(NodePath.dirname(file), `.sync-${NodeCrypto.randomUUID()}`);
  await NodeFSP.writeFile(temp, text, { flag: "wx", mode: executable ? 0o700 : 0o600 });
  try {
    await NodeFSP.link(temp, file);
  } finally {
    await NodeFSP.unlink(temp);
  }
}

export async function apply(root: string, dir: string, changes: readonly BotChange[]) {
  for (const { path, expected, text, executable } of changes) {
    const conflict = CONFLICT_SUFFIX.test(path);
    const basePath = conflict ? path.replace(CONFLICT_SUFFIX, "") : path;
    if (
      !allowed(basePath) ||
      (text !== null && textIssue(basePath, text) !== null) ||
      (executable === true && !canExecute(basePath)) ||
      (conflict &&
        (text === null || expected !== null || !path.endsWith(`.conflict-${digest(text)}.txt`)))
    ) {
      throw new Error("Invalid bot document");
    }
    await checkDirectory(root);
    const target = NodePath.join(root, path);
    let parent = root;
    for (const part of path.split("/").slice(0, -1)) {
      parent = NodePath.join(parent, part);
      await NodeFSP.mkdir(parent, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      await checkDirectory(parent);
    }
    const current = await readDocument(target, basePath).catch((error: unknown) => {
      if (!missing(error)) throw error;
      return null;
    });
    const wantExec = executable === true;
    if (typeof current === "string") throw new Error("Bot document changed during transfer");
    if (current !== null && current.text === text && current.executable === wantExec) {
      continue;
    }
    if (current === null && text === null) continue;
    if ((current === null ? null : digest(current.text)) !== expected) {
      throw new Error("Bot document changed during transfer");
    }
    if (current !== null) {
      const backups = backupsDirectory(dir);
      await NodeFSP.mkdir(backups, { recursive: true, mode: 0o700 });
      const backup = NodePath.join(backups, `${digest(path)}-${NodeCrypto.randomUUID()}.bak`);
      await checkDirectory(backups);
      await checkDirectory(parent);
      await NodeFSP.rename(target, backup);
      const backedUp = await readDocument(backup, basePath);
      if (typeof backedUp === "string" || backedUp.text !== current.text) {
        await NodeFSP.link(backup, target);
        await NodeFSP.unlink(backup);
        throw new Error("Concurrent bot edit");
      }
    }
    if (text !== null) await install(target, text, wantExec);
  }
}

export const backupsDirectory = (stateDir: string) => NodePath.join(stateDir, "bot-backups");

const BACKUP_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
// `<sha256 of the file's path>-<uuid>`: `.bak` for a document, `.sqlite` for the database.
const BACKUP_NAME =
  /^(?:diverged-)?([0-9a-f]{64})-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:bak|sqlite)$/;

/** Backups made more than seven days before `now`, without the newest backup of each file. */
export function expiredBackups(
  backups: ReadonlyArray<{ readonly name: string; readonly madeAt: number }>,
  now: number,
): string[] {
  const byFile = Map.groupBy(backups, (backup) => BACKUP_NAME.exec(backup.name)?.[1]);
  byFile.delete(undefined);
  return [...byFile.values()].flatMap((ofFile) =>
    ofFile
      .toSorted((a, b) => a.madeAt - b.madeAt || (a.name < b.name ? -1 : 1))
      .slice(0, -1)
      .filter((backup) => backup.madeAt < now - BACKUP_RETENTION_MS)
      .map((backup) => backup.name),
  );
}

/** Deletes the expired backups of `stateDir`. A delete that fails is left for the next call. */
export async function pruneBackups(stateDir: string, now: number): Promise<void> {
  const dir = backupsDirectory(stateDir);
  const safe = await checkDirectory(dir).then(
    () => true,
    () => false,
  );
  if (!safe) return;
  const backups: Array<{ readonly name: string; readonly madeAt: number }> = [];
  for (const name of await NodeFSP.readdir(dir).catch(() => [])) {
    const stat = await NodeFSP.lstat(NodePath.join(dir, name)).catch(() => null);
    // A document's backup is the renamed document, so only ctime tells when the backup was made.
    if (stat?.isFile()) backups.push({ name, madeAt: stat.ctimeMs });
  }
  for (const name of expiredBackups(backups, now)) {
    await NodeFSP.unlink(NodePath.join(dir, name)).catch(() => undefined);
  }
}

const Base = Schema.Array(Schema.Tuple([Schema.String, Schema.String]));
const decodeBase = Schema.decodeSync(Schema.fromJsonString(Base));

export async function loadBase(file: string) {
  try {
    return new Map(decodeBase(await NodeFSP.readFile(file, "utf8")));
  } catch (error) {
    if (!missing(error)) throw error;
    return new Map<string, string>();
  }
}

export async function saveBase(file: string, base: Map<string, string>) {
  const saved = await loadBase(file);
  if (saved.size === base.size && [...base].every(([path, hash]) => saved.get(path) === hash)) {
    return;
  }
  const tmp = `${file}.${NodeCrypto.randomUUID()}`;
  await NodeFSP.writeFile(tmp, JSON.stringify([...base]), { mode: 0o600, flag: "wx" });
  await NodeFSP.rename(tmp, file);
}

/** The hash that both machines have for each path, or the last common one where they differ now. */
export function commonBase(
  base: ReadonlyMap<string, string>,
  local: ReadonlyMap<string, string>,
  remote: ReadonlyMap<string, string>,
) {
  const next = new Map<string, string>();
  for (const path of new Set([...base.keys(), ...local.keys()])) {
    const hash = local.get(path) === remote.get(path) ? local.get(path) : base.get(path);
    if (hash !== undefined) next.set(path, hash);
  }
  return next;
}

export type ReconcileMode = "three-way" | "prefer-local" | "prefer-remote";

export function reconcile(
  local: readonly BotDocument[],
  remote: readonly BotDocument[],
  base: Map<string, string>,
  blocked: Set<string>,
  mode: ReconcileMode = "three-way",
  /** Whose version of a file that both changed stays in place. */
  keep: "local" | "remote" = "remote",
) {
  const here = new Map(local.map((doc) => [doc.path, doc]));
  const there = new Map(remote.map((doc) => [doc.path, doc]));
  const pull: BotChange[] = [];
  const push: BotChange[] = [];
  let isComplete = true;
  const next = new Map<string, string>();
  const paths = new Set([...here.keys(), ...there.keys(), ...base.keys()]);
  if (new Set([...paths].map((path) => path.normalize().toLowerCase())).size !== paths.size) {
    throw new Error("Ambiguous bot document names");
  }
  for (const path of paths) {
    const l = here.get(path);
    const r = there.get(path);
    const previous = base.get(path);
    const parts = path.split("/");
    if (parts.some((_, i) => blocked.has(digest(parts.slice(0, i + 1).join("/"))))) {
      if (previous) next.set(path, previous);
      continue;
    }
    if (l?.hash === r?.hash && Boolean(l?.executable) === Boolean(r?.executable)) {
      if (l) next.set(path, l.hash);
      continue;
    }
    if (mode === "prefer-local") {
      push.push({
        path,
        expected: r?.hash ?? null,
        text: l?.text ?? null,
        ...(l?.executable ? { executable: true } : {}),
      });
      if (l) next.set(path, l.hash);
      continue;
    }
    // The peer leaves out the texts that this machine has, and those that are too much for one answer.
    const remoteText = r && r.hash === l?.hash ? l.text : r?.text;
    if (r && remoteText === undefined) {
      isComplete = false;
      if (previous) next.set(path, previous);
      continue;
    }
    if (r && digest(remoteText!) !== r.hash) throw new Error("Incomplete document transfer");
    if (mode === "prefer-remote") {
      pull.push({
        path,
        expected: l?.hash ?? null,
        text: remoteText ?? null,
        ...(r?.executable ? { executable: true } : {}),
      });
      if (r) next.set(path, r.hash);
      continue;
    }
    const isSameText = l?.hash === r?.hash;
    const bothChanged = l && r && !isSameText && l.hash !== previous && r.hash !== previous;
    if (bothChanged && isProseDocument(path)) {
      const lost = keep === "local" ? r : l;
      const copy: BotChange = {
        path: `${path}.conflict-${lost.hash}.txt`,
        expected: null,
        text: lost.text!,
      };
      push.push(copy);
      pull.push(copy);
    }
    // Nothing tells which machine changed the permission of a file, so it follows `keep` as well.
    const localStays =
      isSameText || bothChanged
        ? keep === "local"
        : r?.hash === previous || (!r && l?.hash !== previous);
    if (localStays) {
      push.push({
        path,
        expected: r?.hash ?? null,
        text: l?.text ?? null,
        ...(l?.executable ? { executable: true } : {}),
      });
      if (l) next.set(path, l.hash);
    } else {
      pull.push({
        path,
        expected: l?.hash ?? null,
        text: remoteText ?? null,
        ...(r?.executable ? { executable: true } : {}),
      });
      if (r) next.set(path, r.hash);
    }
  }
  return { pull, push, next, isComplete };
}
