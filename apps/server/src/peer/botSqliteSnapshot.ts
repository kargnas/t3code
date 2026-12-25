// oxlint-disable effecttsgo/node-builtin-import -- node:sqlite online backup API and gzip are required for safe WAL SQLite snapshots.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeZlib from "node:zlib";

import { backupsDirectory, checkDirectory, digest } from "./botDocuments.ts";
import { BOT_SQLITE_PATH, type BotSqliteSnapshot } from "@t3tools/contracts/botSync";

const MAX_SQLITE_RAW_BYTES = 32 * 1024 * 1024;
const MAX_SQLITE_GZIP_BYTES = 4 * 1024 * 1024;
const TEMP_PREFIXES = [".bot-sqlite-snap-", ".bot-sqlite-recv-"] as const;
const STALE_TEMP_MS = 60 * 60 * 1000;

const missing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const tempFile = (stateDir: string, prefix: (typeof TEMP_PREFIXES)[number]) =>
  NodePath.join(stateDir, `${prefix}${NodeCrypto.randomUUID()}.sqlite`);

// A read-only open of a WAL-mode copy creates `-wal` and `-shm`, and SQLite keeps them on close.
const removeTempFile = (file: string) =>
  Promise.allSettled(
    ["", "-wal", "-shm"].map((suffix) => NodeFSP.rm(`${file}${suffix}`, { force: true })),
  );

/**
 * Removes the temp files a stopped server left in `stateDir`. A snapshot or a restore ends
 * within seconds, so a file modified within the last hour is left to the call that may own it.
 */
export async function removeStaleTempFiles(stateDir: string, now: number): Promise<void> {
  for (const name of await NodeFSP.readdir(stateDir).catch(() => [])) {
    if (!TEMP_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
    const file = NodePath.join(stateDir, name);
    const stat = await NodeFSP.lstat(file).catch(() => null);
    if (stat !== null && stat.mtimeMs < now - STALE_TEMP_MS) {
      await NodeFSP.unlink(file).catch(() => undefined);
    }
  }
}

function sha256Buffer(buffer: Buffer): string {
  return NodeCrypto.createHash("sha256").update(buffer).digest("hex");
}

function verifySqliteIntegrity(filePath: string): void {
  const db = new NodeSqlite.DatabaseSync(filePath, { readOnly: true });
  try {
    const rows = db.prepare("PRAGMA integrity_check").all() as ReadonlyArray<{
      readonly integrity_check?: unknown;
    }>;
    if (rows.length !== 1 || rows[0]?.integrity_check !== "ok") {
      throw new Error("SQLite integrity check failed");
    }
  } finally {
    db.close();
  }
}

async function resolveSafeSqlitePath(root: string, createParent: boolean): Promise<string | null> {
  await checkDirectory(root);
  const workspaceDir = NodePath.join(root, "workspace");
  if (createParent) {
    await NodeFSP.mkdir(workspaceDir, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    await checkDirectory(workspaceDir);
  } else {
    const exists = await NodeFSP.lstat(workspaceDir)
      .then((stat) => stat.isDirectory())
      .catch((error: unknown) => {
        if (missing(error)) return false;
        throw error;
      });
    if (!exists) return null;
    await checkDirectory(workspaceDir);
  }
  return NodePath.join(workspaceDir, "bot.sqlite");
}

/**
 * Takes a consistent online `.backup` snapshot of `workspace/bot.sqlite` (safe in WAL mode).
 * Returns null when `workspace/bot.sqlite` does not exist.
 */
export async function snapshotSqlite(
  root: string,
  stateDir: string,
  options?: { readonly includePayload?: boolean },
): Promise<BotSqliteSnapshot | null> {
  const target = await resolveSafeSqlitePath(root, false);
  if (target === null) return null;

  const stat = await NodeFSP.lstat(target).catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });
  if (stat === null) return null;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    throw new Error("Unsafe bot SQLite file");
  }

  await NodeFSP.mkdir(stateDir, { recursive: true, mode: 0o700 });
  const tempSnap = tempFile(stateDir, ".bot-sqlite-snap-");
  try {
    const sourceDb = new NodeSqlite.DatabaseSync(target, { readOnly: true });
    try {
      sourceDb.exec("PRAGMA busy_timeout = 5000;");
      await NodeSqlite.backup(sourceDb, tempSnap);
    } finally {
      sourceDb.close();
    }
    verifySqliteIntegrity(tempSnap);
    const raw = await NodeFSP.readFile(tempSnap);
    if (raw.byteLength > MAX_SQLITE_RAW_BYTES) {
      throw new Error("Bot SQLite snapshot exceeds size limit");
    }
    const hash = sha256Buffer(raw);
    if (options?.includePayload === false) {
      return {
        path: BOT_SQLITE_PATH,
        hash,
        byteLength: raw.byteLength,
      };
    }
    const gzipped = NodeZlib.gzipSync(raw);
    if (gzipped.byteLength > MAX_SQLITE_GZIP_BYTES) {
      throw new Error("Compressed bot SQLite snapshot exceeds transfer budget");
    }
    return {
      path: BOT_SQLITE_PATH,
      hash,
      byteLength: raw.byteLength,
      gzipBase64: gzipped.toString("base64"),
    };
  } finally {
    await removeTempFile(tempSnap);
  }
}

/**
 * Restores a verified SQLite online backup snapshot into `workspace/bot.sqlite`,
 * backing up any existing database via SQLite online backup first.
 */
export async function restoreSqliteSnapshot(
  root: string,
  stateDir: string,
  snapshot: BotSqliteSnapshot,
  options?: {
    readonly expectedHash?: string | null | undefined;
    readonly backupPrefix?: string;
  },
): Promise<{ readonly applied: boolean; readonly backupPath: string | null }> {
  if (snapshot.path !== BOT_SQLITE_PATH || snapshot.gzipBase64 === undefined) {
    throw new Error("Incomplete bot SQLite snapshot");
  }
  const compressed = Buffer.from(snapshot.gzipBase64, "base64");
  if (compressed.byteLength > MAX_SQLITE_GZIP_BYTES) {
    throw new Error("Compressed bot SQLite snapshot exceeds transfer budget");
  }
  const raw = NodeZlib.gunzipSync(compressed, { maxOutputLength: MAX_SQLITE_RAW_BYTES });
  if (raw.byteLength !== snapshot.byteLength || sha256Buffer(raw) !== snapshot.hash) {
    throw new Error("Bot SQLite snapshot hash mismatch");
  }

  await NodeFSP.mkdir(stateDir, { recursive: true, mode: 0o700 });
  const incomingFile = tempFile(stateDir, ".bot-sqlite-recv-");
  try {
    await NodeFSP.writeFile(incomingFile, raw, { flag: "wx", mode: 0o600 });
    verifySqliteIntegrity(incomingFile);
    const target = (await resolveSafeSqlitePath(root, true))!;

    const existingStat = await NodeFSP.lstat(target).catch((error: unknown) => {
      if (missing(error)) return null;
      throw error;
    });
    if (
      existingStat !== null &&
      (!existingStat.isFile() || existingStat.isSymbolicLink() || existingStat.nlink !== 1)
    ) {
      throw new Error("Unsafe target bot SQLite file");
    }

    if (existingStat !== null) {
      const current = await snapshotSqlite(root, stateDir, { includePayload: false });
      if (current?.hash === snapshot.hash) {
        return { applied: false, backupPath: null };
      }
      if (options?.expectedHash !== undefined && (current?.hash ?? null) !== options.expectedHash) {
        throw new Error("Bot SQLite changed during transfer");
      }
    } else if (options?.expectedHash !== undefined && options.expectedHash !== null) {
      throw new Error("Bot SQLite changed during transfer");
    }

    let backupPath: string | null = null;
    if (existingStat !== null) {
      const backups = backupsDirectory(stateDir);
      await NodeFSP.mkdir(backups, { recursive: true, mode: 0o700 });
      await checkDirectory(backups);
      const prefix = options?.backupPrefix ? `${options.backupPrefix}-` : "";
      backupPath = NodePath.join(
        backups,
        `${prefix}${digest(BOT_SQLITE_PATH)}-${NodeCrypto.randomUUID()}.sqlite`,
      );
      const currentDb = new NodeSqlite.DatabaseSync(target, { readOnly: true });
      try {
        currentDb.exec("PRAGMA busy_timeout = 5000;");
        await NodeSqlite.backup(currentDb, backupPath);
      } finally {
        currentDb.close();
      }
      await NodeFSP.chmod(backupPath, 0o600).catch(() => undefined);
    }

    const incomingDb = new NodeSqlite.DatabaseSync(incomingFile, { readOnly: true });
    try {
      await NodeSqlite.backup(incomingDb, target);
    } finally {
      incomingDb.close();
    }
    await NodeFSP.chmod(target, 0o600).catch(() => undefined);
    return { applied: true, backupPath };
  } finally {
    await removeTempFile(incomingFile);
  }
}
