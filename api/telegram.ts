import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { RodsAgent } from "../src/agent/rodsAgent";
import { TelegramService } from "../src/services/telegram.service";
import { hasValidTextLength, MAX_WEBHOOK_BYTES } from "../src/security/limits";

type VercelRequest = {
  method?: string;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
};

type VercelResponse = {
  status: (statusCode: number) => VercelResponse;
  json: (body: unknown) => void;
  setHeader: (name: string, value: string) => void;
};

const telegramUpdate = z.object({
  update_id: z.number().int().positive(),
  message: z.object({
    chat: z.object({ id: z.number().int().refine((id) => id !== 0), type: z.string() }),
    from: z.object({ id: z.number().int().positive() }).optional(),
    text: z.string().optional(),
  }).optional(),
});

const rodsAgent = new RodsAgent();

function getAllowedTelegramUserIds(): Set<string> {
  const rawAllowedIds = process.env.TELEGRAM_ALLOWED_USER_IDS ?? "";

  return new Set(
    rawAllowedIds
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
}

function isAuthorizedTelegramUser(userId: string | undefined): boolean {
  if (!userId) {
    return false;
  }

  const allowedUserIds = getAllowedTelegramUserIds();

  if (allowedUserIds.size === 0) {
    console.error(
      "TELEGRAM_ALLOWED_USER_IDS não configurado. Bloqueando acesso por segurança.",
    );

    return false;
  }

  return allowedUserIds.has(userId);
}

function isDevelopment(): boolean {
  return process.env.NODE_ENV !== "production";
}

function logDevelopment(message: string, metadata?: Record<string, unknown>): void {
  if (!isDevelopment()) {
    return;
  }

  console.log(`[RODS][Telegram] ${message}`, metadata ?? {});
}

function getHeader(
  headers: VercelRequest["headers"],
  name: string,
): string | undefined {
  const matches = Object.entries(headers ?? {}).filter(([key]) => key.toLowerCase() === name.toLowerCase());
  const value = matches.length === 1 ? matches[0]?.[1] : undefined;
  return typeof value === "string" ? value : undefined;
}

function isAuthorizedWebhook(req: VercelRequest): boolean {
  const configuredSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const receivedSecret = getHeader(
    req.headers,
    "X-Telegram-Bot-Api-Secret-Token",
  );

  logDevelopment("Webhook auth metadata", {
    hasSecretHeader: Boolean(receivedSecret),
    hasConfiguredSecret: Boolean(configuredSecret),
  });

  const validSecret = /^[A-Za-z0-9_-]{1,256}$/;
  if (!configuredSecret || !receivedSecret ||
      !validSecret.test(configuredSecret) || !validSecret.test(receivedSecret)) {
    return false;
  }
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(receivedSecret), digest(configuredSecret));
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  logDevelopment("Received request");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!isAuthorizedWebhook(req)) {
    return res.status(401).json({ ok: false, error: "Unauthorized webhook" });
  }

  const contentType = getHeader(req.headers, "content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    return res.status(415).json({ ok: false, error: "Expected application/json" });
  }

  const length = getHeader(req.headers, "content-length");
  if (length && /^\d+$/.test(length) && Number(length) > MAX_WEBHOOK_BYTES) {
    return res.status(413).json({ ok: false, error: "Payload too large" });
  }

  let body: unknown = req.body;
  try {
    const serialized = typeof body === "string" ? body : JSON.stringify(body);
    if (serialized === undefined) {
      return res.status(400).json({ ok: false, error: "Invalid Telegram update" });
    }
    if (Buffer.byteLength(serialized) > MAX_WEBHOOK_BYTES) {
      return res.status(413).json({ ok: false, error: "Payload too large" });
    }
    if (typeof body === "string") body = JSON.parse(body);
  } catch {
    return res.status(400).json({ ok: false, error: "Invalid Telegram update" });
  }
  const parsed = telegramUpdate.safeParse(body);
  if (!parsed.success) {
    return res.status(400).json({ ok: false, error: "Invalid Telegram update" });
  }
  const message = parsed.data.message;
  if (!message) {
    return res.status(200).json({ ok: true, ignored: true });
  }
  if (message.chat.type !== "private") {
    return res.status(200).json({ ok: true, ignored: true });
  }

  const { chat: { id: chatId }, from, text } = message;
  const userId = from ? String(from.id) : undefined;
  if (!text?.trim()) {
    logDevelopment("Ignoring non-text Telegram update");

    return res.status(200).json({
      ok: true,
      handled: false,
      ignored: true,
      reason: "Non-text Telegram update",
    });
  }

  if (!hasValidTextLength(text)) {
    return res.status(413).json({ ok: false, error: "Text too large" });
  }

  if (!isAuthorizedTelegramUser(userId)) {
    console.warn("Tentativa de acesso não autorizado ao bot.");

    return res.status(200).json({
      ok: true,
      ignored: true,
      reason: "Unauthorized Telegram user",
    });
  }

  try {
    const telegramService = new TelegramService();
    const agentResult = await rodsAgent.respondWithResult(chatId, text, userId);

    logDevelopment("Agent result", {
      route: agentResult.route,
      onboardingCompleted: agentResult.onboardingCompleted,
      intent: agentResult.intent,
      supabaseAttempted: agentResult.supabaseAttempted,
      supabaseSaved: agentResult.supabaseSaved,
    });

    try {
      await telegramService.sendMessage(chatId, agentResult.message);
    } catch {
      console.error("[RODS][Telegram] Failed to send reply", {
        supabaseSaved: agentResult.supabaseSaved,
      });
      return res.status(200).json({ ok: false, handled: true, error: "Failed to send Telegram reply" });
    }

    if (agentResult.supabaseAttempted && !agentResult.supabaseSaved) {
      logDevelopment("Supabase persistence failed", {
        route: agentResult.route,
        intent: agentResult.intent,
        supabaseAttempted: agentResult.supabaseAttempted,
        supabaseSaved: agentResult.supabaseSaved,
      });

      return res.status(200).json({
        ok: false,
        handled: true,
        error: "Failed to process Telegram update",
      });
    }
  } catch {
    console.error("[RODS][Telegram] Failed to process Telegram update");

    return res.status(200).json({
      ok: false,
      handled: true,
      error: "Failed to process Telegram update",
    });
  }

  return res.status(200).json({
    ok: true,
    handled: true,
  });
}
