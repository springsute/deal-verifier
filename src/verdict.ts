import { parseMoney } from "./money.ts";
import { VERDICT_LABELS, type Citation, type ComparedPrice, type Verdict, type VerdictLabel } from "./types.ts";

export class VerdictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VerdictError";
  }
}

const ALIASES: Record<string, VerdictLabel> = {
  "great deal": "Great deal",
  great_deal: "Great deal",
  great: "Great deal",
  good: "Great deal",
  fair: "Fair",
  okay: "Fair",
  ok: "Fair",
  average: "Fair",
  "not a real deal": "Not a real deal",
  not_a_real_deal: "Not a real deal",
  "not a deal": "Not a real deal",
  no: "Not a real deal",
  bad: "Not a real deal",
  poor: "Not a real deal",
};

export function normalizeVerdictLabel(raw: unknown): VerdictLabel {
  if (typeof raw !== "string") {
    throw new VerdictError("Verdict was missing a label.");
  }
  const key = raw.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  const compact = key.replace(/ /g, "_");
  const label = ALIASES[key] ?? ALIASES[compact];
  if (!label || !VERDICT_LABELS.includes(label)) {
    throw new VerdictError(`Unrecognized verdict "${raw}".`);
  }
  return label;
}

function cleanStringList(raw: unknown, limit: number): string[] {
  const items = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  const cleaned: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") continue;
    const text = item.replace(/\s+/g, " ").trim().slice(0, 280);
    if (!text || cleaned.includes(text)) continue;
    cleaned.push(text);
    if (cleaned.length >= limit) break;
  }
  return cleaned;
}

function cleanReasoning(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new VerdictError("Verdict was missing its reasoning.");
  }
  return raw
    .replace(/\[\[(\d+)\]\]\((https?:\/\/[^)\s]+)\)/g, "[$1]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1000);
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function cleanComparedPrices(raw: unknown): ComparedPrice[] {
  if (!Array.isArray(raw)) return [];
  const prices: ComparedPrice[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const retailer = typeof record.retailer === "string" ? record.retailer.trim().slice(0, 80) : "";
    const url = typeof record.url === "string" ? record.url.trim() : "";
    const price = parseMoney(record.price);
    if (!retailer || price == null || !isHttpUrl(url)) continue;
    const note = typeof record.note === "string" ? record.note.trim().slice(0, 160) : "";
    prices.push(note ? { retailer, price, url, note } : { retailer, price, url });
    if (prices.length >= 6) break;
  }
  return prices;
}

export function normalizeVerdict(raw: unknown): Verdict {
  if (!raw || typeof raw !== "object") {
    throw new VerdictError("Verdict was not a JSON object.");
  }
  const record = raw as Record<string, unknown>;
  const scoreRaw = typeof record.score === "string" ? Number(record.score) : record.score;
  if (typeof scoreRaw !== "number" || !Number.isFinite(scoreRaw)) {
    throw new VerdictError("Verdict was missing a numeric score.");
  }
  const score = Math.max(0, Math.min(100, Math.round(scoreRaw)));
  return {
    verdict: normalizeVerdictLabel(record.verdict),
    score,
    reasoning: cleanReasoning(record.reasoning),
    redFlags: cleanStringList(record.redFlags ?? record.red_flags, 8),
    tips: cleanStringList(record.tips, 8),
    comparedPrices: cleanComparedPrices(record.comparedPrices ?? record.compared_prices),
    citations: [],
  };
}

export function labelForScore(score: number): VerdictLabel {
  if (score >= 70) return "Great deal";
  if (score >= 45) return "Fair";
  return "Not a real deal";
}

function citationTitle(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const title = value.trim().slice(0, 160);
  return title || undefined;
}

export function collectCitations(payload: unknown, compared: ComparedPrice[] = []): Citation[] {
  const found: Citation[] = [];
  const seen = new Set<string>();
  const add = (url: unknown, title?: string) => {
    if (typeof url !== "string" || !isHttpUrl(url) || seen.has(url)) return;
    seen.add(url);
    found.push(title ? { url, title } : { url });
  };

  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    if (Array.isArray(record.citations)) {
      for (const citation of record.citations) {
        if (typeof citation === "string") add(citation);
        else if (citation && typeof citation === "object") {
          const item = citation as Record<string, unknown>;
          add(item.url, citationTitle(item.title));
        }
      }
    }
    const output = Array.isArray(record.output) ? record.output : [];
    for (const item of output) {
      if (!item || typeof item !== "object") continue;
      const content = (item as Record<string, unknown>).content;
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        const annotations = (block as Record<string, unknown>).annotations;
        if (!Array.isArray(annotations)) continue;
        for (const annotation of annotations) {
          if (!annotation || typeof annotation !== "object") continue;
          const mark = annotation as Record<string, unknown>;
          if (mark.type !== "url_citation") continue;
          add(mark.url, citationTitle(mark.title));
        }
      }
    }
  }

  for (const price of compared) add(price.url, price.retailer);
  return found.slice(0, 12);
}

export function extractOutputText(payload: unknown): string {
  if (!payload || typeof payload !== "object") {
    throw new VerdictError("Grok returned an empty response.");
  }
  const output = (payload as Record<string, unknown>).output;
  if (!Array.isArray(output)) {
    throw new VerdictError("Grok returned a response without output text.");
  }
  const chunks: string[] = [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (record.type !== "message" || !Array.isArray(record.content)) continue;
    for (const block of record.content) {
      if (!block || typeof block !== "object") continue;
      const content = block as Record<string, unknown>;
      if (content.type === "output_text" && typeof content.text === "string") {
        chunks.push(content.text);
      }
    }
  }
  const text = chunks.join("\n").trim();
  if (!text) throw new VerdictError("Grok returned a response without output text.");
  return text;
}

export function parseModelJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? text).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    throw new VerdictError("Grok's verdict was not valid JSON.");
  }
}

export function verdictFromResponse(payload: unknown): Verdict {
  const parsed = normalizeVerdict(parseModelJson(extractOutputText(payload)));
  return {
    ...parsed,
    citations: collectCitations(payload, parsed.comparedPrices),
  };
}
