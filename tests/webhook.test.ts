import assert from "node:assert/strict";
import { test } from "node:test";

for (const key of Object.keys(process.env)) {
  if (/^(TELEGRAM_|GEMINI_|SUPABASE_|RODS_|ENABLE_DEV_SEED$)/.test(key)) {
    delete process.env[key];
  }
}
process.env.NODE_ENV = "development";
const secret = "synthetic-webhook-secret";
const userId = 987654321012;
const chatId = userId;
const messageText = "movimento fictício de R$ 17,25";
const modules = Promise.all([
  require("../api/telegram") as typeof import("../api/telegram"),
  import("../src/agent/rodsAgent.js"),
  import("../src/services/telegram.service.js"),
]);
const body = { update_id: 123, message: { from: { id: userId }, chat: { id: chatId, type: "private" }, text: messageText } };

const scenarios = [
  { name: "método inválido", method: "GET", code: 405 },
  { name: "segredo ausente", supplied: "", code: 401 },
  { name: "segredo incorreto", supplied: "wrong", code: 401 },
  { name: "allowlist ausente", allowed: "", code: 200 },
  { name: "usuário não autorizado", allowed: "1", code: 200 },
  { name: "usuário autorizado", code: 200, calls: 2 },
  { name: "falha de processamento e privacidade", code: 200, calls: 1, fail: true },
  { name: "payload nulo", code: 400, payload: null },
  { name: "JSON malformado", code: 400, payload: "{" },
  { name: "ID inválido", code: 400, payload: { ...body, message: { ...body.message, from: { id: "123" } } } },
  { name: "texto acima do limite", code: 413, payload: { ...body, message: { ...body.message, text: "a".repeat(4097) } } },
  { name: "payload acima do limite", code: 413, payload: { padding: "a".repeat(256 * 1024) } },
  { name: "tipo de mídia inválido", code: 415, contentType: "text/plain" },
  { name: "update sem mensagem", code: 200, payload: { update_id: 1 } },
  { name: "texto não concede autorização", code: 200, payload: { ...body, message: { ...body.message, from: { id: 1 }, text: String(userId) } } },
  { name: "segredo não configurado", code: 401, unconfigured: true },
  { name: "segredos duplicados", code: 401, duplicate: true },
  { name: "update sem identificador", code: 400, payload: { message: body.message } },
  { name: "update com identificador inválido", code: 400, payload: { ...body, update_id: -1 } },
  ...["group", "supergroup", "channel", "unknown"].map(type => ({
    name: `chat ${type} não executa o agente nem envia resposta`,
    code: 200,
    payload: { ...body, message: { ...body.message, chat: { id: -42, type } } },
  })),
  { name: "falha de entrega após registro confirmado", code: 200, calls: 2, deliveryFails: true },
];

for (const scenario of scenarios) {
  test(scenario.name, async (t) => {
    const [{ default: handler }, { RodsAgent }, { TelegramService }] = await modules;
    if (scenario.unconfigured) delete process.env.TELEGRAM_WEBHOOK_SECRET;
    else process.env.TELEGRAM_WEBHOOK_SECRET = secret;
    process.env.TELEGRAM_ALLOWED_USER_IDS = scenario.allowed ?? String(userId);
    let calls = 0;
    let code = 0;
    let result: unknown;
    const logs: unknown[] = [];
    const capture = (...args: unknown[]) => { logs.push(args); };
    t.mock.method(console, "log", capture);
    t.mock.method(console, "warn", capture);
    t.mock.method(console, "error", capture);
    const network = t.mock.method(globalThis, "fetch", () => { throw new Error("Network forbidden"); });
    t.mock.method(RodsAgent.prototype, "respondWithResult", async (...args: unknown[]) => {
      calls++;
      assert.deepEqual(args, [chatId, messageText, String(userId)]);
      if (scenario.fail) throw new Error(`${secret} ${messageText} ${userId} ${chatId}`);
      return {
        message: "synthetic reply",
        supabaseAttempted: Boolean("deliveryFails" in scenario),
        supabaseSaved: Boolean("deliveryFails" in scenario),
      };
    });
    t.mock.method(TelegramService.prototype, "sendMessage", async (...args: unknown[]) => {
      calls++;
      assert.deepEqual(args, [chatId, "synthetic reply"]);
      if ("deliveryFails" in scenario) throw new Error(secret);
    });
    const res = {
      status(value: number) { code = value; return this; },
      json(value: unknown) { result = value; },
      setHeader() {},
    };
    await handler({
      method: scenario.method ?? "POST",
      headers: {
        "x-telegram-bot-api-secret-token": scenario.duplicate ? [secret, secret] : scenario.supplied ?? secret,
        "content-type": scenario.contentType ?? "application/json",
      },
      body: "payload" in scenario ? scenario.payload : body,
    }, res);
    assert.equal(code, scenario.code);
    assert.equal(calls, scenario.calls ?? 0);
    assert.equal(network.mock.callCount(), 0);
    if (scenario.fail) assert.match(JSON.stringify(result), /Failed to process/);
    else if ("deliveryFails" in scenario) assert.match(JSON.stringify(result), /Failed to send Telegram reply/);
    else if (scenario.calls === 2) assert.deepEqual(result, { ok: true, handled: true });
    for (const sensitive of [secret, messageText, String(userId), String(chatId)]) {
      assert.ok(!JSON.stringify(logs).includes(sensitive));
    }
  });
}
