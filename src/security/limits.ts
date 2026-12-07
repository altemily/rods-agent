export const MAX_TEXT_LENGTH = 4096;
export const MAX_WEBHOOK_BYTES = 256 * 1024;
export const MAX_GEMINI_RESPONSE_BYTES = 128 * 1024;

export function hasValidTextLength(text: string): boolean {
  // Check UTF-16 length first to bound work before counting Unicode code points.
  return text.length <= MAX_TEXT_LENGTH * 2 && Array.from(text).length <= MAX_TEXT_LENGTH;
}

export function requestTimeout(value: string | undefined, fallback: number): AbortSignal {
  const ms = Number(value);
  return AbortSignal.timeout(Number.isInteger(ms) && ms >= 1 && ms <= 60_000 ? ms : fallback);
}
