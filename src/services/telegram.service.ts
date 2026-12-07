import { requestTimeout } from "../security/limits";

export class TelegramService {
  constructor(private readonly botToken = process.env.TELEGRAM_BOT_TOKEN) {}

  async sendMessage(chatId: string | number, text: string): Promise<void> {
    if (!this.botToken) {
      throw new Error("TELEGRAM_BOT_TOKEN is not configured");
    }

    const response = await fetch(`https://api.telegram.org/bot${this.botToken}/sendMessage`, {
      method: "POST",
      signal: requestTimeout(process.env.TELEGRAM_TIMEOUT_MS, 5_000),
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        chat_id: chatId,
        text,
      }),
    });

    void response.body?.cancel().catch(() => {});
    if (!response.ok) throw new Error("Failed to send Telegram message");
  }
}
