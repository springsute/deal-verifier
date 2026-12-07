import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parseMoney } from "../src/money.ts";
import { parseProductHtml } from "../src/parseProduct.ts";

const fixture = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/northwind-tv.html"),
  "utf8",
);

test("parseMoney reads currency strings and plain amounts", () => {
  assert.equal(parseMoney("$1,299.00"), 1299);
  assert.equal(parseMoney("USD 19.99"), 19.99);
  assert.equal(parseMoney("499"), 499);
  assert.equal(parseMoney(12.5), 12.5);
  assert.equal(parseMoney("10-20"), null);
  assert.equal(parseMoney("not a price"), null);
  assert.equal(parseMoney(-5), null);
});

test("JSON-LD sale and list prices win over the visible text", () => {
  const product = parseProductHtml(fixture, "https://market.example/p/northwind-55-qled");
  assert.equal(product.name, "Northwind 55-Inch QLED TV");
  assert.equal(product.price, 499);
  assert.equal(product.listPrice, 1999);
  assert.equal(product.currency, "USD");
  assert.equal(product.seller, "Deals4You Marketplace");
  assert.equal(product.retailer, "market.example");
  assert.equal(product.source, "json-ld");
  assert.ok(product.signals.some((signal) => /only 2 left/i.test(signal)));
  assert.ok(product.signals.some((signal) => /today only/i.test(signal)));
  assert.ok(product.signals.some((signal) => signal.includes("Deals4You Marketplace")));
});

test("JSON-LD inside @graph is read, including HTML entities", () => {
  const html = `
    <html><head>
      <script type="application/ld+json">
        {"@graph":[{"@type":"Product","name":"Sony &amp; Co. Headphones","offers":{"@type":"Offer","price":"278.00","priceCurrency":"USD","seller":{"name":"Best Buy"}}}]}
      </script>
    </head><body></body></html>`;
  const product = parseProductHtml(html, "https://www.bestbuy.com/site/headphones");
  assert.equal(product.name, "Sony & Co. Headphones");
  assert.equal(product.price, 278);
  assert.equal(product.retailer, "Best Buy");
  assert.equal(product.signals.some((signal) => signal.startsWith("Third-party")), false);
});

test("an aggregate high price is not treated as a was price", () => {
  const html = `
    <script type="application/ld+json">
      {"@type":"Product","name":"Lamp","offers":{"@type":"AggregateOffer","lowPrice":"40.00","highPrice":"80.00","priceCurrency":"USD"}}
    </script>`;
  const product = parseProductHtml(html, "https://www.target.com/p/lamp");
  assert.equal(product.price, 40);
  assert.equal(product.listPrice, null);
  assert.equal(product.retailer, "Target");
});

test("broken JSON-LD falls through to product meta tags", () => {
  const html = `
    <html><head>
      <script type="application/ld+json">{ this is not json</script>
      <meta property="og:title" content="Trail Mug" />
      <meta property="product:price:amount" content="18.00" />
      <meta property="product:original_price:amount" content="24.00" />
      <meta property="product:price:currency" content="USD" />
    </head></html>`;
  const product = parseProductHtml(html, "https://www.rei.example/mug");
  assert.equal(product.name, "Trail Mug");
  assert.equal(product.price, 18);
  assert.equal(product.listPrice, 24);
  assert.equal(product.currency, "USD");
  assert.equal(product.source, "meta");
});

test("visible was/now prices are used when structured data is missing", () => {
  const html = `<html><head><title>Canvas Tote</title></head><body>
    <p>Was $40.00</p><p>Now $28.00</p><p>Sold by Harbor Supply</p>
  </body></html>`;
  const product = parseProductHtml(html, "https://shop.example/tote");
  assert.equal(product.name, "Canvas Tote");
  assert.equal(product.price, 28);
  assert.equal(product.listPrice, 40);
  assert.equal(product.seller, "Harbor Supply");
  assert.equal(product.source, "text");
});

test("a first-party Amazon offer is not flagged as a third-party seller", () => {
  const html = `
    <script type="application/ld+json">
      {"@type":"Product","name":"USB-C cable","offers":{"@type":"Offer","price":"12.99","priceCurrency":"USD","seller":{"@type":"Organization","name":"Amazon.com"}}}
    </script>`;
  const product = parseProductHtml(html, "https://www.amazon.com/dp/B000TEST");
  assert.equal(product.price, 12.99);
  assert.equal(product.signals.length, 0);
});

test("a marketplace seller and urgency copy become signals", () => {
  const html = `
    <html><body>
      <script type="application/ld+json">
        {"@type":"Product","name":"USB-C cable","offers":{"@type":"Offer","price":"12.99","priceCurrency":"USD","seller":{"name":"CableHut"}}}
      </script>
      <p>Only 3 left in stock. Act now.</p>
    </body></html>`;
  const product = parseProductHtml(html, "https://www.walmart.com/ip/cable");
  assert.equal(product.retailer, "Walmart");
  assert.ok(product.signals.some((signal) => signal === "Third-party seller: CableHut"));
  assert.ok(product.signals.some((signal) => /only 3 left/i.test(signal)));
  assert.ok(product.signals.some((signal) => /act now/i.test(signal)));
});
