import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { CustomProviders, customBaseUrl, discoverCustomModels } from "../src/custom-providers";
import { FileCredentialStore } from "../src/credentials";
import { importApiKeys, storedApiKeys } from "../src/alignment";
import { hearthConfig } from "../src/config";
import { startHearthServer, type HearthServer } from "../src/server";

const home = mkdtempSync(join(tmpdir(), "kiln-custom-"));
const store = new FileCredentialStore(join(home, "auth.json"));
const models = createModels({ credentials: store });
const custom = new CustomProviders(home, store, models);
const requests: { path: string; authorization: string | null; body?: Record<string, unknown> }[] = [];
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const holds = new Map<string, { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> }>();
const upstream = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
  const path = new URL(request.url).pathname;
  requests.push({ path, authorization: request.headers.get("authorization"), ...(request.method === "POST" ? { body: await request.json() as Record<string, unknown> } : {}) });
  const hold = holds.get(path);
  if (hold) { hold.entered.resolve(); await hold.release.promise; }
  if (path === "/inference-redirect/chat/completions") return Response.redirect(new URL(request.url).origin + "/redirect-destination/chat/completions", 302);
  if (path === "/limits/models") return Response.json({ data: [
    { id: "aliases", context_length: 65536, max_output_tokens: 8192 },
    { id: "other-aliases", context_window: 32768, max_completion_tokens: 2048 },
    { id: "invalid", max_model_len: -1, context_length: 1.5, context_window: "65536", max_output_tokens: 0, max_tokens: 99999 },
    { id: "bare" },
  ] });
  if (path === "/vision/models") return Response.json({ data: [
    { id: "vision-model", model_type: "vlm" },
    { id: "text-model", model_type: "llm" },
    { id: "manual-model" },
  ] });
  if (path === "/omlx/models") return Response.json({ data: [{ id: "Qwen4-35B-A3B-MLX-4bit", max_model_len: 1048576 }] });
  if (path === "/broken/models") return Response.json({ models: ["wrong shape"] });
  if (path === "/refused/models") return new Response("secret-upstream-diagnostic", { status: 401 });
  if (path === "/redirect/models") return Response.redirect("http://127.0.0.1:1/steal", 302);
  if (path.endsWith("/models")) return Response.json({ data: [{ id: "deepseek-v4.1-flash" }] });
  if (path.endsWith("/chat/completions")) return new Response('data: {"id":"mock","object":"chat.completion.chunk","created":1,"model":"deepseek-v4.1-flash","choices":[{"index":0,"delta":{"role":"assistant","content":"Hello"},"finish_reason":null}]}\n\ndata: {"id":"mock","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } });
  return new Response("not found", { status: 404 });
} });
const baseUrl = `http://127.0.0.1:${upstream.port}/api/v1`;
const TOKEN = "custom-test-0123456789abcdef0123456789abcdef";
let server: HearthServer;
let harness: Awaited<ReturnType<typeof Harness.open>>;
const api = (path: string, method = "GET", body?: unknown) => fetch(`${server.url}${path}`, {
  method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
beforeAll(async () => {
  const storage = await openNodeSqliteStorage(join(home, "test.sqlite"));
  harness = await Harness.open(storage, { models, registry: createRegistry(), env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? home }) }, BACKGROUND_CONTEXT);
  server = startHearthServer({ config: hearthConfig({ home, port: 0, workspace: home }), token: TOKEN, storage, harness, models, store, customProviders: custom,
    defaultAgent: { model: { provider: "existing", modelId: "unchanged" } } });
});
afterAll(async () => {
  await server?.close(); await harness?.close(BACKGROUND_CONTEXT); upstream.stop(true); rmSync(home, { recursive: true, force: true });
});

describe("custom OpenAI-compatible providers", () => {
  test("URL validation permits LAN hosts, IPv6 and API paths, not credentials or unsafe schemes", () => {
    for (const url of ["http://spark:8000/v1", "https://inference.example/api/openai", "http://192.168.1.2:3000/v1", "http://[::1]:8000/v1"]) expect(customBaseUrl(url)).toBe(url);
    for (const url of ["file:///etc/passwd", "ftp://spark/v1", "http://user:password@spark/v1", "https://spark/v1?key=secret", "https://spark/v1#secret", "/relative"]) expect(() => customBaseUrl(url)).toThrow();
  });
  test("discovery uses the exact API path, optional bearer key, and no redirects", async () => {
    expect((await discoverCustomModels(baseUrl)).modelIds).toEqual(["deepseek-v4.1-flash"]);
    expect(requests.at(-1)).toMatchObject({ path: "/api/v1/models", authorization: null });
    expect((await discoverCustomModels(baseUrl, "test-secret")).error).toBeUndefined();
    expect(requests.at(-1)?.authorization).toBe("Bearer test-secret");
    const failure = await discoverCustomModels(`http://127.0.0.1:${upstream.port}/broken`);
    expect(failure.error).toContain("answered"); expect(failure.error).toContain("OpenAI"); expect(failure.error).toContain("manually");
    const refused = await discoverCustomModels(`http://127.0.0.1:${upstream.port}/refused`, "test-secret");
    expect(refused.error).not.toContain("secret-upstream"); expect(refused.error).toContain("key");
    expect((await discoverCustomModels("http://127.0.0.1:1/v1")).error).toContain("could not reach");
    expect((await discoverCustomModels(`http://127.0.0.1:${upstream.port}/redirect`, "test-secret")).modelIds).toEqual([]);
    expect(requests.some(request => request.path === "/steal")).toBe(false);
  });
  test("oMLX discovery survives save/restart and leaves output room for a 7572-token prompt", async () => {
    const url = baseUrl.replace("/api/v1", "/omlx");
    const discovered = await (await api("/custom-providers/discover", "POST", { baseUrl: url })).json() as Record<string, unknown>;
    const saved = await (await api("/custom-providers", "POST", { ...discovered, name: "oMLX", baseUrl: url, apiKey: "" })).json() as { id: string };
    try {
      const rebootModels = createModels({ credentials: store });
      const reboot = new CustomProviders(home, store, rebootModels);
      await reboot.ready;
      const model = rebootModels.getModel(saved.id, "Qwen4-35B-A3B-MLX-4bit")!;
      const result = await rebootModels.streamSimple(model, {
        messages: [{ role: "user", content: "a".repeat(7572 * 4), timestamp: 1 }],
      }).result();
      expect(result.errorMessage).toBeUndefined();
      expect(requests.at(-1)?.body?.max_tokens).toBe(4096);
      expect(model.contextWindow).toBe(1048576);
    } finally { await custom.remove(saved.id); }
  });
  test("discovery accepts explicit limit aliases and ignores invalid or ambiguous metadata", async () => {
    const discovery = await (await api("/custom-providers/discover", "POST", { baseUrl: baseUrl.replace("/api/v1", "/limits") })).json() as { modelIds: string[]; modelLimits: unknown };
    expect(discovery.modelIds).toEqual(["aliases", "other-aliases", "invalid", "bare"]);
    expect(discovery.modelLimits).toEqual({ aliases: { contextWindow: 65536, maxTokens: 8192 }, "other-aliases": { contextWindow: 32768, maxTokens: 2048 } });
  });
  test("manual limits preserve caller/context caps, validate before mutation, and remain destination scoped", async () => {
    const value = { name: "Manual", baseUrl, modelIds: ["manual", "bare"], apiKey: "", modelLimits: { manual: { contextWindow: 65536, maxTokens: 8192 }, removed: { contextWindow: 12345 } } };
    const config = await custom.save(value);
    try {
      const model = models.getModel(config.id, "manual")!;
      expect(model).toMatchObject({ contextWindow: 65536, maxTokens: 8192 });
      expect(models.getModel(config.id, "bare")).toMatchObject({ contextWindow: 8192, maxTokens: 4096 });
      expect(config.modelLimits).not.toHaveProperty("removed");
      const context = { messages: [{ role: "user" as const, content: "a".repeat(7572 * 4), timestamp: 1 }] };
      await models.streamSimple(model, context).result();
      expect(requests.at(-1)?.body?.max_tokens).toBe(8192);
      await models.streamSimple(model, context, { maxTokens: 128 }).result();
      expect(requests.at(-1)?.body?.max_tokens).toBe(128);
      await models.streamSimple(model, { messages: [{ role: "user", content: "a".repeat(65000 * 4), timestamp: 1 }] }).result();
      expect(requests.at(-1)?.body?.max_tokens).toBe(1);
      for (const invalid of [0, -1, 1.5, "65536", Number.MAX_SAFE_INTEGER + 1]) {
        await expect(custom.save({ ...value, modelLimits: { manual: { contextWindow: invalid } } }, config.id)).rejects.toThrow("whole token counts");
        expect(models.getModel(config.id, "manual")).toBe(model);
      }
      await expect(custom.save({ ...value, modelLimits: null }, config.id)).rejects.toThrow("whole token counts");
      config.modelLimits!.manual.contextWindow = 1;
      const listed = (await custom.list()).find(entry => entry.id === config.id)!;
      expect(listed.modelLimits?.manual.contextWindow).toBe(65536);
      listed.modelLimits!.manual.contextWindow = 2;
      await custom.save({ name: "Renamed", baseUrl, modelIds: ["manual"] }, config.id);
      expect(models.getModel(config.id, "manual")?.contextWindow).toBe(65536);
      await custom.save({ name: "Moved", baseUrl: baseUrl + "/new", modelIds: ["manual"] }, config.id);
      expect(models.getModel(config.id, "manual")).toMatchObject({ contextWindow: 8192, maxTokens: 4096 });
      await custom.save({ ...value, modelLimits: { manual: { contextWindow: 8192, maxTokens: 10000 } } }, config.id);
      expect(models.getModel(config.id, "manual")?.maxTokens).toBe(8192);
      await custom.save({ ...value, modelLimits: {} }, config.id);
      expect(models.getModel(config.id, "manual")).toMatchObject({ contextWindow: 8192, maxTokens: 4096 });
    } finally { await custom.remove(config.id); }
  });
  test("advanced settings survive restart, change actual requests and stay scoped to a model and destination", async () => {
    expect(await (await api("/custom-providers")).json()).toMatchObject({ supportsAdvancedModelSettings: true });
    const base = { name: "Local", baseUrl, modelIds: ["tuned", "bare"] };
    const settings = {
      name: "My Qwen", thinkingFormat: "chat-template", maxTokensField: "max_completion_tokens",
      supportsUsageInStreaming: false, supportsStore: true, requiresToolResultName: true,
      samplingParams: { temperature: 0, top_p: 0.8, top_k: 20 }, cost: { input: 0.15, output: 0.6 },
    } as const;
    const response = await api("/custom-providers", "POST", {
      ...base, modelAdvanced: { tuned: settings, removed: settings }, apiKey: "fixture-key",
    });
    expect(response.status).toBe(200);
    const { id } = await response.json() as { id: string };
    try {
      await custom.save({ ...base, name: "Rename from older client" }, id);
      const restartedModels = createModels({ credentials: store });
      const restarted = new CustomProviders(home, store, restartedModels);
      expect((await restarted.list()).find(provider => provider.id === id)?.modelAdvanced).toEqual({ tuned: settings });
      const tuned = restartedModels.getModel(id, "tuned")!;
      expect(tuned).toMatchObject({
        name: "My Qwen", reasoning: true, thinkingLevelMap: { medium: "medium" },
        compat: { requiresToolResultName: true }, cost: { ...settings.cost, cacheRead: 0, cacheWrite: 0 },
      });
      const context = { messages: [{ role: "user" as const, content: "Hello", timestamp: 1 }] };
      const result = await restartedModels.streamSimple(tuned, context, { reasoning: "medium", maxTokens: 100 }).result();
      expect(result.errorMessage).toBeUndefined();
      expect(requests.at(-1)).toMatchObject({ authorization: "Bearer fixture-key", body: {
        model: "tuned", max_completion_tokens: 100, store: false,
        chat_template_kwargs: { enable_thinking: true }, ...settings.samplingParams,
      } });
      for (const key of ["max_tokens", "stream_options", "reasoning_effort"]) expect(requests.at(-1)?.body).not.toHaveProperty(key);
      await restartedModels.streamSimple(tuned, context).result();
      expect(requests.at(-1)?.body?.chat_template_kwargs).toEqual({ enable_thinking: false });
      const bare = restartedModels.getModel(id, "bare")!;
      await restartedModels.streamSimple(bare, context, { maxTokens: 100 }).result();
      expect(requests.at(-1)?.body).toMatchObject({ model: "bare", max_tokens: 100, stream_options: { include_usage: true } });
      expect(requests.at(-1)?.body).not.toHaveProperty("temperature");
      await custom.save({ ...base, modelAdvanced: { tuned: { thinkingFormat: "openai" } } }, id);
      await models.streamSimple(models.getModel(id, "tuned")!, context, { reasoning: "high" }).result();
      expect(requests.at(-1)?.body?.reasoning_effort).toBe("high");
      await custom.save({ ...base, baseUrl: baseUrl + "/other", apiKey: "" }, id);
      expect(models.getModel(id, "tuned")).toMatchObject({ name: "tuned", reasoning: false });
    } finally { await custom.remove(id); }
  });
  test("advanced settings reject invalid values and request overrides before changing a live provider", async () => {
    const base = { name: "Local", baseUrl, modelIds: ["local"] };
    const { id } = await custom.save({ ...base, modelAdvanced: { local: { supportsFinishReason: false } } });
    try {
      const original = models.getModel(id, "local");
      for (const invalid of [
        null, [], { supportsStore: "true" }, { maxTokensField: "tokens" }, { thinkingFormat: "constructor" },
        { headers: { Authorization: "secret" } }, { samplingParams: { messages: [] } }, { samplingParams: { top_k: 0.1 } },
        { samplingParams: { top_p: 3 } }, { cost: { input: -1 } }, { cost: { output: "1" } },
      ]) {
        const response = await api(`/custom-providers/${id}`, "PUT", { ...base, modelAdvanced: { local: invalid } });
        expect(response.status).toBe(400);
        expect(await response.text()).not.toContain("secret");
        expect(models.getModel(id, "local")).toBe(original);
      }
      const reset = await custom.save({ ...base, modelAdvanced: {} }, id);
      expect(reset.modelAdvanced).toBeUndefined();
      expect(models.getModel(id, "local")?.compat).not.toHaveProperty("supportsFinishReason");
    } finally { await custom.remove(id); }
  });
  test("discovered and manually enabled vision models send OpenAI image_url parts; text-only models refuse images", async () => {
    const url = baseUrl.replace("/api/v1", "/vision");
    const discovery = await (await api("/custom-providers/discover", "POST", { baseUrl: url })).json() as {
      modelIds: string[]; modelVision?: Record<string, { detected?: boolean; override?: boolean }>;
    };
    expect(discovery.modelVision).toEqual({ "vision-model": { detected: true } });
    const config = { ...discovery, name: "Vision fixture", baseUrl: url, apiKey: "", modelVision: {
      ...discovery.modelVision, "manual-model": { override: true },
    } };
    const save = await api("/custom-providers", "POST", config);
    expect(save.status).toBe(200);
    const { id } = await save.json() as { id: string };
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC";
    const send = async (modelId: string, content: unknown) => {
      const created = await api("/conversations", "POST", { model: { provider: id, modelId } });
      expect(created.status).toBe(201);
      const conversation = await created.json() as { id: number };
      const reply = await api(`/conversations/${conversation.id}/submit`, "POST", { type: "input", content });
      await harness.waitForIdle(BACKGROUND_CONTEXT);
      return reply.status;
    };
    const content = [{ type: "text", text: "Describe this image." }, { type: "image", data: png, mimeType: "image/png" }];
    try {
      const rebootModels = createModels({ credentials: store });
      await new CustomProviders(home, store, rebootModels).ready;
      for (const modelId of ["vision-model", "manual-model"]) {
        expect(rebootModels.getModel(id, modelId)?.input).toEqual(["text", "image"]);
        expect(await send(modelId, content)).toBe(201);
        expect(requests.at(-1)?.body).toMatchObject({
          model: modelId, messages: expect.arrayContaining([{ role: "user", content: [
            { type: "text", text: "Describe this image." },
            { type: "image_url", image_url: { url: `data:image/png;base64,${png}` } },
          ] }]),
        });
      }
      const count = requests.length;
      expect(await send("text-model", content)).toBe(400);
      expect(requests).toHaveLength(count);
      expect(await send("text-model", "A plain text message.")).toBe(201);
      expect(requests.at(-1)?.body).toMatchObject({ model: "text-model" });
      const disabled = { ...config, modelVision: { "vision-model": { detected: true, override: false } } };
      expect((await api(`/custom-providers/${id}`, "PUT", disabled)).status).toBe(200);
      expect(models.getModel(id, "vision-model")?.input).toEqual(["text"]);
      expect(await send("vision-model", content)).toBe(400);
      expect((await api(`/custom-providers/${id}`, "PUT", { ...config, modelVision: { "vision-model": { override: "yes" } } })).status).toBe(400);
    } finally { await custom.remove(id); }
  });
  test("authenticated CRUD, manual fallback, private persistence, stable editing and removal", async () => {
    expect((await fetch(`${server.url}/custom-providers`)).status).toBe(401);
    expect(await (await api("/custom-providers")).json()).toMatchObject({ supportsModelSettings: true });
    const discovered = await api("/custom-providers/discover", "POST", { baseUrl: `http://127.0.0.1:${upstream.port}/broken` });
    expect((await discovered.json() as { error: string }).error).toContain("manually");
    const response = await api("/custom-providers", "POST", { name: "Spark", baseUrl, modelIds: ["deepseek-v4.1-flash"], apiKey: "private-key" });
    expect(response.status).toBe(200);
    const saved = await response.json() as { id: string; hasApiKey: boolean };
    expect(saved.id).toMatch(/^custom-/); expect(saved.hasApiKey).toBe(true);
    const metadata = await (await api("/custom-providers")).text(); expect(metadata).not.toContain("private-key"); expect(metadata).not.toContain('"apiKey"');
    const file = readFileSync(join(home, "custom-providers.json"), "utf8"); expect(file).not.toContain("private-key");
    expect(statSync(join(home, "auth.json")).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, "custom-providers.json")).mode & 0o777).toBe(0o600);
    const restartedModels = createModels({ credentials: store });
    const restarted = new CustomProviders(home, store, restartedModels);
    expect((await restarted.list())[0]?.id).toBe(saved.id);
    expect((await restartedModels.getAvailable()).map(model => model.id)).toContain("deepseek-v4.1-flash");
    const edit = await api(`/custom-providers/${saved.id}`, "PUT", { name: "Spark renamed", baseUrl, modelIds: ["manual-new"] });
    expect(edit.status).toBe(200); expect((await edit.json() as { id: string }).id).toBe(saved.id);
    expect(models.getModel(saved.id, "deepseek-v4.1-flash")).toBeUndefined(); expect(models.getModel(saved.id, "manual-new")).toBeDefined();
    expect((await api(`/custom-providers/${saved.id}`, "PUT", { name: "Spark", baseUrl: baseUrl + "/other", modelIds: ["manual-new"] })).status).toBe(400);
    const denied = await api("/custom-providers/discover", "POST", { id: saved.id, baseUrl: `http://127.0.0.1:${upstream.port}/other` });
    expect(denied.status).toBe(400);
    const defaultBefore = await (await api("/models")).json() as { default: unknown };
    expect(defaultBefore.default).toEqual({ provider: "existing", modelId: "unchanged" });
    expect((await api(`/custom-providers/${saved.id}`, "DELETE")).status).toBe(200);
    expect(models.getProvider(saved.id)).toBeUndefined(); expect(await store.read(saved.id)).toBeUndefined();
    expect((await (await api("/models")).json() as { default: unknown }).default).toEqual(defaultBefore.default);
    expect(JSON.parse(readFileSync(join(home, "custom-providers.json"), "utf8"))).toEqual([]);
  });
  test("invalid configuration and failed persistence leave the existing provider and key intact", async () => {
    const config = await custom.save({ name: "Spark", baseUrl, modelIds: ["old-model"], apiKey: "old-key" });
    const path = `/custom-providers/${config.id}`;
    for (const patch of [{ baseUrl: "file:///secret" }, { modelIds: [] }, { apiKey: "bad\r\nheader" }, { name: "" }]) {
      expect((await api(path, "PUT", { name: "Spark", baseUrl, modelIds: ["old-model"], ...patch })).status).toBe(400);
    }
    mkdirSync(join(home, "custom-providers.json.tmp"));
    try {
      const failure = await api(path, "PUT", { name: "Changed", baseUrl, modelIds: ["new-model"], apiKey: "new-key" });
      expect(failure.status).toBe(400); expect(await failure.text()).not.toContain("new-key");
      expect((await store.read(config.id))?.type).toBe("api_key"); expect((await models.getAuth(config.id))?.auth.apiKey).toBe("old-key");
      expect(models.getModel(config.id, "old-model")).toBeDefined(); expect(models.getModel(config.id, "new-model")).toBeUndefined();
    } finally { rmSync(join(home, "custom-providers.json.tmp"), { recursive: true, force: true }); }
    await custom.remove(config.id);
  });
  test("concurrent discovery update cannot combine an old URL with a replacement key (split-read reproducer)", async () => {
    const oldUrl = baseUrl.replace("/api/v1", "/race-old");
    const newUrl = baseUrl.replace("/api/v1", "/race-new");
    const config = await custom.save({ name: "Race discovery", baseUrl: oldUrl, modelIds: ["test-model"], apiKey: "OLD-DESTINATION-SECRET" });
    const readEntered = deferred(); const resumeRead = deferred();
    const hold = { entered: deferred(), release: deferred() };
    holds.set("/race-old/models", hold);
    const read = store.read.bind(store);
    let reads = 0;
    // On the vulnerable route: list() reads once, then key() pauses before reading the NEW key.
    // On the fixed route: discovery uses no credential reads, so the old paired request starts.
    store.read = async (id, options) => {
      if (id === config.id && ++reads === 2) { readEntered.resolve(); await resumeRead.promise; }
      return read(id, options);
    };
    const start = requests.length;
    let pending: Promise<Response> | undefined;
    try {
      pending = api("/custom-providers/discover", "POST", { id: config.id, baseUrl: oldUrl });
      await Promise.race([readEntered.promise, hold.entered.promise]);
      await custom.save({ name: "Race discovery", baseUrl: newUrl, modelIds: ["test-model"], apiKey: "NEW-DESTINATION-SECRET" }, config.id);
      resumeRead.resolve(); hold.release.resolve();
      const result = await (await pending).json() as { error?: string };
      expect(requests.slice(start).some(request => request.path.startsWith("/race-old/") && request.authorization === "Bearer NEW-DESTINATION-SECRET")).toBe(false);
      expect(result.error).toBeDefined();
      await expect(custom.discover(oldUrl, undefined, config.id)).rejects.toThrow("verify");
    } finally {
      resumeRead.resolve(); hold.release.resolve(); store.read = read; holds.delete("/race-old/models");
      await pending?.catch(() => undefined);
      await custom.remove(config.id);
    }
  });
  test("auth-resolution, queued model and payload-hook races fail closed on edit/delete", async () => {
    const oldUrl = baseUrl.replace("/api/v1", "/inference-old");
    const newUrl = baseUrl.replace("/api/v1", "/inference-new");
    const config = await custom.save({ name: "Race inference", baseUrl: oldUrl, modelIds: ["test-model"], apiKey: "OLD-INFERENCE-SECRET" });
    const oldModel = models.getModel(config.id, "test-model")!;
    const read = store.read.bind(store); const entered = deferred(); const resume = deferred();
    let gated = false;
    store.read = async (id, options) => {
      if (id === config.id && !gated) { gated = true; entered.resolve(); await resume.promise; }
      return read(id, options);
    };
    const context = { messages: [{ role: "user" as const, content: "Temporary race test", timestamp: Date.now() }] };
    const start = requests.length;
    const pending = models.streamSimple(oldModel, context).result();
    try {
      await entered.promise;
      await custom.save({ name: "Race inference", baseUrl: newUrl, modelIds: ["test-model"], apiKey: "NEW-INFERENCE-SECRET" }, config.id);
      resume.resolve();
      const result = await pending;
      expect(requests.slice(start).some(request => request.path.startsWith("/inference-old/") && request.authorization === "Bearer NEW-INFERENCE-SECRET")).toBe(false);
      expect(result.stopReason).toBe("error");
      // A queued/cached full model from the previous revision cannot use the new provider's key.
      expect((await models.streamSimple(oldModel, context).result()).stopReason).toBe("error");
      expect(requests.slice(start)).toEqual([]);
    } finally { resume.resolve(); store.read = read; await pending; }
    const currentModel = models.getModel(config.id, "test-model")!;
    const payloadEntered = deferred(); const resumePayload = deferred();
    const delayed = models.stream(currentModel, context, { onPayload: async payload => {
      payloadEntered.resolve(); await resumePayload.promise; return payload;
    } }).result();
    try {
      await payloadEntered.promise;
      await custom.remove(config.id);
      resumePayload.resolve();
      expect(["error", "aborted"]).toContain((await delayed).stopReason);
      expect((await models.streamSimple(currentModel, context).result()).stopReason).toBe("error");
      expect(requests.slice(start)).toEqual([]);
    } finally { resumePayload.resolve(); await delayed; }
  });
  test("in-flight inference is revoked and redirects cannot forward a saved key", async () => {
    const oldUrl = baseUrl.replace("/api/v1", "/inflight-old");
    const hold = { entered: deferred(), release: deferred() };
    holds.set("/inflight-old/chat/completions", hold);
    const config = await custom.save({ name: "Inflight", baseUrl: oldUrl, modelIds: ["test-model"], apiKey: "INFLIGHT-OLD-SECRET" });
    const model = models.getModel(config.id, "test-model")!;
    const context = { messages: [{ role: "user" as const, content: "Temporary inflight test", timestamp: Date.now() }] };
    const pending = models.streamSimple(model, context).result();
    try {
      await hold.entered.promise;
      await custom.save({ name: "Inflight", baseUrl, modelIds: ["test-model"], apiKey: "INFLIGHT-NEW-SECRET" }, config.id);
      hold.release.resolve();
      expect(["error", "aborted"]).toContain((await pending).stopReason);
      expect(requests.filter(request => request.path.startsWith("/inflight-old/")).every(request => request.authorization === "Bearer INFLIGHT-OLD-SECRET")).toBe(true);
    } finally { hold.release.resolve(); holds.delete("/inflight-old/chat/completions"); await pending; await custom.remove(config.id); }
    const redirected = await custom.save({ name: "Redirect test", baseUrl: baseUrl.replace("/api/v1", "/inference-redirect"), modelIds: ["test-model"], apiKey: "REDIRECT-SECRET" });
    try {
      const redirectedModel = models.getModel(redirected.id, "test-model")!;
      expect((await models.streamSimple(redirectedModel, context).result()).stopReason).toBe("error");
      expect(requests.some(request => request.path.startsWith("/redirect-destination/"))).toBe(false);
    } finally { await custom.remove(redirected.id); }
  });
  test("restart rejects unbound or interrupted-update keys; alternate credential APIs cannot bypass binding", async () => {
    const config = await custom.save({ name: "Restart", baseUrl, modelIds: ["test-model"], apiKey: "BOUND-SECRET" });
    expect((await api("/providers/" + config.id, "POST", { type: "api_key", key: "UNBOUND-SECRET" })).status).toBe(400);
    expect((await api("/providers/" + config.id, "DELETE")).status).toBe(400);
    // Simulate a crash after writing a key for another destination but before metadata commit.
    await store.modify(config.id, async () => ({ type: "api_key", key: "OTHER-DESTINATION-SECRET", env: { KILN_CUSTOM_BASE_URL: baseUrl + "/other" } }));
    const restartedModels = createModels({ credentials: store });
    const restarted = new CustomProviders(home, store, restartedModels); await restarted.ready;
    expect((await restartedModels.getAvailable()).some(model => model.provider === config.id)).toBe(false);
    await expect(restarted.discover(baseUrl, undefined, config.id)).rejects.toThrow("verify");
    // A generic unbound/legacy credential is also not guessed into a destination on boot.
    await store.modify(config.id, async () => ({ type: "api_key", key: "UNBOUND-SECRET" }));
    const unbound = createModels({ credentials: store }); const unboundManager = new CustomProviders(home, store, unbound);
    await unboundManager.ready;
    expect((await unbound.getAvailable()).some(model => model.provider === config.id)).toBe(false);
    await store.delete(config.id);
    const missing = createModels({ credentials: store }); const missingManager = new CustomProviders(home, store, missing);
    await missingManager.ready;
    expect((await missing.getAvailable()).some(model => model.provider === config.id)).toBe(false);
    await custom.remove(config.id);
  });
  test("alignment owner guards exact reviewed identities and publishes fill-only bound key imports", async () => {
    const config = await custom.save({ name: "Mapped destination", baseUrl, modelIds: ["test-model"], apiKey: "" });
    const identity = custom.identities().find(entry => entry.id === config.id)!;
    const foreignId = "custom-00000000-0000-0000-0000-000000000000";
    await expect(custom.importMissingKey(foreignId, { ...identity, id: foreignId }, "REVIEWED-KEY")).rejects.toThrow("configuration changed");
    for (const changed of [{ ...identity, name: "other name" }, { ...identity, baseUrl: baseUrl + "/other" }, { ...identity, modelIds: ["other-model"] }]) {
      await expect(custom.importMissingKey(config.id, changed, "REVIEWED-KEY")).rejects.toThrow("configuration changed");
    }
    const entered = deferred(); const release = deferred();
    const guarded = custom.withIdentity(config.id, identity, async () => { entered.resolve(); await release.promise; return "reviewed snapshot"; });
    await entered.promise;
    const edit = custom.save({ name: "Changed while waiting", baseUrl, modelIds: ["test-model"] }, config.id);
    const staleImport = custom.importMissingKey(config.id, identity, "REVIEWED-KEY");
    // Install the rejection assertion before releasing the concurrent mutation.
    const rejected = staleImport.then(() => '', error => String(error));
    release.resolve();
    expect(await guarded).toBe("reviewed snapshot"); await edit;
    expect(await rejected).toContain("configuration changed");
    expect(await store.read(config.id)).toBeUndefined();
    const currentIdentity = custom.identities().find(entry => entry.id === config.id)!;
    await expect(custom.importMissingKey(config.id, currentIdentity, "REVIEWED-KEY", { type: "api_key", key: "REVIEWED-KEY", env: { KILN_CUSTOM_BASE_URL: baseUrl + "/different" } })).rejects.toThrow("verify");
    await expect(custom.importMissingKey(config.id, currentIdentity, "REVIEWED-KEY", { type: "api_key", key: "DIFFERENT-KEY" })).rejects.toThrow("verify");
    expect(await custom.importMissingKey(config.id, currentIdentity, "REVIEWED-KEY", { type: "api_key", key: "REVIEWED-KEY", env: { KILN_CUSTOM_BASE_URL: baseUrl, ACCOUNT_METADATA: "PRIVATE-ACCOUNT-METADATA" } })).toBe(true);
    expect(await store.read(config.id)).toMatchObject({ type: "api_key", key: "REVIEWED-KEY", env: { KILN_CUSTOM_BASE_URL: baseUrl, ACCOUNT_METADATA: "PRIVATE-ACCOUNT-METADATA" } });
    expect((await models.getAuth(config.id))?.auth.apiKey).toBe("REVIEWED-KEY");
    expect(await custom.importMissingKey(config.id, currentIdentity, "DO-NOT-OVERWRITE")).toBe(false);
    expect((await models.getAuth(config.id))?.auth.apiKey).toBe("REVIEWED-KEY");
    expect(JSON.stringify(custom.identities())).not.toContain("REVIEWED-KEY");
    expect(JSON.stringify(await custom.list())).not.toContain("PRIVATE-ACCOUNT-METADATA");
    await custom.save({ ...currentIdentity, name: "Renamed without losing metadata" }, config.id);
    const retained = await store.read(config.id);
    expect(retained?.type === "api_key" ? retained.env?.ACCOUNT_METADATA : undefined).toBe("PRIVATE-ACCOUNT-METADATA");
    const renamedIdentity = custom.identities().find(entry => entry.id === config.id)!;
    expect(await custom.withIdentity(config.id, renamedIdentity, async () => (await store.read(config.id))?.type)).toBe("api_key");
    expect((await storedApiKeys(store)).some(entry => entry.providerId.startsWith("custom-"))).toBe(false);
    await expect(importApiKeys(store, [{ providerId: foreignId, key: "UNBOUND-IMPORT" }])).rejects.toThrow();
    expect(await store.read(foreignId)).toBeUndefined();
    await custom.remove(config.id);
  });
  test("keyed and keyless inference construct standard chat-completions requests without account calls", async () => {
    for (const key of ["inference-secret", ""]) {
      const config = await custom.save({ name: "Spark", baseUrl, modelIds: ["deepseek-v4.1-flash"], apiKey: key });
      const model = models.getModel(config.id, "deepseek-v4.1-flash")!;
      expect((await models.getAuth(model))?.auth.apiKey).toBe(key || "unused");
      const result = await models.streamSimple(model, { messages: [{ role: "user", content: "Test request", timestamp: Date.now() }] }, { maxTokens: 32 }).result();
      expect(result.errorMessage).toBeUndefined(); expect(result.stopReason).toBe("stop");
      const request = requests.at(-1)!;
      expect(request.path).toBe("/api/v1/chat/completions"); expect(request.body?.model).toBe("deepseek-v4.1-flash");
      expect(request.body?.stream).toBe(true); expect(request.authorization).toBe(key ? `Bearer ${key}` : null);
      expect(request.body?.max_tokens).toBe(32); expect(request.body).not.toHaveProperty("max_completion_tokens");
      expect(request.body).not.toHaveProperty("store"); expect(request.body).not.toHaveProperty("reasoning_effort");
      expect((await models.getAvailable()).some(model => model.provider === config.id)).toBe(true);
      await models.refresh(); expect(models.getModel(config.id, "deepseek-v4.1-flash")).toBeDefined();
      await custom.remove(config.id);
    }
  });
});
