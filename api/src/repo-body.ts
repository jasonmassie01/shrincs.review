import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RecordFile } from "@shrincs/checker";

const recordRoots = new WeakMap<RecordFile<unknown>, string>();

/**
 * Strip markdown bodies from parsed records as they load so the Task API does not retain ~216 MB of raw markdown
 * (~600 MB+ JSC heap & external strings per RepoContent copy, doubled during content-sync). Records the final
 * `repoRoot` in a WeakMap so single-record callers (including 1-arg helpers like `findingContentHash(bundle)`)
 * can lazily read a stripped record's body from disk via `readRecordBody`.
 */
export function makeBodyStripper(repoRoot: string): (rec: RecordFile<unknown>) => void {
  return (rec) => {
    rec.body = "";
    if (repoRoot) recordRoots.set(rec, repoRoot);
  };
}

export function stripApiRecordBody(rec: RecordFile<unknown>): void {
  rec.body = "";
}

/** Extract the markdown body after the leading `--- ... ---` YAML front-matter fence (matches parseFrontMatter). */
export function extractBodyFromMarkdown(text: string): string {
  const normalized = text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
  if (!normalized.startsWith("---\n")) return "";
  const end = normalized.indexOf("\n---", 4);
  if (end < 0) return "";
  const afterFence = normalized.indexOf("\n", end + 1);
  return afterFence < 0 ? "" : normalized.slice(afterFence + 1);
}

/**
 * Return a record's markdown body: uses the in-memory string when already populated (e.g. synthetic test fixtures),
 * otherwise reads the file on demand from `repoRoot` (or the checkout root recorded when the record was stripped).
 */
export function readRecordBody(repoRoot: string, rec: Pick<RecordFile<unknown>, "path" | "body">): string {
  if (rec.body.length > 0) return rec.body;
  const root = repoRoot || recordRoots.get(rec as RecordFile<unknown>) || "";
  if (!root || !rec.path) return "";
  const abs = join(root, rec.path);
  if (!existsSync(abs)) return "";
  try {
    return extractBodyFromMarkdown(readFileSync(abs, "utf8"));
  } catch {
    return "";
  }
}

/**
 * Prompt Bun/JSC to collect dead generations (e.g. an evicted RepoContent + its WeakMap caches after a content-sync
 * swap or startup import) so freed pages are returned to the OS instead of stair-stepping RSS toward MemoryMax.
 */
export function releaseHeap(): void {
  const bun = (globalThis as { Bun?: { gc?: (sync?: boolean) => void } }).Bun;
  if (typeof bun?.gc === "function") bun.gc(true);
}
