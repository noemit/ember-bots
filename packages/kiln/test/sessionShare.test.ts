import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { Harness } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { AutoAcceptDoc, pendingApprovals, replyApproval, setAutoAccept } from "../src/approvals";
import { MetaDoc } from "../src/meta";
import { hearthRegistry } from "../src/registry";
import { sessionShares } from "../src/sessionShares";
import { SessionsDoc } from "../src/sessions";

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "guest-test-"));
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const storage = await openNodeSqliteStorage(join(dir, "db"));
  const harness = await Harness.open(storage, {
    models, registry: hearthRegistry(dir), env: () => new NodeExecutionEnv({ cwd: dir }),
  }, context);
  const chat = await harness.createConversation({
    ownership: { kind: "ownerless" }, agent: { model: { provider: "faux", modelId: "faux-1" } },
  }, context);
  return { faux, harness, chat, close: async () => {
    await harness.close(context);
    await rm(dir, { recursive: true, force: true });
  }};
}

test("guest restrictions override auto approval and prevent delegation", async () => {
  const { faux, harness, chat, close } = await fixture();
  try {
    await harness.commit(async tx => {
      (await tx.doc(MetaDoc, chat.id)).guestRestricted = true;
      (await tx.doc(AutoAcceptDoc, chat.id)).enabled = true;
    }, context);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("session", { action: "spawn", name: "helper", brief: "test" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("read", { path: "test.txt" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("Finished")]),
    ]);
    await chat.submit({ type: "input", content: "Guest" }, context);
    for (let i = 0; i < 100; i++) {
      const [approval] = await pendingApprovals(harness, [chat.id], context);
      if (approval) {
        expect(approval.tool).toBe("read");
        expect(await replyApproval(harness, chat.id, approval.key, "always", context)).toBe(false);
        expect(await replyApproval(harness, chat.id, approval.key, "reject", context)).toBe(true);
        await harness.waitForIdle(context);
        expect(Object.keys((await harness.snapshot(SessionsDoc, chat.id, context))?.items ?? {})).toEqual([]);
        return;
      }
      await Bun.sleep(25);
    }
    throw new Error("The file read did not wait for the owner");
  } finally { await close(); }
});

// Run against a disposable local Wrangler relay. Never visit a configured public origin in tests.
test.skipIf(process.env.EMBER_SHARE_ORIGIN !== "http://127.0.0.1:8796")("a phone browser joins once and sends an encrypted prompt", async () => {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  const { faux, harness, chat, close } = await fixture();
  const shares = sessionShares(harness, context);
  const path = `/session-shares/${chat.id}`;
  const api = (action?: string, room?: string, code?: string) => shares.handle(new Request(`http://localhost${path}`,
    action ? { method: "POST", body: JSON.stringify({ action, room, code }) } : {}), path);
  const until = async (key: string) => {
    for (let i = 0; i < 60; i++) {
      const state = await (await api()).json() as Record<string, string>;
      if (state[key]) return state[key];
      await Bun.sleep(100);
    }
    throw new Error(`No ${key}`);
  };
  try {
    await setAutoAccept(harness, chat.id, true, context);
    faux.setResponses([fauxAssistantMessage([fauxText("Private answer")]), fauxAssistantMessage([fauxText("Shared answer")])]);
    await chat.submit({ type: "input", content: "Private prompt" }, context);
    await harness.waitForIdle(context);
    expect((await api("create")).ok).toBe(true);
    const link = await until("link");
    const page = await browser.newPage({ viewport: { width: 375, height: 760 } });
    page.setDefaultTimeout(6000);
    await page.goto(link);
    await page.fill("input", "Anne");
    await page.click("#join button");
    expect(await until("name")).toBe("Anne");
    expect(await page.isVisible("textarea")).toBe(false);
    const room = await until("room");
    expect((await api("approve", room)).status).toBe(409);
    expect((await api("approve", room, await until("code"))).ok).toBe(true);
    expect((await harness.snapshot(AutoAcceptDoc, chat.id, context))?.enabled).toBe(false);
    await page.fill("textarea", "Hi");
    await page.click("#chat button");
    await page.getByText("Shared answer").waitFor();
    expect(await page.innerText("section")).toContain("[Guest: Anne] Hi");
    expect(await page.innerText("section")).not.toContain("Private");
    expect((await api("stop", room)).ok).toBe(true);
    await page.getByText(/Sharing ended/).waitFor();
    expect((await api("release")).ok).toBe(true);
  } finally {
    shares.close();
    await browser.close();
    await close();
  }
}, 25000);
