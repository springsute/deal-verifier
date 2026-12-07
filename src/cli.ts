import path from "node:path";
import { fileURLToPath } from "node:url";
import { CheckError, checkDeal, type CheckRequest } from "./analyze.ts";
import { loadEnvFile } from "./env.ts";
import { formatMoney } from "./money.ts";
import type { RunMode } from "./types.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
loadEnvFile(path.join(root, ".env"));

interface Flags {
  help: boolean;
  json: boolean;
  mode?: RunMode;
  request: CheckRequest;
}

function printHelp(): void {
  console.log(`Deal Verifier

Usage:
  npm start
  npm run cli -- --fixture northwind-tv
  npm run cli -- --url https://www.example.com/product
  npm run cli -- --name "Northwind headphones" --price 148 --was 199

Options:
  --url <url>         Product page to read
  --fixture <id>      Built-in sample page (northwind-tv)
  --name <name>       Product name, if you are entering it yourself
  --price <amount>    Current price
  --was <amount>      Advertised was / list price
  --seller <name>     Seller shown on the page
  --currency <code>   Currency code, default USD
  --mock              Demo verdict, no Grok call
  --live              Ask Grok (needs XAI_API_KEY)
  --json              Print the JSON result
  -h, --help          Show this help
`);
}

function parseArgs(argv: string[]): Flags {
  const flags: Flags = { help: false, json: false, request: {} };
  const take = (index: number, name: string): string => {
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new CheckError(`Missing a value for ${name}.`);
    }
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") flags.help = true;
    else if (arg === "--json") flags.json = true;
    else if (arg === "--mock") flags.mode = "mock";
    else if (arg === "--live") flags.mode = "live";
    else if (arg === "--url") flags.request.url = take(i, arg), i += 1;
    else if (arg === "--fixture") flags.request.fixture = take(i, arg), i += 1;
    else if (arg === "--name") flags.request.name = take(i, arg), i += 1;
    else if (arg === "--price") flags.request.price = take(i, arg), i += 1;
    else if (arg === "--was") flags.request.listPrice = take(i, arg), i += 1;
    else if (arg === "--seller") flags.request.seller = take(i, arg), i += 1;
    else if (arg === "--currency") flags.request.currency = take(i, arg), i += 1;
    else throw new CheckError(`Unknown option ${arg}. Try --help.`);
  }
  return flags;
}

function printResult(result: Awaited<ReturnType<typeof checkDeal>>): void {
  if (result.status === "needs_input") {
    console.log(result.message);
    if (result.product.name) console.log(`Name found: ${result.product.name}`);
    if (result.product.price != null) console.log(`Price found: ${result.product.price}`);
    console.log("Re-run with --name and --price to judge it anyway.");
    return;
  }
  const { product, verdict } = result;
  const was =
    product.listPrice != null && product.listPrice > product.price
      ? `   was ${formatMoney(product.listPrice, product.currency)}`
      : "";
  console.log("");
  console.log(`Deal Verifier  ·  ${verdict.mode === "live" ? `Grok ${verdict.model}` : "demo mode"}`);
  console.log("");
  console.log(product.name);
  console.log(`${formatMoney(product.price, product.currency)}${was}`);
  if (product.seller) console.log(`Seller: ${product.seller}`);
  console.log("");
  console.log(`Verdict   ${verdict.verdict}`);
  console.log(`Score     ${verdict.score} / 100`);
  console.log("");
  console.log(verdict.reasoning);
  if (verdict.redFlags.length) {
    console.log("");
    console.log("Red flags");
    for (const flag of verdict.redFlags) console.log(`- ${flag}`);
  }
  if (verdict.tips.length) {
    console.log("");
    console.log("Tips");
    for (const tip of verdict.tips) console.log(`- ${tip}`);
  }
  if (verdict.comparedPrices.length) {
    console.log("");
    console.log("Compared prices");
    for (const price of verdict.comparedPrices) {
      console.log(`- ${price.retailer}: ${formatMoney(price.price, product.currency)}  ${price.url}`);
    }
  }
  if (verdict.citations.length) {
    console.log("");
    console.log("Sources");
    for (const citation of verdict.citations) console.log(`- ${citation.url}`);
  }
  console.log("");
}

async function main(): Promise<void> {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    printHelp();
    return;
  }
  const result = await checkDeal(flags.request, flags.mode ? { mode: flags.mode } : {});
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printResult(result);
  }
  if (result.status === "needs_input") process.exitCode = 2;
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Something went wrong.";
    console.error(message);
    process.exitCode = 1;
  });
}
