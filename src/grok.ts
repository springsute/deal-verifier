import { formatMoney } from "./money.ts";
import type { ProductFacts, Verdict } from "./types.ts";
import { verdictFromResponse } from "./verdict.ts";

export const DEFAULT_GROK_MODEL = "grok-4.7";
export const DEFAULT_XAI_BASE_URL = "https://api.x.ai/v1";

export const VERDICT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    verdict: {
      type: "string",
      enum: ["Great deal", "Fair", "Not a real deal"],
    },
    score: { type: "integer", minimum: 0, maximum: 100 },
    reasoning: { type: "string", minLength: 1, maxLength: 800 },
    redFlags: {
      type: "array",
      maxItems: 6,
      items: { type: "string", maxLength: 240 },
    },
    tips: {
      type: "array",
      maxItems: 6,
      items: { type: "string", maxLength: 240 },
    },
    comparedPrices: {
      type: "array",
      maxItems: 6,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          retailer: { type: "string" },
          price: { type: "number" },
          url: { type: "string" },
          note: { type: "string" },
        },
        required: ["retailer", "price", "url"],
      },
    },
  },
  required: ["verdict", "score", "reasoning", "redFlags", "tips", "comparedPrices"],
} as const;

const INSTRUCTIONS = [
  "You are Deal Verifier, a careful shopping analyst.",
  "Judge whether the current price is a genuinely good deal compared with what the product actually sells for now.",
  "Do not trust an advertised was/list price until web search supports it. Inflated anchors, fake urgency, and third-party sellers are red flags.",
  "Use web search. Put prices you rely on in comparedPrices with the page URL. If you cannot find a comparable price, say so and do not invent one.",
  "Verdict must be exactly one of: Great deal, Fair, Not a real deal.",
  "Score 0-100. 100 is an unusually strong confirmed price. 0 is a misleading offer.",
  "Keep reasoning to a few sentences. Tips can include waiting for a holiday sale when the discount is weak.",
  "Return only JSON matching the schema.",
].join(" ");

export function buildDealInput(product: ProductFacts): string {
  const lines = [
    "Judge this product listing.",
    `Name: ${product.name}`,
    `Current price: ${formatMoney(product.price, product.currency)}`,
    product.listPrice == null
      ? "Advertised was/list price: none shown"
      : `Advertised was/list price: ${formatMoney(product.listPrice, product.currency)}`,
    `Seller: ${product.seller ?? "unknown"}`,
    `Page retailer: ${product.retailer ?? "unknown"}`,
    `Page URL: ${product.url ?? "not provided"}`,
    product.signals.length
      ? `Signals noticed on the page:\n- ${product.signals.join("\n- ")}`
      : "Signals noticed on the page: none",
  ];
  return lines.join("\n");
}

export interface GrokRequestBody {
  model: string;
  instructions: string;
  input: Array<{ role: "user"; content: string }>;
  tools: Array<{ type: "web_search"; user_location?: { type: "approximate"; country: string } }>;
  text: {
    format: {
      type: "json_schema";
      name: "deal_verdict";
      strict: true;
      schema: typeof VERDICT_SCHEMA;
    };
  };
  include: ["no_inline_citations"];
}

export function buildGrokRequest(product: ProductFacts, model = DEFAULT_GROK_MODEL): GrokRequestBody {
  const tool: GrokRequestBody["tools"][number] = { type: "web_search" };
  if (product.currency === "USD") {
    tool.user_location = { type: "approximate", country: "US" };
  }
  return {
    model,
    instructions: INSTRUCTIONS,
    input: [{ role: "user", content: buildDealInput(product) }],
    tools: [tool],
    include: ["no_inline_citations"],
    text: {
      format: {
        type: "json_schema",
        name: "deal_verdict",
        strict: true,
        schema: VERDICT_SCHEMA,
      },
    },
  };
}

export class GrokError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GrokError";
  }
}

function safeApiMessage(status: number, body: string): string {
  const clipped = body.replace(/xai-[A-Za-z0-9_-]+/g, "[redacted]").replace(/\s+/g, " ").trim().slice(0, 240);
  return clipped
    ? `Grok returned HTTP ${status}: ${clipped}`
    : `Grok returned HTTP ${status}.`;
}

export async function judgeWithGrok(
  product: ProductFacts,
  options: {
    apiKey: string;
    model?: string;
    baseUrl?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<Verdict> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = (options.baseUrl ?? DEFAULT_XAI_BASE_URL).replace(/\/$/, "");
  const model = options.model ?? DEFAULT_GROK_MODEL;
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/responses`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${options.apiKey}`,
      },
      body: JSON.stringify(buildGrokRequest(product, model)),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "request failed";
    throw new GrokError(`Could not reach the Grok API. ${message}`);
  }

  const body = await response.text();
  if (!response.ok) {
    throw new GrokError(safeApiMessage(response.status, body));
  }
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new GrokError("Grok returned a response that was not JSON.");
  }
  return verdictFromResponse(payload);
}
