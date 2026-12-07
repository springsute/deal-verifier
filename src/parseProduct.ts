import { currencyFromText, parseMoney } from "./money.ts";
import type { PriceSource, ProductDraft } from "./types.ts";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
};

const RETAILERS: Array<[RegExp, string]> = [
  [/(^|\.)amazon\./i, "Amazon"],
  [/(^|\.)bestbuy\./i, "Best Buy"],
  [/(^|\.)target\./i, "Target"],
  [/(^|\.)walmart\./i, "Walmart"],
  [/(^|\.)costco\./i, "Costco"],
  [/(^|\.)newegg\./i, "Newegg"],
  [/(^|\.)homedepot\./i, "Home Depot"],
  [/(^|\.)lowes\./i, "Lowe's"],
  [/(^|\.)ebay\./i, "eBay"],
  [/(^|\.)bhphotovideo\./i, "B&H"],
];

const URGENCY_PATTERNS: RegExp[] = [
  /only\s+\d+\s+left(?:\s+in\s+stock)?/i,
  /today\s+only/i,
  /ends\s+(?:tonight|today|soon)/i,
  /limited[-\s]time/i,
  /while\s+supplies\s+last/i,
  /almost\s+gone/i,
  /act\s+now/i,
];

export function decodeHtml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, body: string) => {
    if (body.startsWith("#")) {
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return full;
      try {
        return String.fromCodePoint(code);
      } catch {
        return full;
      }
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? full;
  });
}

export function retailerFromUrl(pageUrl: string | null | undefined): string | null {
  if (!pageUrl) return null;
  try {
    const host = new URL(pageUrl).hostname.toLowerCase();
    for (const [pattern, name] of RETAILERS) {
      if (pattern.test(host)) return name;
    }
    return host.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "");
}

function namesMatch(seller: string, retailer: string): boolean {
  const left = slug(seller);
  const right = slug(retailer);
  if (!left || !right) return false;
  return left.includes(right) || right.includes(left);
}

export function thirdPartySignal(seller: string | null, retailer: string | null): string | null {
  if (!seller || !retailer || namesMatch(seller, retailer)) return null;
  return `Third-party seller: ${seller}`;
}

function readAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([:@\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  for (const match of tag.matchAll(pattern)) {
    const key = match[1]?.toLowerCase();
    if (!key) continue;
    attrs[key] = decodeHtml(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
}

function visibleText(html: string): string {
  return decodeHtml(
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " "),
  ).trim();
}

function collectJsonLd(html: string): unknown[] {
  const nodes: unknown[] = [];
  const pattern = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(pattern)) {
    let raw = match[1]?.trim() ?? "";
    raw = raw.replace(/^<!--|-->$/g, "").replace(/^<!\[CDATA\[|\]\]>$/g, "").trim();
    if (!raw) continue;
    try {
      nodes.push(JSON.parse(raw));
    } catch {
      // Ignore broken blocks and keep looking.
    }
  }
  return nodes;
}

function flattenNodes(value: unknown, acc: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (!value) return acc;
  if (Array.isArray(value)) {
    for (const entry of value) flattenNodes(entry, acc);
    return acc;
  }
  if (typeof value === "object") {
    const node = value as Record<string, unknown>;
    acc.push(node);
    if ("@graph" in node) flattenNodes(node["@graph"], acc);
  }
  return acc;
}

function typeNames(node: Record<string, unknown>): string[] {
  const raw = node["@type"];
  const list = Array.isArray(raw) ? raw : [raw];
  return list
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.toLowerCase().replace(/^https?:\/\/schema\.org\//, ""));
}

function isType(node: Record<string, unknown>, expected: string): boolean {
  return typeNames(node).some((name) => name === expected || name.endsWith(`/${expected}`));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function sellerName(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return decodeHtml(value.trim());
  const record = asRecord(value);
  if (!record) return null;
  if (typeof record.name === "string" && record.name.trim()) return decodeHtml(record.name.trim());
  return null;
}

function priceTypeOf(value: unknown): string {
  if (typeof value === "string") return value.toLowerCase();
  const record = asRecord(value);
  if (record && typeof record["@id"] === "string") return record["@id"].toLowerCase();
  return "";
}

interface OfferPrices {
  price: number | null;
  listPrice: number | null;
  currency: string | null;
  seller: string | null;
}

function readOffer(offer: Record<string, unknown>): OfferPrices {
  const specs = offer.priceSpecification;
  const specList = Array.isArray(specs) ? specs : specs ? [specs] : [];
  let sale: number | null = null;
  let list: number | null = null;
  let currency = currencyFromText(typeof offer.priceCurrency === "string" ? offer.priceCurrency : null);

  for (const spec of specList) {
    const record = asRecord(spec);
    if (!record) continue;
    const amount = parseMoney(record.price);
    const kind = priceTypeOf(record.priceType);
    const specCurrency = currencyFromText(typeof record.priceCurrency === "string" ? record.priceCurrency : null);
    currency ??= specCurrency;
    if (amount == null) continue;
    if (kind.includes("listprice") || kind.includes("strikethrough") || kind.includes("msrp")) {
      list = amount;
    } else if (kind.includes("saleprice") || kind.includes("invoiceprice")) {
      sale = amount;
    } else if (sale == null) {
      sale = amount;
    }
  }

  const direct = parseMoney(offer.price ?? offer.lowPrice);
  if (sale == null) sale = direct;
  currency ??= currencyFromText(typeof offer.priceCurrency === "string" ? offer.priceCurrency : null);

  return {
    price: sale,
    listPrice: list,
    currency,
    seller: sellerName(offer.seller) ?? sellerName(offer.offeredBy),
  };
}

interface StructuredHit {
  name: string | null;
  price: number | null;
  listPrice: number | null;
  currency: string | null;
  seller: string | null;
}

function fromJsonLd(html: string): StructuredHit | null {
  const nodes = collectJsonLd(html).flatMap((node) => flattenNodes(node));
  const products = nodes.filter((node) => isType(node, "product"));
  let fallback: StructuredHit | null = null;

  for (const product of products) {
    const name = typeof product.name === "string" ? decodeHtml(product.name.trim()) : null;
    const offersRaw = product.offers;
    const offers = Array.isArray(offersRaw) ? offersRaw : offersRaw ? [offersRaw] : [];
    let price: number | null = null;
    let listPrice: number | null = null;
    let currency: string | null = null;
    let seller: string | null = null;

    for (const offer of offers) {
      const record = asRecord(offer);
      if (!record) continue;
      if (isType(record, "aggregateoffer")) {
        const nested = record.offers;
        const nestedOffers = Array.isArray(nested) ? nested : nested ? [nested] : [];
        for (const child of nestedOffers) {
          const childRecord = asRecord(child);
          if (!childRecord) continue;
          const read = readOffer(childRecord);
          price ??= read.price;
          listPrice ??= read.listPrice;
          currency ??= read.currency;
          seller ??= read.seller;
        }
        price ??= parseMoney(record.lowPrice ?? record.price);
        currency ??= currencyFromText(typeof record.priceCurrency === "string" ? record.priceCurrency : null);
      } else {
        const read = readOffer(record);
        price ??= read.price;
        listPrice ??= read.listPrice;
        currency ??= read.currency;
        seller ??= read.seller;
      }
    }

    const hit: StructuredHit = { name, price, listPrice, currency, seller };
    if (hit.name && hit.price != null) return hit;
    fallback ??= hit.name || hit.price != null ? hit : fallback;
  }
  return fallback;
}

function metaMap(html: string): Map<string, string> {
  const map = new Map<string, string>();
  const pattern = /<meta\b[^>]*>/gi;
  for (const match of html.matchAll(pattern)) {
    const attrs = readAttributes(match[0] ?? "");
    const key = attrs.property || attrs.name || attrs.itemprop;
    if (!key || !attrs.content) continue;
    map.set(key.toLowerCase(), attrs.content.trim());
  }
  return map;
}

function fromMeta(html: string): StructuredHit | null {
  const meta = metaMap(html);
  const name =
    meta.get("og:title") ||
    meta.get("twitter:title") ||
    meta.get("name") ||
    null;
  const price = parseMoney(
    meta.get("product:price:amount") ||
      meta.get("og:price:amount") ||
      meta.get("price") ||
      null,
  );
  const listPrice = parseMoney(
    meta.get("product:original_price:amount") ||
      meta.get("product:price:standard_amount") ||
      null,
  );
  const currency = currencyFromText(
    meta.get("product:price:currency") || meta.get("og:price:currency") || meta.get("pricecurrency"),
  );
  if (!name && price == null && listPrice == null) return null;
  return { name, price, listPrice, currency, seller: null };
}

function titleText(html: string): string | null {
  const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const text = match?.[1] ? decodeHtml(match[1]).replace(/\s+/g, " ").trim() : "";
  return text || null;
}

const AMOUNT = String.raw`\$\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.(\d{2}))?`;

function fromText(html: string): StructuredHit | null {
  const text = visibleText(html);
  if (!text) return null;
  const was = text.match(
    new RegExp(
      String.raw`(?:\bwas\b|\blist price\b|\bregular price\b|\bmsrp\b|\boriginally\b|\bcompare at\b)\s*[:\-]?\s*${AMOUNT}`,
      "i",
    ),
  );
  const now = text.match(
    new RegExp(String.raw`(?:\bnow\b|\bsale price\b|\bcurrent price\b|\bprice\b)\s*[:\-]?\s*${AMOUNT}`, "i"),
  );
  const listPrice = was ? parseMoney(`$${was[1]}${was[2] ? `.${was[2]}` : ""}`) : null;
  const price = now ? parseMoney(`$${now[1]}${now[2] ? `.${now[2]}` : ""}`) : null;
  const sold = text.match(
    /sold by\s+(.{2,80}?)(?=\s+(?:was|now|ships|fulfilled|price|\$)|$)/i,
  );
  const seller = sold?.[1]?.trim().replace(/[.,;:]+$/, "") || null;
  if (price == null && listPrice == null && !seller) return null;
  return {
    name: null,
    price,
    listPrice,
    currency: price != null || listPrice != null ? "USD" : null,
    seller,
  };
}

function urgencySignals(html: string): string[] {
  const text = visibleText(html);
  const found: string[] = [];
  for (const pattern of URGENCY_PATTERNS) {
    const match = text.match(pattern);
    if (!match?.[0]) continue;
    const label = `Urgency: ${match[0].replace(/\s+/g, " ")}`;
    if (!found.includes(label)) found.push(label);
  }
  return found.slice(0, 3);
}

function pickSource(parts: Array<PriceSource | null>): PriceSource {
  const used = new Set(parts.filter((part): part is PriceSource => part != null && part !== "none"));
  if (used.size === 0) return "none";
  if (used.size === 1) return [...used][0] ?? "none";
  return "mixed";
}

export function parseProductHtml(html: string, pageUrl?: string | null): ProductDraft {
  const structured = fromJsonLd(html);
  const meta = fromMeta(html);
  const text = fromText(html);
  const title = titleText(html);

  const name = structured?.name || meta?.name || title;
  const price = structured?.price ?? meta?.price ?? text?.price ?? null;
  const listPrice = structured?.listPrice ?? meta?.listPrice ?? text?.listPrice ?? null;
  const seller = structured?.seller || text?.seller || null;
  const currency =
    structured?.currency ||
    meta?.currency ||
    text?.currency ||
    (price != null ? "USD" : null);
  const retailer = retailerFromUrl(pageUrl);

  const nameSource: PriceSource | null = structured?.name ? "json-ld" : meta?.name ? "meta" : title ? "text" : null;
  const priceSource: PriceSource | null =
    structured?.price != null ? "json-ld" : meta?.price != null ? "meta" : text?.price != null ? "text" : null;
  const listSource: PriceSource | null =
    structured?.listPrice != null
      ? "json-ld"
      : meta?.listPrice != null
        ? "meta"
        : text?.listPrice != null
          ? "text"
          : null;

  const signals = urgencySignals(html);
  const sellerFlag = thirdPartySignal(seller, retailer);
  if (sellerFlag) signals.push(sellerFlag);

  return {
    name,
    price,
    listPrice,
    currency,
    seller,
    retailer,
    url: pageUrl ?? null,
    signals,
    source: pickSource([nameSource, priceSource, listSource]),
  };
}

export function draftIsComplete(draft: ProductDraft): draft is ProductDraft & {
  name: string;
  price: number;
} {
  return Boolean(draft.name && draft.name.trim()) && draft.price != null && draft.price > 0;
}
