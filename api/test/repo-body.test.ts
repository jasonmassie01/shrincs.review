import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadRepo, loadRepoAsync } from "@shrincs/checker";
import { findingContentHash } from "../src/autoreview.ts";
import { corpus } from "../src/mcp/corpus.ts";
import { full as fullView } from "../src/mcp/views.ts";
import { extractBodyFromMarkdown, readRecordBody, stripApiRecordBody } from "../src/repo-body.ts";
import { importRepo } from "../src/tasks.ts";
import { makeEnv } from "./helpers.ts";

const tmp = mkdtempSync(join(tmpdir(), "repo-body-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("repo-body stripping and lazy disk reads", () => {
  it("extracts markdown bodies after YAML front matter for LF and CRLF inputs", () => {
    expect(extractBodyFromMarkdown("---\nid: FND-000001\n---\nHello world\nLine 2\n")).toBe("Hello world\nLine 2\n");
    expect(extractBodyFromMarkdown("---\r\nid: FND-000001\r\n---\r\nCRLF body\r\n")).toBe("CRLF body\n");
    expect(extractBodyFromMarkdown("---\nid: FND-000001\n---")).toBe("");
    expect(extractBodyFromMarkdown("no front matter")).toBe("");
  });

  it("strips bodies during loadRepo and loadRepoAsync while readRecordBody restores them from disk", async () => {
    const dir = join(tmp, "mini");
    mkdirSync(join(dir, "findings", "FND-000001"), { recursive: true });
    mkdirSync(join(dir, "graveyard"), { recursive: true });
    mkdirSync(join(dir, "tasks"), { recursive: true });
    writeFileSync(join(dir, "findings", "FND-000001", "finding.md"), "---\nid: FND-000001\ntype: finding\ntitle: Demo\n---\nFull finding body.\n");
    writeFileSync(join(dir, "graveyard", "GRV-000001.md"), "---\nid: GRV-000001\ntype: graveyard\ntitle: Dead end\n---\nDetailed graveyard body.\n");
    writeFileSync(join(dir, "tasks", "TASK-000001.md"), "---\nid: TASK-000001\ntype: task\ntitle: Task\n---\nTask body text.\n");

    const syncRepo = loadRepo(dir, undefined, undefined, stripApiRecordBody);
    const asyncRepo = await loadRepoAsync(dir, undefined, 25, stripApiRecordBody);
    for (const r of [syncRepo, asyncRepo]) {
      expect(r.findings[0]?.finding.body).toBe("");
      expect(r.graveyard[0]?.body).toBe("");
      expect(r.tasks[0]?.body).toBe("");
      expect(readRecordBody(dir, r.findings[0]!.finding)).toBe("Full finding body.\n");
      expect(readRecordBody(dir, r.graveyard[0]!)).toBe("Detailed graveyard body.\n");
      expect(readRecordBody(dir, r.tasks[0]!)).toBe("Task body text.\n");
    }

    // In-memory synthetic bodies (no disk file) are returned verbatim.
    expect(readRecordBody(dir, { path: "findings/FND-999999/finding.md", body: "synthetic body" })).toBe("synthetic body");
  });

  it("preserves findingContentHash and MCP full() body output when ctx.repo has stripped bodies", () => {
    const env = makeEnv();
    importRepo(env.ctx, "reload-stripped");
    const bundle = env.ctx.repo!.findings[0]!;
    expect(bundle.finding.body).toBe("");

    // Both 1-arg and 2-arg findingContentHash match the hash computed with the full body in memory.
    const unstrippedBody = readRecordBody(env.ctx.repoRoot, bundle.finding);
    expect(unstrippedBody.length).toBeGreaterThan(0);
    const strippedHash1 = findingContentHash(bundle);
    const strippedHash2 = findingContentHash(bundle, env.ctx.repoRoot);
    const fullHash = findingContentHash({ ...bundle, finding: { ...bundle.finding, body: unstrippedBody } });
    expect(strippedHash1).toBe(fullHash);
    expect(strippedHash2).toBe(fullHash);

    // MCP full() view lazily loads the body from disk and reports exact body_chars.
    const entry = corpus(env.ctx).entries.get(String(bundle.finding.data.id))!;
    expect(entry.text.body).toBe("");
    const view = fullView(env.ctx, entry, { boundary: "TESTBOUNDARY", full: true });
    expect(view.body_chars).toBe(unstrippedBody.length);
    expect((view.text as Record<string, { content: string }>).body?.content).toContain(unstrippedBody.slice(0, 12_000));
  });
});
