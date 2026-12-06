import { assertPublicHttpUrl, type DnsLookup } from "./ssrf.ts";

export class FetchPageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FetchPageError";
  }
}

const MAX_BYTES = 1_500_000;
const MAX_REDIRECTS = 5;

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function readLimited(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw new FetchPageError("That page is too large to read.");
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(chunks));
}

function looksLikeHtml(contentType: string | null, body: string): boolean {
  if (contentType) {
    const type = contentType.toLowerCase();
    if (type.includes("text/html") || type.includes("application/xhtml+xml")) return true;
    if (type.includes("json") || type.includes("image/") || type.includes("pdf")) return false;
  }
  const sample = body.slice(0, 500).toLowerCase();
  return sample.includes("<html") || sample.includes("<!doctype html") || sample.includes("<head");
}

export async function fetchProductPage(
  rawUrl: string,
  options?: { lookup?: DnsLookup; fetchImpl?: typeof fetch },
): Promise<{ html: string; finalUrl: string }> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  let current = await assertPublicHttpUrl(rawUrl, options?.lookup);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response: Response;
    try {
      response = await fetchImpl(current, {
        redirect: "manual",
        headers: {
          "user-agent": BROWSER_USER_AGENT,
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
          "accept-language": "en-US,en;q=0.9",
        },
        signal: AbortSignal.timeout(12_000),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "request failed";
      throw new FetchPageError(`Could not open that page. ${message}`);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new FetchPageError("The page redirected without a destination.");
      if (hop === MAX_REDIRECTS) throw new FetchPageError("That page redirected too many times.");
      current = await assertPublicHttpUrl(new URL(location, current).href, options?.lookup);
      continue;
    }

    if (!response.ok) {
      throw new FetchPageError(`The product page returned HTTP ${response.status}.`);
    }

    const html = await readLimited(response);
    if (!looksLikeHtml(response.headers.get("content-type"), html)) {
      throw new FetchPageError("That URL did not return an HTML product page.");
    }
    return { html, finalUrl: current.href };
  }

  throw new FetchPageError("That page redirected too many times.");
}
