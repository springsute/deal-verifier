import { formatMoney } from "./money.ts";
import type { ProductFacts, Verdict } from "./types.ts";
import { labelForScore } from "./verdict.ts";

function hasSignal(product: ProductFacts, prefix: string): boolean {
  return product.signals.some((signal) => signal.toLowerCase().startsWith(prefix.toLowerCase()));
}

function discountOf(product: ProductFacts): number | null {
  if (product.listPrice == null || product.listPrice <= 0) return null;
  return (product.listPrice - product.price) / product.listPrice;
}

export function mockVerdict(product: ProductFacts): Verdict {
  const discount = discountOf(product);
  const thirdParty = hasSignal(product, "Third-party seller:");
  const urgency = product.signals.find((signal) => signal.toLowerCase().startsWith("urgency:"));
  const price = formatMoney(product.price, product.currency);
  const was = product.listPrice == null ? null : formatMoney(product.listPrice, product.currency);
  const percent = discount == null ? null : Math.round(discount * 100);

  let score = 56;
  const redFlags: string[] = [];
  const tips: string[] = [];
  let reasoning: string;

  if (product.listPrice != null && product.listPrice < product.price) {
    score = 32;
    redFlags.push("The current price is higher than the comparison price shown on the page.");
    tips.push("Wait for a holiday sale instead of paying above the listed comparison price.");
    reasoning = `${product.name} is ${price}, above the ${was} comparison price on the listing.`;
  } else if (discount == null || was == null || percent == null) {
    score = 56;
    tips.push("Compare this exact model at two other retailers before treating the price as a deal.");
    reasoning = `${product.name} is listed at ${price}, and the page did not show a crossed-out price to compare it with.`;
  } else if (discount >= 0.6) {
    score = 42;
    redFlags.push("The advertised \"was\" price is far above the sale price, which often means that list price was inflated.");
    tips.push("Wait for a holiday sale and compare the current price, not the crossed-out one.");
    reasoning = `${product.name} is ${price}, which is ${percent}% below the ${was} tag. A gap that large is a weak reason to trust the \"was\" price.`;
  } else if (discount >= 0.45) {
    score = 58;
    redFlags.push("The discount is steep enough that the crossed-out price should be checked against recent selling prices.");
    tips.push("Search the exact model. If other stores are near this sale price, the offer is ordinary rather than special.");
    reasoning = `${product.name} is ${price}, about ${percent}% under the ${was} list price. That is a deep cut, so the anchor price needs a second look.`;
  } else if (discount >= 0.15) {
    score = 84;
    tips.push("The markdown looks like a normal promotion. Check the return window, then buy if you need it now.");
    reasoning = `${product.name} is ${price}, about ${percent}% under the ${was} list price. That range fits a real promotion better than a made-up anchor.`;
  } else {
    score = 50;
    tips.push("Wait for a holiday sale. This markdown is small, and those weekends often go lower.");
    reasoning = `${product.name} is ${price}, only ${percent}% under the ${was} list price. That is a light discount.`;
  }

  if (thirdParty) {
    score -= 10;
    redFlags.push("A third-party seller is offering this, so the return policy and warranty may differ from the store's own.");
  }
  if (urgency) {
    score -= 6;
    const phrase = urgency.replace(/^Urgency:\s*/i, "");
    redFlags.push(`The page pushes urgency ("${phrase}"), which is a common way to rush a weak offer.`);
  }

  score = Math.max(0, Math.min(100, score));
  const verdict = labelForScore(score);
  if (tips.length === 0) {
    tips.push("Compare the current price at another major retailer before you buy.");
  }

  return {
    verdict,
    score,
    reasoning: `${reasoning} This demo verdict is a local heuristic, not a live Grok judgment.`,
    redFlags,
    tips,
    comparedPrices: [],
    citations: [],
  };
}
