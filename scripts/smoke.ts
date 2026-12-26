import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, devices } from "playwright";

const temp = await mkdtemp(join(tmpdir(), "atlas-smoke-"));
const port = process.env.ATLAS_TEST_PORT || "3100";
const baseURL = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", port], {
  env: { ...process.env, ATLAS_MODE: "demo", ATLAS_DATA_DIR: temp, NEXT_TELEMETRY_DISABLED: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout?.on("data", chunk => { logs += chunk.toString(); });
server.stderr?.on("data", chunk => { logs += chunk.toString(); });
let browser;
try {
  let ready = false;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await fetch(baseURL).then(response => response.ok).catch(() => false)) { ready = true; break; }
    if (server.exitCode !== null) break;
    await delay(400);
  }
  assert.ok(ready, "App server did not start.");
  browser = await chromium.launch({
    headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const desktop = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  const page = await desktop.newPage();
  page.on("pageerror", error => console.error("Browser error:", error.message));
  if (process.env.ATLAS_TEST_DEBUG) {
    page.on("console", message => console.log("Browser:", message.text()));
    page.on("requestfailed", failed => console.log("Failed request:", failed.url(), failed.failure()));
    page.on("response", response => console.log("HTTP:", response.status(), response.url()));
  }
  const landing = await page.goto("/");
  if (process.env.ATLAS_TEST_DEBUG) console.log("Landing", landing?.status(), await page.title(), await page.url());
  await page.getByRole("heading", { name: "What’s on your mind?" }).waitFor();
  if (process.env.ATLAS_DESKTOP_SCREENSHOT) await page.screenshot({ path: process.env.ATLAS_DESKTOP_SCREENSHOT });
  await page.getByRole("button", { name: "Explore my documents" }).click();
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByRole("button", { name: "Stop reply" }).waitFor({ state: "hidden" });
  await page.getByText("25 participants", { exact: false }).first().waitFor();
  await page.locator(".citation-link").first().click();
  await page.getByRole("dialog", { name: "Project Aurora brief.txt" }).waitFor();
  await page.getByRole("dialog").getByText("May 18", { exact: false }).waitFor();
  await page.getByRole("button", { name: "Close", exact: true }).click();

  // Interrupt a response and retry with the saved thread.
  await page.getByRole("textbox", { name: "Message Atlas" }).fill("What does the Project Aurora team own?");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("What does the Project Aurora team own?", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "Stop reply" }).click();
  await page.getByText("Reply stopped", { exact: true }).waitFor();
  await delay(500);
  await page.getByRole("button", { name: "Regenerate reply" }).last().click();
  await page.getByRole("button", { name: "Stop reply" }).waitFor({ state: "hidden" });
  assert.ok(await page.locator(".message.assistant .markdown").count() >= 2);

  await page.getByRole("button", { name: "Edit message" }).last().click();
  await page.getByRole("textbox", { name: "Message Atlas" }).fill("What are the Aurora onboarding targets?");
  await page.getByRole("button", { name: "Resend edited message" }).click();
  await page.getByRole("button", { name: "Stop reply" }).waitFor({ state: "hidden" });
  await page.locator(".message.user").last().getByRole("button", { name: "View message versions" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "What does the Project Aurora team own?" }).click();
  await page.getByText("What does the Project Aurora team own?", { exact: true }).first().waitFor();
  const meta = await desktop.request.get("/api/session").then(response => response.json());
  const workspace = meta.workspaces[0].id;
  const headers = { "x-atlas-workspace": workspace };
  const chat = (await desktop.request.get("/api/conversations", { headers }).then(response => response.json())).items[0];
  await page.reload();
  await page.getByRole("button", { name: chat.title, exact: true }).click();
  await page.getByText("What does the Project Aurora team own?", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "Search chats" }).click();
  await page.getByRole("textbox", { name: "Search titles and messages" }).fill("onboarding targets");
  await page.getByRole("dialog").getByRole("button", { name: chat.title }).waitFor();
  await page.getByRole("button", { name: "Close", exact: true }).click();

  await page.getByRole("button", { name: "Knowledge library" }).click();
  const files = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload files" }).click();
  await (await files).setFiles({ name: "Orchard notes.md", mimeType: "text/markdown", buffer: Buffer.from(
    "# Orchid policy\nThe orchard allocation for midnight orchids is 47 crates. Contact Rowan to request extra pots.",
  ) });
  const document = page.locator(".document-row").filter({ hasText: "Orchard notes.md" });
  await document.getByText("Ready", { exact: true }).waitFor({ timeout: 25_000 });
  const docs = await desktop.request.get("/api/documents", { headers }).then(response => response.json());
  const doc = docs.items.find((item: { name: string }) => item.name === "Orchard notes.md");
  assert.equal(doc.chunks, 1);
  const duplicate = await desktop.request.post("/api/documents?name=Orchard%20notes.md", {
    headers, data: Buffer.from("# Orchid policy\nThe orchard allocation for midnight orchids is 47 crates. Contact Rowan to request extra pots."),
  });
  assert.equal((await duplicate.json()).duplicate, true);
  await page.getByRole("textbox", { name: "Search document contents" }).fill("midnight orchids");
  await page.getByText("47 crates", { exact: false }).waitFor();
  const sources = await desktop.request.get("/api/documents/search?q=midnight%20orchids", { headers }).then(response => response.json());
  assert.equal(sources[0].location, "Orchid policy");

  const mobile = await browser.newContext({ ...devices["iPhone 13"], baseURL });
  const handset = await mobile.newPage();
  await handset.goto("/");
  await handset.getByRole("heading", { name: "What’s on your mind?" }).waitFor();
  const overflow = await handset.evaluate(() => window.document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(overflow, false);
  if (process.env.ATLAS_MOBILE_SCREENSHOT) await handset.screenshot({ path: process.env.ATLAS_MOBILE_SCREENSHOT });
  await handset.getByRole("button", { name: "Open navigation" }).click();
  await handset.getByRole("button", { name: "Knowledge library" }).click();
  await handset.getByRole("heading", { name: "Knowledge library" }).waitFor();
  assert.equal((await mobile.request.get(`/api/citations/${sources[0].id}`)).status(), 404);
  assert.equal((await mobile.request.get("/api/documents", { headers })).status(), 404);
  assert.equal((await mobile.request.get(`/api/conversations/${chat.id}`)).status(), 404);

  const answer = await desktop.request.post("/api/chat", {
    headers, data: { text: "What is the Jupiter launch window?", library: true, documentIds: [doc.id] },
  }).then(response => response.text());
  assert.match(answer, /matching|couldn’t|couldn/);

  const version = await desktop.request.post(`/api/documents/${doc.id}/versions?name=Orchard%20notes.md`, {
    headers, data: Buffer.from("# Orchid policy\nThe orchard allocation for midnight orchids is 69 crates."),
  });
  assert.equal(version.status(), 202);
  let newContent = false;
  for (let i = 0; i < 30; i += 1) {
    const results = await desktop.request.get("/api/documents/search?q=midnight%20orchids", { headers }).then(response => response.json());
    if (results[0]?.body.includes("69 crates")) {
      assert.ok(results.every((result: { body: string }) => !result.body.includes("47 crates")));
      newContent = true;
      break;
    }
    await delay(300);
    await desktop.request.get("/api/documents", { headers });
  }
  assert.ok(newContent, "A new document version became searchable.");
  assert.equal((await desktop.request.delete(`/api/documents/${doc.id}`, { headers })).status(), 200);
  assert.equal((await desktop.request.get(`/api/citations/${sources[0].id}`, { headers })).status(), 404);
  const remaining = await desktop.request.get("/api/documents/search?q=midnight%20orchids", { headers }).then(response => response.json());
  assert.equal(remaining.length, 0);

  console.log("Passed desktop and mobile smoke checks: streaming, stop, regenerate, edit branches, reload, chat search, upload, citations, insufficient evidence, deduplication, versioning, deletion, and workspace isolation.");
} catch (error) {
  console.error(logs.slice(-10000));
  throw error;
} finally {
  await browser?.close();
  if (server.exitCode === null && server.signalCode === null) {
    const stopped = new Promise<void>(resolve => { server.once("exit", () => resolve()); });
    server.kill();
    await stopped;
  }
  await rm(temp, { recursive: true, force: true });
}
