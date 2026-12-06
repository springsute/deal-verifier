const CURRENCY_CODE = /^[A-Z]{3}$/;

export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export function parseMoney(raw: unknown): number | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0 || raw > 10_000_000) return null;
    return roundMoney(raw);
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(
    /(?:USD|EUR|GBP|US\$|\$|€|£)\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.(\d{1,2}))?|([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.(\d{1,2}))?\s*(?:USD|EUR|GBP)/i,
  );
  const whole = match?.[1] ?? match?.[3];
  if (!whole) {
    if (!/^[0-9]{1,3}(?:,[0-9]{3})*(?:\.\d{1,2})?$|^[0-9]+(?:\.\d{1,2})?$/.test(trimmed)) {
      return null;
    }
    const plain = Number(trimmed.replace(/,/g, ""));
    if (!Number.isFinite(plain) || plain < 0 || plain > 10_000_000) return null;
    return roundMoney(plain);
  }
  const fraction = match?.[2] ?? match?.[4] ?? "";
  const amount = Number(`${whole.replace(/,/g, "")}${fraction ? `.${fraction}` : ""}`);
  if (!Number.isFinite(amount) || amount < 0 || amount > 10_000_000) return null;
  return roundMoney(amount);
}

export function currencyFromText(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (/€|EUR/i.test(raw)) return "EUR";
  if (/£|GBP/i.test(raw)) return "GBP";
  if (/\$|USD/i.test(raw)) return "USD";
  const code = raw.trim().toUpperCase();
  return CURRENCY_CODE.test(code) ? code : null;
}

export function normalizeCurrency(raw: string | null | undefined, fallback = "USD"): string {
  const code = currencyFromText(raw) ?? (raw ? raw.trim().toUpperCase() : "");
  return CURRENCY_CODE.test(code) ? code : fallback;
}

export function formatMoney(amount: number, currency = "USD"): string {
  const code = normalizeCurrency(currency);
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
    }).format(amount);
  } catch {
    return `$${amount.toFixed(2)}`;
  }
}
