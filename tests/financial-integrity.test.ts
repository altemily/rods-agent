import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { formatCents, normalizeCents, parseMoneyToken } from "../src/finance/money";
import { FinancialTextClassifier } from "../src/agent/financialTextClassifier";
import { GeminiService } from "../src/services/gemini.service";

for (const key of Object.keys(process.env)) {
  if (/^(TELEGRAM_|GEMINI_|SUPABASE_|RODS_|ENABLE_DEV_SEED$|VERCEL_ENV$)/.test(key)) delete process.env[key];
}

const { SupabaseMovementService } = require("../src/services/supabaseMovement.service") as
  typeof import("../src/services/supabaseMovement.service");
const { RodsAgent } = require("../src/agent/rodsAgent") as typeof import("../src/agent/rodsAgent");
const { ContextualRoastGenerator } = require("../src/agent/contextualRoastGenerator") as
  typeof import("../src/agent/contextualRoastGenerator");

const invalidAmounts = [0, -1, NaN, Infinity, 1.005, 1e20, 90_071_992_547_409.92];
const input = {
  telegramUserId: "42",
  intent: "REGISTER_EXPENSE",
  amount: 19.99,
  description: "synthetic",
  category: "demo",
  necessityLevel: null,
  boxName: null,
  source: "telegram_agent",
} as const;

test("rejeita valores inválidos e preserva centavos exatos na apresentação", () => {
  for (const amount of invalidAmounts) assert.equal(normalizeCents(amount), null);
  for (const [amount, cents] of [[0.01, 1], [10.10, 1010], [19.99, 1999]] as const) {
    assert.equal(normalizeCents(amount), cents);
    assert.match(formatCents(cents), new RegExp(`\\b${Math.floor(cents / 100)},${String(cents % 100).padStart(2, "0")}$`));
  }
  assert.equal(parseMoneyToken("1.234,56"), 1234.56);
  for (const token of ["1.234", "1.005", "1,000.12", "-10", "1e2", "90071992547409.91"]) {
    assert.equal(parseMoneyToken(token), null);
  }
});

test("fallback não extrai números parciais de formatos inválidos", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("Network forbidden"); });
  const classifier = new FinancialTextClassifier(new GeminiService(""));
  for (const text of ["gastei -10", "gastei -R$ 10", "paguei R$ (10)", "gastei 1,005", "gastei 1.005", "gastei 10 ou 20"]) {
    assert.notEqual((await classifier.classify(text)).status, "valid", text);
  }
  const valid = await classifier.classify("gastei 19.99 com lanche");
  assert.equal(valid.status, "valid");
  if (valid.status === "valid") assert.equal(valid.classification.amount, 19.99);
  assert.equal(fetch.mock.callCount(), 0);
});

test("Gemini rejeita valor explícito inválido mesmo com fallback disponível", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("Network forbidden"); });
  const gemini = new GeminiService("synthetic-key");
  let raw = "";
  t.mock.method(gemini, "generateText", async () => `{"amount":${raw}}`);
  const classifier = new FinancialTextClassifier(gemini);
  for (raw of ["0", "-1", "1.005", "1e400", "19.9900000000000000001", '"19.99"']) {
    assert.equal((await classifier.classify("gastei 19,99")).status, "needs_confirmation");
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("o serviço não faz chamadas para valores monetários rejeitados", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("Network forbidden"); });
  const service = new SupabaseMovementService("https://synthetic.invalid", "synthetic-key");
  for (const amount of invalidAmounts) {
    assert.equal((await service.createMovement({ ...input, amount })).success, false);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

function response(data: unknown, status = 200) {
  return Response.json(data, { status });
}

test("lookup de proprietário ambíguo interrompe o fluxo antes do fallback", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => response([{ id: "owner-a" }, { id: "owner-b" }]));
  const service = new SupabaseMovementService("https://synthetic.invalid", "synthetic-key", "42:owner-b");
  const result = await service.createMovement(input);
  assert.equal(result.success, false);
  assert.match(result.error ?? "", /owner lookup failed/);
  assert.equal(fetch.mock.callCount(), 1);
});

test("falha de categoria interrompe fluxo sem criar fallback", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (url: URL) => {
    const request = new URL(url);
    if (request.pathname.endsWith("/app_users")) return response([{ id: "owner-a" }]);
    assert.ok(request.pathname.endsWith("/categories"));
    assert.equal(request.searchParams.get("owner_user_id"), "eq.owner-a");
    return response([{ id: "cat-a" }, { id: "cat-b" }]);
  });
  const result = await new SupabaseMovementService("https://synthetic.invalid", "synthetic-key").createMovement(input);
  assert.equal(result.error, "Category lookup failed");
  assert.equal(fetch.mock.callCount(), 2);
});

function mockFinancialDb(t: TestContext, mode: "success" | "timeout" | "compensate") {
  const writes: Array<{ table: string; method: string; owner: string | null; body: Record<string, unknown> }> = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    const request = new URL(url);
    const table = request.pathname.split("/").at(-1)!;
    const method = init.method ?? "GET";
    const owner = request.searchParams.get("owner_user_id");
    if (table === "app_users") return response([{ id: "owner-a" }]);
    if (method === "GET") {
      assert.equal(owner, "eq.owner-a");
      assert.notEqual(owner, "eq.owner-b");
      if (table === "categories") return response([{ id: "cat-a" }]);
      if (table === "payment_methods") return response([{ id: "pay-a", name: "Pix" }]);
      if (table === "boxes") return response([{ id: "box-a", current_amount_cents: 100 }]);
    }
    const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
    writes.push({ table, method, owner, body });
    if (table === "movements" && method === "POST" && mode === "timeout") {
      throw new DOMException("synthetic timeout", "TimeoutError");
    }
    if (table === "boxes" && method === "PATCH") return response([]);
    if (method === "DELETE") return new Response(null, { status: 204 });
    return response({ id: "synthetic-row" });
  });
  return {
    writes,
    service: new SupabaseMovementService("https://synthetic.invalid", "synthetic-key"),
  };
}

test("compensações e atualização de caixinha são limitadas ao proprietário", async (t) => {
  const { service, writes } = mockFinancialDb(t, "compensate");
  const result = await service.createMovement({ ...input, intent: "REGISTER_BOX_CONTRIBUTION", boxName: "demo" });
  assert.equal(result.outcome, "rejected");
  assert.deepEqual(writes.map(({ table, method, owner }) => [table, method, owner]), [
    ["movements", "POST", null], ["box_movements", "POST", null], ["boxes", "PATCH", "eq.owner-a"],
    ["box_movements", "DELETE", "eq.owner-a"], ["movements", "DELETE", "eq.owner-a"],
  ]);
  for (const write of writes.filter(({ method }) => method === "POST")) assert.equal(write.body.owner_user_id, "owner-a");
});

test("timeout após a tentativa de escrita fica indeterminado, sem repetir a escrita", async (t) => {
  const { service, writes } = mockFinancialDb(t, "timeout");
  const result = await service.createMovement(input);
  assert.equal(result.outcome, "unknown");
  assert.equal(writes.length, 1);
});

test("agente orienta conferir o histórico quando não consegue confirmar a escrita", async (t) => {
  const originalEnv = process.env;
  process.env = { ...originalEnv, SUPABASE_URL: "https://synthetic.invalid", SUPABASE_SERVICE_ROLE_KEY: "synthetic-key", TELEGRAM_ALLOWED_USER_IDS: "42" };
  t.after(() => { process.env = originalEnv; });
  const { service, writes } = mockFinancialDb(t, "timeout");
  const agent = new RodsAgent(undefined, new FinancialTextClassifier(new GeminiService("")), service);
  const result = await agent.respondWithResult(42, "gastei 19,99 com lanche", "42");
  assert.equal(result.supabaseSaved, false);
  assert.match(result.message, /Confira o histórico/);
  assert.doesNotMatch(result.message, /Tente novamente/);
  assert.equal(writes.length, 1);
});

test("registra os mesmos centavos apresentados, mesmo quando o feedback falha", async (t) => {
  const originalEnv = process.env;
  process.env = { ...originalEnv, SUPABASE_URL: "https://synthetic.invalid", SUPABASE_SERVICE_ROLE_KEY: "synthetic-key", TELEGRAM_ALLOWED_USER_IDS: "42" };
  t.after(() => { process.env = originalEnv; });
  const { service, writes } = mockFinancialDb(t, "success");
  const roast = new ContextualRoastGenerator();
  t.mock.method(roast, "generate", async () => { throw new Error("synthetic feedback failure"); });
  const agent = new RodsAgent(undefined, new FinancialTextClassifier(new GeminiService("")), service, roast);
  const result = await agent.respondWithResult(42, "gastei 19,99 com lanche", "42");
  assert.equal(result.supabaseSaved, true);
  assert.equal(writes[0]?.body.amount_cents, 1999);
  assert.match(result.message, /19,99/);
});

test("devseed exige ambiente de desenvolvimento e onboarding mantém start e reset", async (t) => {
  const originalEnv = process.env;
  process.env = { ...originalEnv, ENABLE_DEV_SEED: "true", NODE_ENV: "production" };
  t.after(() => { process.env = originalEnv; });
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("Network forbidden"); });
  const agent = new RodsAgent();
  assert.match(await agent.respond(42, "/devseed"), /desativado/);
  assert.match(await agent.respond(42, "/start"), /renda mensal/);
  assert.match(await agent.respond(42, "/status"), /ONBOARDING_IN_PROGRESS/);
  assert.match(await agent.respond(42, "/reset"), /reiniciada/);
  assert.equal(fetch.mock.callCount(), 0);
});
