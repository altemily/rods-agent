export function normalizeCents(amount: number): number | null {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const parts = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(amount));
  if (!parts) return null;
  const cents = Number(parts[1] + (parts[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

export function parseMoneyToken(token: string): number | null {
  // Ungrouped decimal amounts or explicitly grouped Brazilian amounts with cents.
  const decimal = /^\d+(?:[,.]\d{1,2})?$/;
  const grouped = /^\d{1,3}(?:\.\d{3})+,\d{1,2}$/;
  if (!decimal.test(token) && !grouped.test(token)) return null;
  const canonical = (grouped.test(token) ? token.replace(/\./g, "") : token).replace(",", ".");
  const value = Number(canonical);
  const digits = canonical.split(".");
  const expected = BigInt(digits[0] ?? "0") * 100n + BigInt((digits[1] ?? "").padEnd(2, "0"));
  const cents = normalizeCents(value);
  return cents !== null && BigInt(cents) === expected ? value : null;
}

export function formatCents(cents: number): string {
  const whole = BigInt(cents) / 100n;
  const fraction = String(cents % 100).padStart(2, "0");
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" })
    .formatToParts(whole)
    .map((part) => part.type === "fraction" ? fraction : part.value)
    .join("");
}
