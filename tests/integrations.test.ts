import assert from "node:assert/strict";
import { test } from "node:test";
import { GeminiService } from "../src/services/gemini.service";
import { TelegramService } from "../src/services/telegram.service";

test("Gemini envia chave no cabeçalho e limita o corpo recebido", async (t) => {
  const key = "synthetic-key";
  let cancelled = false;
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).search, "");
    assert.equal(new Headers(init.headers).get("x-goog-api-key"), key);
    assert.ok(init.signal instanceof AbortSignal);
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(128 * 1024 + 1)); },
      cancel() { cancelled = true; },
    }));
  });
  await assert.rejects(new GeminiService(key, "synthetic-model").generateText("synthetic prompt"), /response too large/);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(cancelled, true);
});

test("Telegram omite o corpo do erro e não repete o envio", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    assert.ok(init.signal instanceof AbortSignal);
    return new Response("informação sensível sintética", { status: 500 });
  });
  await assert.rejects(new TelegramService("synthetic-token").sendMessage(1, "synthetic"), {
    message: "Failed to send Telegram message",
  });
  assert.equal(fetch.mock.callCount(), 1);
});
