# Deal Verifier

Paste a product link. Deal Verifier reads the current price and any crossed-out “was” price, then asks Grok whether the sale is actually a good deal.

![Deal Verifier showing a sample listing judged “Not a real deal”](docs/screenshot.png)

It returns a structured verdict:

- **Great deal**, **Fair**, or **Not a real deal**
- a score from 0 to 100
- a short reason
- red flags, such as an inflated “was” price, fake urgency, or a third-party seller
- practical tips, such as waiting for a holiday sale
- the pages Grok used, when it searched the web

If the page cannot be fetched or the price is not in the HTML, you can type the name and price yourself.

## Demo mode

With no API key, the app still runs. It parses the page (or the built-in sample listing) and returns a clearly labeled local heuristic instead of calling xAI. That is what the screenshot shows.

```bash
npm start
npm run cli -- --fixture northwind-tv
```

Open http://127.0.0.1:3000 and choose **Try the sample listing**.

## Setup

Requires Node.js 22.18 or newer. There are no runtime dependencies.

```bash
cp .env.example .env
npm test
npm start
```

Put your key in `.env` (this file is gitignored):

```bash
XAI_API_KEY=your_key_here
```

| Variable | Purpose |
| --- | --- |
| `XAI_API_KEY` | Enables live Grok verdicts. Leave it unset for demo mode. |
| `GROK_MODEL` | Optional. Defaults to `grok-4.7`. |
| `DEAL_VERIFIER_MODE` | Optional. `mock`, `live`, or empty (live when a key is set, otherwise mock). |
| `PORT` | Optional. Defaults to `3000`. |

`npm install` is only needed for `npm run typecheck`. Tests and the app run on Node’s built-in TypeScript strip.

## How it uses Grok

Live checks call the xAI Responses API, which is the OpenAI-compatible endpoint that supports Grok’s web search tool:

`POST https://api.x.ai/v1/responses`

The request uses:

- model `grok-4.7` (or `GROK_MODEL`)
- `tools: [{ "type": "web_search" }]`, with a US location hint for USD prices, so Grok can compare the offer with prices elsewhere
- `text.format` set to a strict JSON schema named `deal_verdict`
- citations returned with the response (`citations` and `url_citation` annotations), shown under Sources

Chat Completions at `/v1/chat/completions` no longer runs live web search, so Deal Verifier does not use that endpoint for the verdict.

The key is read from the environment and is never written to disk by the app, logged, or returned to the browser.

## CLI

```bash
npm run cli -- --url https://www.example.com/product
npm run cli -- --name "Desk lamp" --price 70 --was 100
npm run cli -- --mock --fixture northwind-tv
npm run cli -- --live --name "Desk lamp" --price 70 --was 100 --json
```

`--live` needs `XAI_API_KEY`. Exit code `0` is a verdict, `2` means the price could not be read, and `1` is an error.

## Tests

```bash
npm test
```

The tests cover price parsing (JSON-LD, including `@graph` and list-versus-sale prices, meta tags, and visible “was/now” text), verdict normalization, citation handling, the demo heuristic, and the shape of the Grok web-search request. The HTTP test uses a local stand-in for the API, so the suite does not need a key and does not spend credits.

## What a real key is still needed for

These paths are implemented and covered by unit tests against a local stand-in. They have not been executed against `api.x.ai`:

- a live verdict from Grok
- Grok actually running web search and returning current comparison prices
- citation URLs coming back from the real Responses payload

Retail pages are another limit. Many stores block automated fetches or draw the price with JavaScript. When that happens, the form asks you to enter the name and price from the listing. The server also refuses loopback, link-local, and private addresses.

## License

[MIT](LICENSE)
