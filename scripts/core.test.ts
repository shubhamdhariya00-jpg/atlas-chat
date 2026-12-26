import assert from "node:assert/strict";
import { test } from "node:test";
import { chunkSections, fileType, validateBytes } from "../lib/extract";
import { makeInput, tokens } from "../lib/model";
import { searchTerms } from "../lib/retrieval";
import { enforceOrigin, paginate, readJson } from "../lib/http";

test("chunking preserves headings, Unicode, overlaps and final text", () => {
  const text = "🌿 Sample content repeating in one section. ".repeat(150) + "end-of-section";
  const chunks = chunkSections([{ location: "Page 3", body: text }]);
  assert.ok(chunks.length > 2);
  assert.ok(chunks.every(chunk => chunk.location === "Page 3" && chunk.body.length <= 1700));
  assert.ok(chunks.every(chunk => !/[\uD800-\uDFFF]/u.test(chunk.body)));
  assert.ok(chunks.at(-1)?.body.endsWith("end-of-section"));
});

test("upload signature and text validation", () => {
  assert.equal(fileType("Project.MD"), "md");
  assert.throws(() => fileType("project.exe"), /Choose a PDF/);
  assert.throws(() => validateBytes("pdf", Buffer.from("plain text")), /valid PDF/);
  assert.throws(() => validateBytes("txt", Buffer.from([0xff])), /UTF-8/);
  assert.doesNotThrow(() => validateBytes("txt", Buffer.from("नमस्ते")));
});

test("search query allows words and numbers without tsquery syntax", () => {
  assert.deepEqual(searchTerms("What's the Project Aurora budget? [+ !] AurorA / 2027"), ["project", "aurora", "budget", "2027"]);
});

test("reply context retains the latest turn and bounds long history", () => {
  const history = Array.from({ length: 40 }, () => ({ role: "user" as const, content: "Explain the example. ".repeat(300) }));
  history.push({ role: "user", content: "Give me the conclusion." });
  const context = makeInput(history, [], true, "Use bullets.");
  assert.match(context.instructions, /Use bullets/);
  assert.match(context.input.at(-1)?.content || "", /Give me the conclusion/);
  assert.ok(context.input.reduce((count, item) => count + tokens(item.content), tokens(context.instructions)) < 15000);
});

test("cursor paging preserves database time precision", () => {
  const items = [{ id: "test-a", updated_at: "2026-12-22 12:00:00.123456+00" }, { id: "test-b", updated_at: "2026-12-22 12:00:00.123455+00" }];
  assert.equal(paginate(items, 1).next, "2026-12-22 12:00:00.123456+00~test-a");
});

test("request guards reject cross-origin writes and oversized JSON", async () => {
  assert.throws(() => enforceOrigin(new Request("http://localhost/api/chat", { method: "POST", headers: { origin: "http://other.test" } })), /different site/);
  await assert.rejects(readJson(new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ text: "x".repeat(101_000) }) })), /too large/);
});
