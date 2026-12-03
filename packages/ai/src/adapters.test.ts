import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodexCompanionAdapter } from "./adapters/codex-companion.js";
import { AnthropicAdapter, toAnthropicMessages } from "./adapters/anthropic.js";
import { OpenAICompatibleAdapter, toOpenAIMessages } from "./adapters/openai-compatible.js";
import { OllamaAdapter } from "./adapters/ollama.js";
import { GeminiAdapter, sanitizeSchema, toGeminiContents } from "./adapters/gemini.js";
import { CohereAdapter } from "./adapters/cohere.js";
import { fetchJsonWithSimulation, normalizeHttpError } from "./http.js";
import { extractJson } from "./structured.js";
import type { ChatMessage } from "./types.js";

const convo: ChatMessage[] = [
  { role: "system", content: "sys" },
  { role: "user", content: "hi" },
  { role: "assistant", content: [{ type: "text", text: "" }, { type: "tool_call", id: "t1", name: "lookup", arguments: { q: 1 } }] },
  { role: "tool", content: [{ type: "tool_result", toolCallId: "t1", content: "{\"ok\":true}" }] },
];

describe("simulation provenance", () => {
  afterEach(() => vi.unstubAllGlobals());

  const responseFrom = (url: string, response: Response) => Object.defineProperty(response, "url", { value: url });
  const localResponse = (response: Response) => responseFrom("http://127.0.0.1:4599/v1", response);

  it.each([
    ["http://localhost:4599", "http://localhost:4599", true],
    ["http://127.42.1.8:4599", "http://127.42.1.8:4599", true],
    ["http://[::1]:4599", "http://[::1]:4599", true],
    ["https://paid.example", "https://paid.example", false],
    ["http://127.0.0.1.paid.example", "http://127.0.0.1.paid.example", false],
    ["http://127.0.0.1:4599", "https://paid.example", false],
    ["https://paid.example", "http://127.0.0.1:4599", false],
  ])("checks destination before trusting either marker (%s → %s)", async (requestUrl, responseUrl, simulated) => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(responseFrom(responseUrl, Response.json({}, { headers: { "x-steward-simulated": "1" } })))
      .mockResolvedValueOnce(responseFrom(responseUrl, Response.json({ steward_simulated: true }))));
    expect((await fetchJsonWithSimulation("openai", requestUrl)).simulated).toBe(simulated);
    expect((await fetchJsonWithSimulation("openai", requestUrl)).simulated).toBe(simulated);
  });

  it.each(["openai", "lmstudio", "ollama", "vllm"])("uses the %s response marker instead of the endpoint", async (provider) => {
    const credential = { baseUrl: "http://127.0.0.1:4599/v1" };
    const adapter = provider === "ollama" ? new OllamaAdapter(credential) : new OpenAICompatibleAdapter(credential, provider);
    const req = { model: "gpt-5", messages: convo };
    const completion = { choices: [{ message: { content: "hello" } }] };
    const fetch = vi.fn()
      .mockResolvedValueOnce(localResponse(Response.json(completion, { headers: { "x-steward-simulated": "1" } })))
      .mockResolvedValueOnce(localResponse(Response.json(completion)))
      .mockResolvedValueOnce(localResponse(Response.json({ data: [], steward_simulated: true })))
      .mockResolvedValueOnce(localResponse(new Response('data: {"steward_simulated":true}\n\ndata: [DONE]\n\n')));
    vi.stubGlobal("fetch", fetch);
    expect((await adapter.chat(req)).simulated).toBe(true);
    expect((await adapter.chat(req)).simulated).toBe(false);
    expect((await adapter.embed({ model: req.model, input: ["hello"] })).simulated).toBe(true);
    const events = [];
    for await (const event of adapter.stream(req)) events.push(event);
    expect(events.at(-1)).toMatchObject({ type: "done", response: { simulated: true } });
  });

  it.each(["anthropic", "cohere", "gemini"] as const)("honors marked and unmarked %s HTTP responses", async (provider) => {
    const cred = { baseUrl: "http://127.0.0.1:4599", apiKey: "test" };
    const adapter = provider === "anthropic" ? new AnthropicAdapter(cred) : provider === "cohere" ? new CohereAdapter(cred) : new GeminiAdapter(cred);
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(localResponse(Response.json({}, { headers: { "x-steward-simulated": "1" } })))
      .mockResolvedValueOnce(localResponse(Response.json({}))));
    const req = { model: "test", messages: [] };
    expect((await adapter.chat(req)).simulated).toBe(true);
    expect((await adapter.chat(req)).simulated).toBe(false);
  });

  it("supports keyless Ollama discovery and inference while still checking OpenAI keys", async () => {
    const script = fileURLToPath(new URL("../../../scripts/stub-ai-provider.mjs", import.meta.url));
    const env = { ...process.env };
    delete env.STUB_AI_KEY;
    const child = spawn(process.execPath, [script, "0"], { env, stdio: ["ignore", "pipe", "inherit"] });
    const exited = once(child, "exit");
    const stdout = createInterface({ input: child.stdout });
    try {
      const [line] = await Promise.race([once(stdout, "line"), exited.then(() => { throw new Error("Stub exited before listening"); })]);
      const baseUrl = String(line).match(/http:\/\/127\.0\.0\.1:\d+\/v1/)?.[0];
      if (!baseUrl) throw new Error("Missing stub base URL");
      const root = new URL(baseUrl).origin;
      const credentials = { baseUrl, apiKey: "stub-local-key" };
      const chat = { model: "steward-local-1", messages: [{ role: "user" as const, content: "hello" }] };
      const embed = { model: "text-embedding-3-small", input: ["hello"] };
      for (const endpoint of [baseUrl, `${root}/ollama`]) {
        const ollama = new OllamaAdapter({ baseUrl: endpoint });
        expect(await ollama.testConnection()).toMatchObject({ ok: true, models: 4 });
        expect(await ollama.chat(chat)).toMatchObject({ simulated: true, text: expect.stringContaining("Stub reply") });
        expect(await ollama.embed(embed)).toMatchObject({ simulated: true, embeddings: [expect.any(Array)] });
        expect(await ollama.listModels()).toEqual(expect.arrayContaining([expect.objectContaining({ id: "steward-local-1", simulated: true, capabilities: expect.objectContaining({ tools: true }) })]));
      }
      for (const adapter of [new OpenAICompatibleAdapter(credentials, "openai"), new OpenAICompatibleAdapter(credentials, "lmstudio")]) {
        expect(await adapter.listModels()).toEqual(expect.arrayContaining([expect.objectContaining({ id: "steward-local-1", simulated: true })]));
        expect(await adapter.chat(chat)).toMatchObject({ simulated: true, text: expect.stringContaining("Stub reply") });
      }
      const openai = new OpenAICompatibleAdapter({ baseUrl }, "openai");
      await expect(openai.listModels()).rejects.toMatchObject({ status: 401 });
      const invalidKey = new OpenAICompatibleAdapter({ baseUrl, apiKey: "invalid" }, "openai");
      await expect(invalidKey.chat(chat)).rejects.toMatchObject({ status: 401 });
      await expect(invalidKey.embed(embed)).rejects.toMatchObject({ status: 401 });
    } finally {
      child.kill();
      stdout.close();
      await exited;
    }
  });
});

describe("message conversion", () => {
  it("openai", () => {
    const m = toOpenAIMessages(convo);
    expect(m[2]).toMatchObject({ role: "assistant", tool_calls: [{ id: "t1", function: { name: "lookup" } }] });
    expect(m[3]).toMatchObject({ role: "tool", tool_call_id: "t1" });
  });
  it("anthropic merges system and alternates roles", () => {
    const { system, messages } = toAnthropicMessages(convo);
    expect(system).toBe("sys");
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  });
  it("gemini", () => {
    const { systemInstruction, contents } = toGeminiContents(convo);
    expect(systemInstruction?.parts[0]).toEqual({ text: "sys" });
    expect(contents[1]!.role).toBe("model");
    expect(sanitizeSchema({ type: "object", additionalProperties: false, properties: { a: { type: "string", default: "x" } } })).toEqual({ type: "object", properties: { a: { type: "string" } } });
  });
});

describe("error normalization", () => {
  it("maps statuses", () => {
    expect(normalizeHttpError("openai", 401, "{}").code).toBe("auth");
    expect(normalizeHttpError("openai", 429, JSON.stringify({ error: { message: "Rate limit" } }), "2")).toMatchObject({ code: "rate_limit", retryable: true, retryAfterMs: 2000 });
    expect(normalizeHttpError("openai", 429, JSON.stringify({ error: { message: "You exceeded your current quota" } })).code).toBe("quota");
    expect(normalizeHttpError("openai", 500, "boom").retryable).toBe(true);
    expect(normalizeHttpError("openai", 400, JSON.stringify({ error: { message: "This model's maximum context length is 8192 tokens" } })).code).toBe("context_length");
  });
});

describe("extractJson", () => {
  it("handles fences and prose", () => {
    expect(extractJson("Here:\n```json\n{\"a\":1}\n```")).toEqual({ a: 1 });
    expect(extractJson("Sure! {\"a\":[1,2]} done")).toEqual({ a: [1, 2] });
  });
});

describe("adapters over mocked fetch", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("NVIDIA's public catalog cannot verify a saved API key", async () => {
    const f = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ data: [{ id: "deepseek-ai/deepseek-v4.1-flash" }] })));
    vi.stubGlobal("fetch", f);
    const result = await new OpenAICompatibleAdapter({ apiKey: "invalid-key" }, "nvidia").testConnection();
    // One live model plus the seeded GLM entry the listing did not mention (DeepSeek merges onto its seed).
    expect(result).toEqual({ ok: true, models: 5, verification: "catalog_only" });
    expect(f).toHaveBeenCalledOnce();
    expect(f.mock.calls[0]?.[0]).toBe("https://integrate.api.nvidia.com/v1/models");
    // Discovery must not silently generate tokens or execute tools to change that verdict.
    expect(f.mock.calls[0]?.[1]).not.toHaveProperty("body");
  });
  it("NVIDIA discovery failures remain failures rather than catalog verification", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    const result = await new OpenAICompatibleAdapter({ apiKey: "invalid-key" }, "nvidia").testConnection();
    expect(result).toMatchObject({ ok: false, error: { code: "auth" } });
  });
  it("openai-compatible chat parses tool calls & usage", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: "x", model: "gpt-5", choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ id: "c1", function: { name: "f", arguments: "{\"a\":1}" } }] } }], usage: { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 4 } } }), { status: 200 })));
    const a = new OpenAICompatibleAdapter({ apiKey: "k" }, "openai");
    const r = await a.chat({ model: "gpt-5", messages: [{ role: "user", content: "hi" }], tools: [{ name: "f", description: "", parameters: { type: "object" } }] });
    expect(r.toolCalls).toEqual([{ id: "c1", name: "f", arguments: { a: 1 } }]);
    expect(r.usage).toMatchObject({ inputTokens: 10, outputTokens: 5, cachedTokens: 4 });
  });
  it("openai-compatible streaming assembles text and tool calls", async () => {
    const chunks = [
      { id: "s", choices: [{ delta: { content: "Hel" } }] },
      { id: "s", choices: [{ delta: { content: "lo" } }] },
      { id: "s", choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "f", arguments: "{\"a\"" } }] } }] },
      { id: "s", choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ":1}" } }] }, finish_reason: "tool_calls" }] },
      { id: "s", choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } },
    ];
    const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })));
    const a = new OpenAICompatibleAdapter({ apiKey: "k" }, "groq");
    const events = [];
    for await (const ev of a.stream({ model: "m", messages: [{ role: "user", content: "hi" }] })) events.push(ev);
    const done = events.find((e) => e.type === "done");
    expect(done && done.type === "done" && done.response.text).toBe("Hello");
    expect(done && done.type === "done" && done.response.toolCalls).toEqual([{ id: "c1", name: "f", arguments: { a: 1 } }]);
    expect(done && done.type === "done" && done.response.usage.inputTokens).toBe(3);
  });
  it("anthropic structured output via forced tool", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      expect(body.tool_choice).toEqual({ type: "tool", name: "__structured_output" });
      return new Response(JSON.stringify({ id: "m", model: "claude", content: [{ type: "tool_use", id: "t", name: "__structured_output", input: { ok: true } }], stop_reason: "tool_use", usage: { input_tokens: 5, output_tokens: 2 } }), { status: 200 });
    }));
    const a = new AnthropicAdapter({ apiKey: "k" });
    const r = await a.chat({ model: "claude", messages: [{ role: "user", content: "x" }], responseFormat: { type: "json_schema", name: "S", schema: { type: "object" } } });
    expect(JSON.parse(r.text)).toEqual({ ok: true });
  });
});

describe("Overclock top-p transport", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("preserves the zero-temperature and top-p wire values for OpenAI-compatible backends", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: {} }));
    }));
    const adapter = new OpenAICompatibleAdapter({ apiKey: "k", baseUrl: "https://provider.test/v1" }, "openai_compatible");
    await adapter.chat({ model: "custom", messages: [{ role: "user", content: "hi" }], topP: 0.63, maxTokens: 512 });
    await adapter.chat({ model: "custom", messages: [{ role: "user", content: "hi" }], temperature: 0 });
    expect(bodies[0]).toMatchObject({ top_p: 0.63, max_completion_tokens: 512 });
    expect(bodies[0]!.temperature).toBeUndefined();
    expect(bodies[1]!.temperature).toBe(0);
  });
  it("Anthropic maps top-p and rejects incompatible sampling instead of dropping it", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: "x", content: [{ type: "text", text: "ok" }], usage: {} }));
    }));
    const adapter = new AnthropicAdapter({ apiKey: "k" });
    const req = { model: "claude-test", messages: [{ role: "user" as const, content: "hi" }], topP: 0.7 };
    await adapter.chat(req);
    expect(bodies[0]!.top_p).toBe(0.7);
    await expect(adapter.chat({ ...req, temperature: 0.3 })).rejects.toMatchObject({ code: "unsupported" });
    await expect(adapter.chat({ ...req, reasoning: { effort: "low" } })).rejects.toMatchObject({ code: "unsupported" });
    await expect(adapter.chat({ model: "claude-test", messages: [], temperature: 0.2, maxTokens: 8000, reasoning: { effort: "low" }, metadata: { steward_overclock: "required" } })).rejects.toMatchObject({ code: "unsupported" });
    await expect(adapter.chat({ model: "claude-test", messages: [], maxTokens: 512, reasoning: { effort: "low" }, metadata: { steward_overclock: "required" } })).rejects.toMatchObject({ code: "unsupported" });
    expect(bodies).toHaveLength(1);
  });
  it("Companion refuses required Overclock tuning before dispatch and preserves legacy defaults", async () => {
    const request = vi.fn(async () => ({ text: "ok" }));
    const adapter = new CodexCompanionAdapter({ config: { deviceId: "test-device" } }, { request });
    const req = { model: "codex", messages: [], temperature: 0.2, maxTokens: 1500 };
    await expect(adapter.chat({ ...req, metadata: { steward_overclock: "required" } })).rejects.toMatchObject({ code: "unsupported" });
    expect(request).not.toHaveBeenCalled();
    expect((await adapter.chat(req)).text).toBe("ok");
    expect(request).toHaveBeenCalledOnce();
  });
  it("OpenAI reasoning models report unsupported custom top-p before making a request", async () => {
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const adapter = new OpenAICompatibleAdapter({ apiKey: "k" }, "openai");
    await expect(adapter.chat({ model: "o3", messages: [], topP: 0.5 })).rejects.toMatchObject({ code: "unsupported" });
    expect(f).not.toHaveBeenCalled();
  });
});
