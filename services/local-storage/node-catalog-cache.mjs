import { watch } from "node:fs";
import { open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, dirname } from "node:path";

/** One materialized snapshot per source. Hash source bytes (including WAL) rather
 * than trusting timestamps, which Windows may defer until the writer closes.
 * Streaming avoids retaining another database-sized buffer or an SQLite handle
 * that would prevent replacing the source file on Windows.
 * Historical project snapshots are kept separately in immutable application storage.
 */
export function catalogSnapshotCache(path, readSnapshot) {
  let cached, revision, pending, watcher, timer;
  async function digest(file, optional = false) {
    const hash = createHash("sha256");
    let handle;
    try {
      handle = await open(file, "r");
      const buffer = Buffer.allocUnsafe(1024 * 1024);
      let bytesRead;
      do {
        ({ bytesRead } = await handle.read(buffer));
        if (bytesRead) hash.update(buffer.subarray(0, bytesRead));
      } while (bytesRead);
      return hash.digest("hex");
    } catch (error) {
      if (optional && error.code === "ENOENT") return "absent";
      throw error;
    } finally {
      await handle?.close();
    }
  }
  async function marker() {
    return (await Promise.all([digest(path), digest(path + "-wal", true)])).join(":");
  }
  async function refresh() {
    for (let attempt = 0; attempt < 2; attempt++) {
      const before = await marker();
      if (cached && before === revision) return cached;
      // Never serve the previous revision if rebuilding the changed source fails.
      cached = undefined;
      const snapshot = readSnapshot(path);
      if (await marker() === before) {
        cached = snapshot;
        revision = before;
        return snapshot;
      }
    }
    throw Error("Каталог изменился во время подготовки снимка. Повторите запрос.");
  }
  function current() {
    if (!pending) pending = refresh().finally(() => { pending = undefined; });
    return pending;
  }
  return {
    current,
    // Prepare updates outside project creation. Every request still checks the
    // SQLite revision, so missed/coalesced filesystem notifications are harmless.
    watch() {
      if (watcher) return;
      const name = basename(path);
      watcher = watch(dirname(path), { persistent: false }, (_event, file) => {
        if (file && ![name, name + "-wal", name + "-journal"].includes(String(file))) return;
        clearTimeout(timer);
        timer = setTimeout(() => { void current().catch(() => { /* Requests report source errors. */ }); }, 500);
        timer.unref();
      });
      watcher.on("error", () => { watcher?.close(); watcher = undefined; });
    },
    close() {
      clearTimeout(timer);
      watcher?.close(); watcher = undefined;
      cached = undefined;
    }
  };
}
