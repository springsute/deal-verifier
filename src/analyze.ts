import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { grokModelFromEnv, hasApiKey } from "./env.ts";
import { FetchPageError, fetchProductPage } from "./fetchPage.ts";
import { GrokError, judgeWithGrok } from "./grok.ts";
import { mockVerdict } from "./mockVerdict.ts";
import { normalizeCurrency, parseMoney } from "./money.ts";
import { draftIsComplete, parseProductHtml, retailerFromUrl, thirdPartySignal } from "./parseProduct.ts";
import { UrlSafetyError, assertSafeUrlShape, type DnsLookup } from "./ssrf.ts";
import type { CheckResult, ProductDraft, ProductFacts, RunMode, Verdict } from "./types.ts";

const FIXTURES: Record<string, { file: string; url: string }> = {
  "northwind-tv": {
    file: "northwind-tv.html",
    url: "https://market.example/p/northwind-55-qled",
  },
};

export class CheckError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "CheckError";
    this.statusCode = statusCode;
  }
}

export interface CheckRequest {
  url?: unknown;
  fixture?: unknown;
  name?: unknown;
  price?: unknown;
  listPrice?: unknown;
  currency?: unknown;
  seller?: unknown;
}

export interface CheckDeps {
  fetchImpl?: typeof fetch;
  lookup?: DnsLookup;
  mode?: RunMode;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
}

function repoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
}

export function resolveMode(explicit?: RunMode, keyPresent = hasApiKey()): RunMode {
  if (explicit === "mock") return "mock";
  const env = process.env.DEAL_VERIFIER_MODE?.trim().toLowerCase();
  if (explicit === "live" || (explicit == null && env === "live")) {
    if (!keyPresent) {
      throw new CheckError(
        explicit === "live"
          ? "Live mode needs XAI_API_KEY in the environment."
          : "DEAL_VERIFIER_MODE=live needs XAI_API_KEY.",
        400,
      );
    }
    return "live";
  }
  if (env === "mock") return "mock";
  return keyPresent ? "live" : "mock";
}

function cleanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.replace(/\s+/g, " ").trim();
  return name ? name.slice(0, 200) : null;
}

function optionalText(raw: unknown, max: number): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
}

function emptyDraft(url: string | null): ProductDraft {
  return {
    name: null,
    price: null,
    listPrice: null,
    currency: null,
    seller: null,
    retailer: retailerFromUrl(url),
    url,
    signals: [],
    source: "none",
  };
}

function manualFacts(request: CheckRequest): ProductFacts | null {
  const name = cleanName(request.name);
  const priceProvided = request.price != null && request.price !== "";
  if (!name && !priceProvided) return null;
  if (!name) throw new CheckError("Enter the product name.");
  const price = parseMoney(request.price as never);
  if (!priceProvided || price == null || price <= 0) {
    throw new CheckError("Enter the current price as a number, like 499 or $499.00.");
  }
  const listProvided = request.listPrice != null && request.listPrice !== "";
  const listPrice = listProvided ? parseMoney(request.listPrice as never) : null;
  if (listProvided && listPrice == null) {
    throw new CheckError("The was/list price isn't a number.");
  }
  const seller = optionalText(request.seller, 120);
  const urlText = optionalText(request.url, 2000);
  let safeUrl: string | null = null;
  if (urlText) {
    try {
      safeUrl = assertSafeUrlShape(urlText).href;
    } catch (error) {
      if (error instanceof UrlSafetyError) throw new CheckError(error.message);
      throw new CheckError("That product link isn't a valid URL.");
    }
  }
  const retailer = retailerFromUrl(safeUrl);
  const signals: string[] = [];
  const sellerFlag = thirdPartySignal(seller, retailer);
  if (sellerFlag) signals.push(sellerFlag);
  return {
    name,
    price,
    listPrice,
    currency: normalizeCurrency(optionalText(request.currency, 12)),
    seller,
    retailer,
    url: safeUrl,
    signals,
    source: "manual",
  };
}

function loadFixture(id: string): ProductDraft {
  const fixture = FIXTURES[id];
  if (!fixture || !/^[a-z0-9-]+$/.test(id)) {
    throw new CheckError("Unknown sample page.");
  }
  const html = readFileSync(path.join(repoRoot(), "fixtures", fixture.file), "utf8");
  return parseProductHtml(html, fixture.url);
}

async function draftFromUrl(rawUrl: string, deps: CheckDeps): Promise<ProductDraft> {
  const page = await fetchProductPage(rawUrl, { fetchImpl: deps.fetchImpl, lookup: deps.lookup });
  return parseProductHtml(page.html, page.finalUrl);
}

function withMode(verdict: Verdict, mode: RunMode, model: string | null) {
  return { ...verdict, mode, model };
}

export async function checkDeal(request: CheckRequest, deps: CheckDeps = {}): Promise<CheckResult> {
  const keyPresent = Boolean((deps.apiKey ?? process.env.XAI_API_KEY)?.trim());
  const mode = resolveMode(deps.mode, keyPresent);
  let facts = manualFacts(request);
  let draft: ProductDraft | null = null;

  if (!facts) {
    const fixtureId = optionalText(request.fixture, 40);
    const url = optionalText(request.url, 2000);
    if (fixtureId) {
      draft = loadFixture(fixtureId);
    } else if (url) {
      try {
        draft = await draftFromUrl(url, deps);
      } catch (error) {
        if (error instanceof UrlSafetyError) throw new CheckError(error.message, 400);
        if (error instanceof FetchPageError) {
          return {
            status: "needs_input",
            mode,
            product: emptyDraft(url),
            message: `${error.message} Enter the name and price from the listing instead.`,
          };
        }
        throw error;
      }
    } else {
      throw new CheckError("Paste a product URL, or enter the product name and price.");
    }
  }

  if (!facts) {
    if (!draft || !draftIsComplete(draft)) {
      return {
        status: "needs_input",
        mode,
        product: draft ?? emptyDraft(optionalText(request.url, 2000)),
        message: "No price could be read from that page. Enter the product name and the price shown on the listing.",
      };
    }
    facts = {
      name: draft.name.trim(),
      price: draft.price,
      listPrice: draft.listPrice,
      currency: normalizeCurrency(draft.currency),
      seller: draft.seller,
      retailer: draft.retailer,
      url: draft.url,
      signals: draft.signals,
      source: draft.source,
    };
  }

  if (mode === "mock") {
    return { status: "verdict", mode, product: facts, verdict: withMode(mockVerdict(facts), "mock", null) };
  }

  const apiKey = deps.apiKey ?? process.env.XAI_API_KEY?.trim();
  if (!apiKey) throw new CheckError("Live mode needs XAI_API_KEY in the environment.", 400);

  try {
    const model = deps.model ?? grokModelFromEnv();
    const verdict = await judgeWithGrok(facts, {
      apiKey,
      model,
      baseUrl: deps.baseUrl,
      fetchImpl: deps.fetchImpl,
    });
    return { status: "verdict", mode: "live", product: facts, verdict: withMode(verdict, "live", model) };
  } catch (error) {
    if (error instanceof GrokError) throw new CheckError(error.message, 502);
    throw error;
  }
}

export function publicConfig(): { mode: RunMode; model: string; webSearch: boolean } {
  return {
    mode: resolveMode(),
    model: grokModelFromEnv(),
    webSearch: true,
  };
}
