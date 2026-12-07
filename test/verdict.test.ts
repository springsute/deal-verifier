import assert from "node:assert/strict";
import test from "node:test";
import { checkDeal } from "../src/analyze.ts";
import { mockVerdict } from "../src/mockVerdict.ts";
import type { ProductFacts } from "../src/types.ts";
import { collectCitations, normalizeVerdict, verdictFromResponse } from "../src/verdict.ts";

function product(overrides: Partial<ProductFacts> = {}): ProductFacts {
  return {
    name: "Desk lamp",
    price: 70,
    listPrice: 100,
    currency: "USD",
    seller: null,
    retailer: "Target",
    url: "https://www.target.com/p/lamp",
    signals: [],
    source: "manual",
    ...overrides,
  };
}

test("a plausible markdown is a great deal in demo mode", () => {
  const verdict = mockVerdict(product());
  assert.equal(verdict.verdict, "Great deal");
  assert.equal(verdict.score, 84);
  assert.equal(verdict.redFlags.length, 0);
  assert.match(verdict.reasoning, /local heuristic/);
});

test("a small discount suggests waiting for a holiday sale", () => {
  const verdict = mockVerdict(product({ price: 95, listPrice: 100 }));
  assert.equal(verdict.verdict, "Fair");
  assert.equal(verdict.score, 50);
  assert.match(verdict.tips.join(" "), /holiday sale/i);
});

test("an inflated was price, urgency, and a third-party seller are not a real deal", () => {
  const verdict = mockVerdict(
    product({
      name: "Northwind 55-Inch QLED TV",
      price: 499,
      listPrice: 1999,
      seller: "Deals4You Marketplace",
      retailer: "market.example",
      signals: ["Urgency: Only 2 left", "Urgency: today only", "Third-party seller: Deals4You Marketplace"],
    }),
  );
  assert.equal(verdict.verdict, "Not a real deal");
  assert.equal(verdict.score, 26);
  assert.equal(verdict.redFlags.length, 3);
  assert.match(verdict.redFlags.join(" "), /inflated/);
  assert.match(verdict.redFlags.join(" "), /urgency/i);
  assert.match(verdict.redFlags.join(" "), /third-party/i);
  assert.match(verdict.tips.join(" "), /holiday sale/i);
});

test("normalizeVerdict clamps scores and accepts common label aliases", () => {
  const high = normalizeVerdict({
    verdict: "great_deal",
    score: 140,
    reasoning: "Confirmed below other stores.",
    redFlags: "none that matter",
    tips: ["Buy it if you need it."],
  });
  assert.equal(high.verdict, "Great deal");
  assert.equal(high.score, 100);
  assert.deepEqual(high.redFlags, ["none that matter"]);

  const low = normalizeVerdict({
    verdict: "not_a_real_deal",
    score: "-4",
    reasoning: "The anchor price is fiction.",
    red_flags: ["Inflated was price", "Inflated was price", ""],
    tips: [],
  });
  assert.equal(low.verdict, "Not a real deal");
  assert.equal(low.score, 0);
  assert.deepEqual(low.redFlags, ["Inflated was price"]);
});

test("normalizeVerdict rejects a response that has no reasoning", () => {
  assert.throws(
    () => normalizeVerdict({ verdict: "Fair", score: 50, reasoning: "   " }),
    /reasoning/,
  );
  assert.throws(() => normalizeVerdict({ verdict: "meh", score: 10, reasoning: "No." }), /Unrecognized/);
});

test("citations are collected and inline marks are removed from reasoning", () => {
  const payload = {
    citations: ["https://www.walmart.com/ip/example"],
    output: [
      {
        type: "message",
        content: [
          {
            type: "output_text",
            text: JSON.stringify({
              verdict: "Fair",
              score: 61.2,
              reasoning: "Other stores are close.[[1]](https://www.bestbuy.com/site/example)",
              redFlags: [],
              tips: ["Wait for a holiday sale if you can."],
              comparedPrices: [
                { retailer: "Best Buy", price: "279.00", url: "https://www.bestbuy.com/site/example" },
                { retailer: "Missing", price: 10, url: "javascript:alert(1)" },
              ],
            }),
            annotations: [
              { type: "url_citation", url: "https://www.bestbuy.com/site/example", title: "1" },
            ],
          },
        ],
      },
    ],
  };
  const verdict = verdictFromResponse(payload);
  assert.equal(verdict.score, 61);
  assert.match(verdict.reasoning, /\[1\]/);
  assert.doesNotMatch(verdict.reasoning, /\[\[1\]\]/);
  assert.equal(verdict.comparedPrices.length, 1);
  assert.equal(verdict.comparedPrices[0]?.price, 279);
  const urls = verdict.citations.map((citation) => citation.url);
  assert.ok(urls.includes("https://www.walmart.com/ip/example"));
  assert.ok(urls.includes("https://www.bestbuy.com/site/example"));
  assert.equal(collectCitations({ citations: ["notaurl"] }).length, 0);
});

test("the sample page runs end to end in demo mode", async () => {
  const previous = process.env.XAI_API_KEY;
  const previousMode = process.env.DEAL_VERIFIER_MODE;
  delete process.env.XAI_API_KEY;
  delete process.env.DEAL_VERIFIER_MODE;
  try {
    const result = await checkDeal({ fixture: "northwind-tv" }, { mode: "mock" });
    assert.equal(result.status, "verdict");
    if (result.status !== "verdict") return;
    assert.equal(result.product.name, "Northwind 55-Inch QLED TV");
    assert.equal(result.product.price, 499);
    assert.equal(result.product.listPrice, 1999);
    assert.equal(result.verdict.verdict, "Not a real deal");
    assert.equal(result.verdict.mode, "mock");
    assert.equal(result.verdict.model, null);
    assert.equal(result.verdict.citations.length, 0);
  } finally {
    if (previous === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previous;
    if (previousMode === undefined) delete process.env.DEAL_VERIFIER_MODE;
    else process.env.DEAL_VERIFIER_MODE = previousMode;
  }
});
