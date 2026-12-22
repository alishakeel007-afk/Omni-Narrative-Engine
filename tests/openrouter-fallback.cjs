// OpenRouter is an optional text-only fallback between Gemini and Groq. All providers are mocked.
const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

const reply = content => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "content-type": "application/json" } });
const geminiBusy = () => new Response(JSON.stringify({ error: { code: 503, message: "high demand" } }), { status: 503, headers: { "content-type": "application/json" } });

function load(keys, route) {
  const calls = [];
  const ai = loadTs("lib/studio/ai.ts", {
    "@/lib/studio/store": { StudioError },
    "@/lib/env": { getEnvValue: names => keys[names.find(name => keys[name] !== undefined)] || "" },
    fetch: async (url, init) => { calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined, headers: init?.headers }); return route(url, calls.length); },
  });
  return { ai, calls };
}

(async () => {
  // Gemini overloaded -> OpenRouter answers with the configured ordered fallback list; Groq is not called.
  {
    const { ai, calls } = load(
      { GEMINI_API_KEY: "g", OPENROUTER_API_KEY: "or-test", OPENROUTER_MODELS: "nvidia/a:free, z-ai/b:free,bad model,google/c:free,extra/d:free", GROQ_API_KEY: "q" },
      url => url.includes("googleapis") ? geminiBusy() : url.includes("openrouter.ai") ? reply('{"title":"Expo"}') : reply('{"title":"groq"}'),
    );
    assert.deepEqual(await ai.askModel("Write the story"), { title: "Expo" });
    assert.equal(calls.length, 2);
    assert.match(calls[1].url, /openrouter\.ai\/api\/v1\/chat\/completions/);
    assert.deepEqual(calls[1].body.models, ["nvidia/a:free", "z-ai/b:free", "google/c:free"], "invalid IDs are dropped and at most three are sent");
    assert.equal(calls[1].body.response_format.type, "json_object");
    assert.equal(calls[1].body.messages[0].content, "Write the story");
    assert.equal(calls[1].headers.Authorization, "Bearer or-test");
  }
  // Unset model list -> OpenRouter's free router as a single model.
  {
    const { ai, calls } = load({ OPENROUTER_API_KEY: "or-test" }, () => reply('```json\n{"ok":true}\n```'));
    assert.deepEqual(await ai.askModel("Hi"), { ok: true });
    assert.equal(calls.length, 1, "without a Gemini key OpenRouter is tried directly");
    assert.equal(calls[0].body.model, "openrouter/free");
    assert.equal(calls[0].body.models, undefined);
  }
  // OpenRouter failure still falls through to Groq.
  {
    const { ai, calls } = load({ GEMINI_API_KEY: "g", OPENROUTER_API_KEY: "or-test", GROQ_API_KEY: "q", GROQ_MODEL: "qwen/test" },
      url => url.includes("googleapis") ? geminiBusy() : url.includes("openrouter.ai") ? new Response("{}", { status: 429 }) : reply('{"from":"groq"}'));
    assert.deepEqual(await ai.askModel("Help"), { from: "groq" });
    assert.deepEqual(calls.map(call => new URL(call.url).hostname), ["generativelanguage.googleapis.com", "openrouter.ai", "api.groq.com"]);
  }
  // Images never go to the text-only OpenRouter fallback.
  {
    const { ai, calls } = load({ GEMINI_API_KEY: "g", OPENROUTER_API_KEY: "or-test", GROQ_API_KEY: "q" },
      url => url.includes("googleapis") ? geminiBusy() : reply('{"from":"vision"}'));
    assert.deepEqual(await ai.askModel("Analyse", { mimeType: "image/png", data: "x" }), { from: "vision" });
    assert.ok(calls.every(call => !call.url.includes("openrouter.ai")));
  }
  // Without Groq, an OpenRouter failure is reported plainly and never echoes provider details.
  {
    const { ai } = load({ GEMINI_API_KEY: "g", OPENROUTER_API_KEY: "or-test" },
      url => url.includes("googleapis") ? geminiBusy() : new Response('{"error":"secret upstream detail"}', { status: 500 }));
    await assert.rejects(() => ai.askModel("Help"), error => error.status === 502 && /OpenRouter fallback is unavailable \(500\)/.test(error.message) && !/secret/.test(error.message));
    const limited = load({ OPENROUTER_API_KEY: "or-test" }, () => new Response("{}", { status: 429, headers: { "retry-after": "20" } })).ai;
    await assert.rejects(() => limited.askModel("Help"), error => error.status === 429 && /about 20 seconds/.test(error.message));
  }
  // Placeholder keys are treated as unconfigured.
  {
    const { ai, calls } = load({ OPENROUTER_API_KEY: "your_openrouter_key", GROQ_API_KEY: "q" }, () => reply('{"from":"groq"}'));
    assert.deepEqual(await ai.askModel("Help"), { from: "groq" });
    assert.ok(!calls.some(call => call.url.includes("openrouter.ai")));
  }
  console.log("PASS: OpenRouter text fallback after Gemini, ordered model list (max three, validated), free-router default, Groq fall-through, image exclusion, safe errors, rate-limit timing and placeholder keys. No provider calls were made.");
})().catch(error => { console.error(error); process.exitCode = 1; });
