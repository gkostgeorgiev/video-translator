import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import type { Transcript } from "../src/transcription/types.js";
import { benchmarkTranslation } from "../src/translation/benchmark.js";
import { createOllamaRequest } from "../src/translation/ollama-http.js";
import {
  createOllamaTranslationProvider,
  QWEN_MODEL,
  TRANSLATEGEMMA_MODEL,
} from "../src/translation/ollama.js";

const transcript: Transcript = {
  text: "Hello. How are you?",
  segments: [
    { startSeconds: 0, endSeconds: 1, text: "Hello." },
    { startSeconds: 1, endSeconds: null, text: "How are you?" },
  ],
};
const localModel = { details: { format: "gguf", family: "qwen3" } };
const reply = (translations: unknown, doneReason = "stop") => ({
  done: true,
  done_reason: doneReason,
  message: { role: "assistant", content: JSON.stringify({ translations }) },
});

test("translates batches locally and preserves each input segment and timestamp", async () => {
  const many: Transcript = {
    text: "Speech",
    segments: Array.from({ length: 10 }, (_, index) => ({
      text: `Sentence ${index}.`,
      startSeconds: index,
      endSeconds: index === 9 ? null : index + 1,
    })),
  };
  const requests: string[] = [];
  const provider = createOllamaTranslationProvider(async (path, body) => {
    requests.push(path);
    if (path === "/api/show") return localModel;
    assert.ok("model" in body && body.model === "qwen3:4b");
    assert.ok("stream" in body && body.stream === false);
    assert.ok("think" in body && body.think === false);
    assert.ok("messages" in body && Array.isArray(body.messages));
    const userMessage: unknown = body.messages[1];
    assert.ok(
      userMessage &&
        typeof userMessage === "object" &&
        "content" in userMessage,
    );
    assert.ok(typeof userMessage.content === "string");
    const input: unknown = JSON.parse(userMessage.content);
    assert.ok(
      input &&
        typeof input === "object" &&
        "segments" in input &&
        Array.isArray(input.segments),
    );
    return reply(
      input.segments.map((_: unknown, id: number) => ({
        id,
        text: `Превод ${id}`,
      })),
    );
  }, QWEN_MODEL);
  const result = await provider.translate(many);
  assert.deepEqual(requests, ["/api/show", "/api/chat", "/api/chat"]);
  assert.equal(result.sourceLanguage, "en");
  assert.equal(result.targetLanguage, "bg");
  assert.equal(result.segments.length, 10);
  for (const [index, segment] of result.segments.entries()) {
    assert.equal(segment.sourceText, many.segments[index]?.text);
    assert.equal(segment.startSeconds, index);
    assert.equal(segment.endSeconds, index === 9 ? null : index + 1);
    assert.equal(segment.translatedText, `Превод ${index % 8}`);
  }
});

test("defaults to TranslateGemma and preserves each segment's timestamps", async () => {
  const inputs: string[] = [];
  const provider = createOllamaTranslationProvider(async (path, body) => {
    assert.ok("model" in body && body.model === TRANSLATEGEMMA_MODEL);
    if (path === "/api/show") {
      return { details: { format: "gguf", family: "gemma3" } };
    }
    assert.ok("stream" in body && body.stream === false);
    assert.ok(!("format" in body));
    assert.ok("messages" in body && Array.isArray(body.messages));
    assert.equal(body.messages.length, 1);
    const message: unknown = body.messages[0];
    assert.ok(message && typeof message === "object" && "role" in message);
    assert.equal(message.role, "user");
    assert.ok("content" in message && typeof message.content === "string");
    assert.match(message.content, /English \(en\) to Bulgarian \(bg\)/);
    inputs.push(message.content);
    return {
      model: TRANSLATEGEMMA_MODEL,
      done: true,
      done_reason: "stop",
      message: {
        role: "assistant",
        content: inputs.length === 1 ? " Здравей. " : " Как си? ",
      },
    };
  });
  const result = await provider.translate(transcript);
  assert.ok(inputs[0]?.endsWith("\n\n\nHello."));
  assert.ok(inputs[1]?.endsWith("\n\n\nHow are you?"));
  assert.deepEqual(result.segments, [
    {
      sourceText: "Hello.",
      translatedText: "Здравей.",
      startSeconds: 0,
      endSeconds: 1,
    },
    {
      sourceText: "How are you?",
      translatedText: "Как си?",
      startSeconds: 1,
      endSeconds: null,
    },
  ]);
});

test("TranslateGemma rejects incorrect metadata and incomplete or empty responses", async () => {
  const responses: unknown[] = [
    { done: false },
    {
      done: true,
      done_reason: "length",
      message: { role: "assistant", content: "x" },
    },
    {
      done: true,
      model: "qwen3:4b",
      message: { role: "assistant", content: "x" },
    },
    { done: true, message: { role: "assistant", content: " " } },
  ];
  const wrongFamily = createOllamaTranslationProvider(
    async () => localModel,
    TRANSLATEGEMMA_MODEL,
  );
  await assert.rejects(wrongFamily.translate(transcript), /locally installed/);
  for (const response of responses) {
    const provider = createOllamaTranslationProvider(
      async (path) =>
        path === "/api/show"
          ? { details: { format: "gguf", family: "gemma3" } }
          : response,
      TRANSLATEGEMMA_MODEL,
    );
    await assert.rejects(provider.translate(transcript));
  }
});

test("TranslateGemma stops before the next segment when cancellation is requested", async () => {
  const controller = new AbortController();
  let chats = 0;
  const provider = createOllamaTranslationProvider(async (path) => {
    if (path === "/api/show") {
      return { details: { format: "gguf", family: "gemma3" } };
    }
    chats++;
    controller.abort();
    return {
      done: true,
      message: { role: "assistant", content: "Здравей." },
    };
  }, TRANSLATEGEMMA_MODEL);
  await assert.rejects(provider.translate(transcript, controller.signal), {
    name: "AbortError",
  });
  assert.equal(chats, 1);
});

test("rejects malformed transcript data before contacting Ollama", async () => {
  let called = false;
  const provider = createOllamaTranslationProvider(async () => {
    called = true;
    return localModel;
  });
  for (const segment of [
    { ...transcript.segments[0]!, text: "" },
    { ...transcript.segments[0]!, startSeconds: -1 },
    { ...transcript.segments[0]!, endSeconds: -1 },
    { ...transcript.segments[0]!, text: "x".repeat(2401) },
  ]) {
    await assert.rejects(
      provider.translate({ text: "text", segments: [segment] }),
      /Invalid transcript/,
    );
  }
  await assert.rejects(
    provider.translate({ text: "text", segments: [] }),
    /no timestamped segments/,
  );
  assert.equal(called, false);
  assert.deepEqual(await provider.translate({ text: "", segments: [] }), {
    sourceLanguage: "en",
    targetLanguage: "bg",
    segments: [],
  });
});

test("rejects nonlocal model metadata before sending transcript", async () => {
  for (const model of [
    {},
    { details: { format: "remote", family: "qwen3" } },
    { details: { format: "gguf", family: "other" } },
    { ...localModel, remote_host: "https://example.com" },
  ]) {
    let calls = 0;
    const provider = createOllamaTranslationProvider(async () => {
      calls++;
      return model;
    }, QWEN_MODEL);
    await assert.rejects(provider.translate(transcript), /locally installed/);
    assert.equal(calls, 1);
  }
});

test("rejects truncated, malformed, missing, reordered or empty translations", async () => {
  const invalid: unknown[] = [
    reply(
      [
        { id: 0, text: "Здравей" },
        { id: 1, text: "Как си?" },
      ],
      "length",
    ),
    { done: false },
    { done: true, message: { role: "assistant", content: "not json" } },
    reply([{ id: 0, text: "Здравей" }]),
    reply([
      { id: 1, text: "Здравей" },
      { id: 0, text: "Как си?" },
    ]),
    reply([
      { id: 0, text: "Здравей" },
      { id: 1, text: " " },
    ]),
  ];
  for (const response of invalid) {
    const provider = createOllamaTranslationProvider(
      async (path) => (path === "/api/show" ? localModel : response),
      QWEN_MODEL,
    );
    await assert.rejects(provider.translate(transcript));
  }
});

test("cancellation prevents further requests and rejects in-progress translation", async () => {
  const controller = new AbortController();
  let requests = 0;
  const provider = createOllamaTranslationProvider(
    async (path, _body, signal) => {
      requests++;
      assert.equal(signal, controller.signal);
      if (path === "/api/show") return localModel;
      controller.abort();
      return reply([
        { id: 0, text: "Здравей" },
        { id: 1, text: "Как си?" },
      ]);
    },
    QWEN_MODEL,
  );
  await assert.rejects(provider.translate(transcript, controller.signal), {
    name: "AbortError",
  });
  await assert.rejects(provider.translate(transcript, controller.signal), {
    name: "AbortError",
  });
  assert.equal(requests, 2);
});

test("respects the character limit and stops when a later batch fails", async () => {
  const source: Transcript = {
    text: "long speech",
    segments: [
      { startSeconds: 0, endSeconds: 1, text: "a".repeat(1500) },
      { startSeconds: 1, endSeconds: 2, text: "b".repeat(1000) },
      { startSeconds: 2, endSeconds: 3, text: "c".repeat(1500) },
    ],
  };
  let chats = 0;
  const provider = createOllamaTranslationProvider(async (path) => {
    if (path === "/api/show") return localModel;
    chats++;
    if (chats === 2) throw new Error("model failed");
    return reply([{ id: 0, text: "превод" }]);
  }, QWEN_MODEL);
  await assert.rejects(provider.translate(source), /model failed/);
  assert.equal(chats, 2);
});

async function localServer(
  t: TestContext,
  callback: RequestListener,
): Promise<number> {
  const server = createServer(callback);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Test server did not bind to a TCP port");
  }
  return address.port;
}

test("HTTP adapter sends JSON over loopback and rejects error statuses and redirects", async (t) => {
  const port = await localServer(t, (req, res) => {
    assert.equal(req.method, "POST");
    assert.equal(req.headers["content-type"], "application/json");
    if (req.url === "/api/show") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(localModel));
    } else {
      res.writeHead(302, { location: "https://example.com" });
      res.end();
    }
  });
  const send = createOllamaRequest(port);
  assert.deepEqual(await send("/api/show", { model: "qwen3:4b" }), localModel);
  await assert.rejects(send("/api/chat", {}), /HTTP 302/);
});

test("HTTP adapter rejects missing models, invalid JSON and oversized responses", async (t) => {
  let count = 0;
  const port = await localServer(t, (_req, res) => {
    count++;
    if (count === 1) {
      res.writeHead(404);
      res.end();
    } else if (count === 2) {
      res.end("not json");
    } else {
      res.end("x".repeat(1024 * 1024 + 1));
    }
  });
  const send = createOllamaRequest(port);
  await assert.rejects(send("/api/show", {}), /pull the selected model/);
  await assert.rejects(send("/api/chat", {}), /invalid JSON/);
  await assert.rejects(send("/api/chat", {}), /size limit/);
});

test("HTTP adapter aborts an in-flight local request", async (t) => {
  let received: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    received = resolve;
  });
  const port = await localServer(t, (req) => {
    req.resume();
    received?.();
  });
  const controller = new AbortController();
  const result = createOllamaRequest(port)("/api/chat", {}, controller.signal);
  await started;
  controller.abort();
  await assert.rejects(result, { name: "AbortError" });
});

test("benchmark avoids transcription if Ollama is unavailable", async () => {
  let transcribed = false;
  await assert.rejects(
    benchmarkTranslation("clip.mp4", undefined, {
      translator: {
        async checkAvailability() {
          throw new Error("Ollama unavailable");
        },
        async translate() {
          throw new Error("unexpected translation");
        },
      },
      async transcribe() {
        transcribed = true;
        throw new Error("unexpected transcription");
      },
    }),
    /Ollama unavailable/,
  );
  assert.equal(transcribed, false);
});

test("benchmark honours cancellation requested by a progress callback", async () => {
  const controller = new AbortController();
  let transcribed = false;
  await assert.rejects(
    benchmarkTranslation("clip.mp4", controller.signal, {
      translator: {
        async checkAvailability() {},
        async translate() {
          throw new Error("unexpected translation");
        },
      },
      onStage: (stage) => {
        if (stage === "transcribing") controller.abort();
      },
      async transcribe() {
        transcribed = true;
        throw new Error("unexpected transcription");
      },
    }),
    { name: "AbortError" },
  );
  assert.equal(transcribed, false);
});

test("benchmark checks Ollama before transcribing and passes through the translation", async () => {
  let checked = false;
  let transcribed = false;
  const stages: string[] = [];
  const translation = {
    sourceLanguage: "en" as const,
    targetLanguage: "bg" as const,
    segments: [],
  };
  const result = await benchmarkTranslation("clip.mp4", undefined, {
    onStage: (stage) => stages.push(stage),
    translator: {
      async checkAvailability() {
        checked = true;
      },
      async translate(value) {
        assert.equal(value, transcript);
        return translation;
      },
    },
    async transcribe(path, reference) {
      assert.equal(path, "clip.mp4");
      assert.equal(reference, undefined);
      assert.equal(checked, true);
      transcribed = true;
      return {
        model: "whisper",
        revision: "test",
        device: "cpu",
        dtype: "q8",
        audioDurationSeconds: 2,
        mediaDurationSeconds: 2,
        modelLoadSeconds: 1,
        inferenceSeconds: 1,
        realTimeFactor: 0.5,
        peakProcessRssMiB: 1,
        transcript,
      };
    },
  });
  assert.equal(transcribed, true);
  assert.equal(result.translation, translation);
  assert.equal(result.translationModel, TRANSLATEGEMMA_MODEL);
  assert.ok(result.translationSeconds >= 0);
  assert.deepEqual(stages, ["checking-model", "transcribing", "translating"]);
});

test("benchmark reports the selected translation model", async () => {
  const result = await benchmarkTranslation("clip.mp4", undefined, {
    model: QWEN_MODEL,
    translator: {
      async checkAvailability() {},
      async translate() {
        return { sourceLanguage: "en", targetLanguage: "bg", segments: [] };
      },
    },
    async transcribe() {
      return {
        model: "whisper",
        revision: "test",
        device: "cpu",
        dtype: "q8",
        audioDurationSeconds: 2,
        mediaDurationSeconds: 2,
        modelLoadSeconds: 1,
        inferenceSeconds: 1,
        realTimeFactor: 0.5,
        peakProcessRssMiB: 1,
        transcript,
      };
    },
  });
  assert.equal(result.translationModel, QWEN_MODEL);
});

test("benchmark integrates the provider with a loopback Ollama-compatible server", async (t) => {
  const paths: string[] = [];
  const port = await localServer(t, (req, res) => {
    paths.push(req.url ?? "");
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      assert.ok(body && typeof body === "object" && "model" in body);
      assert.equal(body.model, "qwen3:4b");
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify(
          req.url === "/api/show"
            ? localModel
            : reply([
                { id: 0, text: "Здравей." },
                { id: 1, text: "Как си?" },
              ]),
        ),
      );
    });
  });
  const result = await benchmarkTranslation("clip.mp4", undefined, {
    model: QWEN_MODEL,
    translator: createOllamaTranslationProvider(
      createOllamaRequest(port),
      QWEN_MODEL,
    ),
    async transcribe() {
      return {
        model: "whisper",
        revision: "test",
        device: "cpu",
        dtype: "q8",
        audioDurationSeconds: 2,
        mediaDurationSeconds: 2,
        modelLoadSeconds: 1,
        inferenceSeconds: 1,
        realTimeFactor: 0.5,
        peakProcessRssMiB: 1,
        transcript,
      };
    },
  });
  assert.deepEqual(paths, ["/api/show", "/api/show", "/api/chat"]);
  assert.deepEqual(result.translation.segments, [
    {
      sourceText: "Hello.",
      translatedText: "Здравей.",
      startSeconds: 0,
      endSeconds: 1,
    },
    {
      sourceText: "How are you?",
      translatedText: "Как си?",
      startSeconds: 1,
      endSeconds: null,
    },
  ]);
});
