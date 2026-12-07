import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { checkDeal } from "../src/analyze.ts";
import { buildGrokRequest, judgeWithGrok } from "../src/grok.ts";
import { assertPublicHttpUrl } from "../src/ssrf.ts";
import type { ProductFacts } from "../src/types.ts";

const product: ProductFacts = {
  name: "Trail Mug",
  price: 18,
  listPrice: 24,
  currency: "USD",
  seller: "REI",
  retailer: "REI",
  url: "https://www.rei.com/product/trail-mug",
  signals: [],
  source: "meta",
};

test("the Grok request asks for web search and a structured verdict", () => {
  const body = buildGrokRequest(product);
  assert.equal(body.model, "grok-4.7");
  assert.equal(body.tools[0]?.type, "web_search");
  assert.equal(body.tools[0]?.user_location?.country, "US");
  assert.equal(body.text.format.name, "deal_verdict");
  assert.match(body.input[0]?.content ?? "", /Trail Mug/);
  assert.match(body.input[0]?.content ?? "", /\$18\.00/);
  assert.match(body.instructions, /web search/i);
});

test("judgeWithGrok posts to the Responses API and keeps the cited sources", async () => {
  let auth = "";
  let path = "";
  let sent = "";
  const server = createServer(async (req, res) => {
    auth = String(req.headers.authorization ?? "");
    path = req.url ?? "";
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    sent = Buffer.concat(chunks).toString("utf8");
    const verdict = {
      verdict: "Fair",
      score: 61,
      reasoning: "Other stores are close to this price.",
      redFlags: [],
      tips: ["Wait for a holiday sale if you can."],
      comparedPrices: [{ retailer: "Best Buy", price: 19, url: "https://www.bestbuy.com/site/mug" }],
    };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        citations: ["https://www.bestbuy.com/site/mug"],
        output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(verdict) }] }],
      }),
    );
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const verdict = await judgeWithGrok(product, {
      apiKey: "test-key",
      baseUrl: `http://127.0.0.1:${port}/v1`,
    });
    const body = JSON.parse(sent) as { tools: Array<{ type: string }> };
    assert.equal(path, "/v1/responses");
    assert.equal(auth, "Bearer test-key");
    assert.equal(body.tools[0]?.type, "web_search");
    assert.equal(verdict.verdict, "Fair");
    assert.equal(verdict.citations[0]?.url, "https://www.bestbuy.com/site/mug");
    assert.equal(JSON.stringify(verdict).includes("test-key"), false);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("a page with no price asks for the details instead of inventing one", async () => {
  const html = "<html><head><title>Mystery box</title></head><body><p>Add to cart</p></body></html>";
  const result = await checkDeal(
    { url: "https://shop.example/item" },
    {
      mode: "mock",
      lookup: async () => [{ address: "23.45.67.89", family: 4 }],
      fetchImpl: async () => new Response(html, { status: 200, headers: { "content-type": "text/html" } }),
    },
  );
  assert.equal(result.status, "needs_input");
  if (result.status !== "needs_input") return;
  assert.equal(result.product.name, "Mystery box");
  assert.equal(result.product.price, null);
});

test("private and non-http URLs are refused before a fetch", async () => {
  await assert.rejects(() => assertPublicHttpUrl("http://127.0.0.1/latest"), /can't be fetched/);
  await assert.rejects(() => assertPublicHttpUrl("http://169.254.169.254/latest"), /can't be fetched/);
  await assert.rejects(() => assertPublicHttpUrl("http://localhost/secret"), /can't be fetched/);
  await assert.rejects(() => assertPublicHttpUrl("file:///etc/passwd"), /http/);
  await assert.rejects(
    () => assertPublicHttpUrl("https://evil.test/p", async () => [{ address: "10.1.2.3", family: 4 }]),
    /can't be fetched/,
  );
  const safe = await assertPublicHttpUrl(
    "https://www.bestbuy.com/site/product",
    async () => [{ address: "23.45.67.89", family: 4 }],
  );
  assert.equal(safe.hostname, "www.bestbuy.com");
  await assert.rejects(
    () => checkDeal({ url: "http://192.168.1.20/router" }, { mode: "mock" }),
    /can't be fetched/,
  );
});
