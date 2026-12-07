import { MAX_GEMINI_RESPONSE_BYTES, requestTimeout } from "../security/limits";

async function readResponse(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Gemini response has no body");

  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_GEMINI_RESPONSE_BYTES) {
        void reader.cancel().catch(() => {});
        throw new Error("Gemini response too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
}

export class GeminiService {
  constructor(
    private readonly apiKey = process.env.GEMINI_API_KEY,
    private readonly model = process.env.GEMINI_MODEL ?? "gemini-2.5-flash",
  ) {}

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  async generateText(prompt: string): Promise<string> {
    console.info("[RODS][Gemini]", {
      stage: "gemini-service",
      hasApiKey: this.isConfigured(),
    });

    if (!this.apiKey) {
      console.error("[RODS][Gemini]", {
        stage: "gemini-service",
        hasApiKey: this.isConfigured(),
        error: {
          name: "ConfigurationError",
          message: "GEMINI_API_KEY is not configured",
        },
      });

      throw new Error("GEMINI_API_KEY is not configured");
    }

    let response: Response;

    try {
      response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`,
        {
          method: "POST",
          signal: requestTimeout(process.env.GEMINI_TIMEOUT_MS, 10_000),
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": this.apiKey,
          },
          body: JSON.stringify({
            contents: [
              {
                role: "user",
                parts: [{ text: prompt }],
              },
            ],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 4096,
              responseMimeType: "application/json",
            },
          }),
        },
      );
    } catch {
      console.error("[RODS][Gemini]", {
        stage: "gemini-service",
        hasApiKey: this.isConfigured(),
        category: "network",
      });

      throw new Error("Gemini network request failed");
    }

    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      console.error("[RODS][Gemini]", {
        stage: "gemini-service",
        hasApiKey: this.isConfigured(),
        status: response.status,
        error: {
          name: "GeminiHttpError",
          message: "Gemini request failed",
        },
      });

      throw new Error("Gemini request failed");
    }

    const payload = (await readResponse(response)) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string;
          }>;
        };
      }>;
    };

    const text = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
    return typeof text === "string" ? text : "";
  }
}
