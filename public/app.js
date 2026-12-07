const modePill = document.querySelector("#mode-pill");
const lookupForm = document.querySelector("#lookup");
const manualForm = document.querySelector("#manual");
const manualToggle = document.querySelector("#manual-toggle");
const sampleButton = document.querySelector("#sample");
const statusEl = document.querySelector("#status");
const resultEl = document.querySelector("#result");
const urlInput = document.querySelector("#url");

let runMode = "mock";
let modelName = "grok-4.7";
let busy = false;

const sourceLabels = {
  "json-ld": "Read from the page's product data",
  meta: "Read from the page's price tags",
  text: "Read from the visible page text",
  mixed: "Read from the page",
  manual: "Entered by you",
  none: "Partial read",
};

function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else node.setAttribute(key, String(value));
  }
  for (const child of children) {
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function money(amount, currency = "USD") {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount);
  } catch {
    return `$${Number(amount).toFixed(2)}`;
  }
}

function tone(verdict) {
  if (verdict === "Great deal") return "good";
  if (verdict === "Not a real deal") return "bad";
  return "fair";
}

function setStatus(message, isError = false) {
  statusEl.hidden = !message;
  statusEl.textContent = message ?? "";
  statusEl.classList.toggle("error", Boolean(isError));
}

function setBusy(next) {
  busy = next;
  for (const button of document.querySelectorAll("button")) button.disabled = next;
}

function showManual(prefill = {}, replace = false) {
  manualForm.hidden = false;
  const name = document.querySelector("#manual-name");
  const price = document.querySelector("#manual-price");
  const was = document.querySelector("#manual-was");
  const seller = document.querySelector("#manual-seller");
  if (replace) {
    name.value = prefill.name ?? "";
    price.value = prefill.price != null ? String(prefill.price) : "";
    was.value = prefill.listPrice != null ? String(prefill.listPrice) : "";
    seller.value = prefill.seller ?? "";
  } else {
    if (prefill.name) name.value = prefill.name;
    if (prefill.price != null) price.value = String(prefill.price);
    if (prefill.listPrice != null) was.value = String(prefill.listPrice);
    if (prefill.seller) seller.value = prefill.seller;
  }
  if (prefill.url) urlInput.value = prefill.url;
  (name.value ? price : name).focus();
}

function renderVerdict(payload) {
  const { product, verdict } = payload;
  const kind = tone(verdict.verdict);
  const cut =
    product.listPrice != null && product.listPrice > product.price
      ? Math.round((1 - product.price / product.listPrice) * 100)
      : null;

  const listing = h("article", { class: "card" }, [
    h("p", { class: "eyebrow" }, ["The listing"]),
    h("h2", { class: "product-name" }, [product.name]),
    h("p", { class: "price" }, [money(product.price, product.currency)]),
    cut != null
      ? h("p", { class: "was" }, [
          "Was ",
          h("s", {}, [money(product.listPrice, product.currency)]),
          ` · ${cut}% off the tag`,
        ])
      : h("p", { class: "was" }, ["No crossed-out price on the listing"]),
  ]);

  const bits = [];
  const retailer = placeName(product.retailer);
  if (retailer) bits.push(retailer);
  if (product.seller) bits.push(`Sold by ${product.seller}`);
  if (bits.length) listing.append(h("p", { class: "meta" }, [bits.join(" · ")]));
  listing.append(h("p", { class: "source-line" }, [sourceLabels[product.source] ?? "Read from the page"]));

  if (product.signals?.length) {
    listing.append(
      h(
        "div",
        { class: "chips" },
        product.signals.map((signal) =>
          h("span", { class: "chip" }, [
            signal.startsWith("Third-party") ? "Third-party seller" : signal.replace(/^Urgency:\s*/i, ""),
          ]),
        ),
      ),
    );
  }

  const score = h("div", { class: `score tone-${kind}` }, [h("span", {}, [String(verdict.score)])]);
  score.style.setProperty("--score", String(verdict.score));

  const judgment = h("article", { class: "card" }, [
    h("div", { class: "verdict-top" }, [
      h("div", {}, [
        h("p", { class: "eyebrow" }, [verdict.mode === "live" ? `Grok · ${verdict.model}` : "Demo heuristic"]),
        h("p", { class: `stamp tone-${kind}` }, [verdict.verdict]),
      ]),
      score,
    ]),
    h("p", { class: "reasoning" }, [verdict.reasoning]),
  ]);

  const columns = h("div", { class: "blocks" }, [
    h("section", {}, [
      h("h3", {}, ["Red flags"]),
      verdict.redFlags.length
        ? h("ul", {}, verdict.redFlags.map((flag) => h("li", {}, [flag])))
        : h("p", { class: "meta" }, ["None stood out."]),
    ]),
    h("section", {}, [
      h("h3", {}, ["Tips"]),
      verdict.tips.length
        ? h("ul", {}, verdict.tips.map((tip) => h("li", {}, [tip])))
        : h("p", { class: "meta" }, ["Nothing to add."]),
    ]),
  ]);
  judgment.append(columns);

  if (verdict.comparedPrices?.length) {
    judgment.append(
      h("section", { class: "compared" }, [
        h("h3", {}, ["Prices Grok compared"]),
        h(
          "ul",
          {},
          verdict.comparedPrices.map((price) =>
            h("li", {}, [
              `${price.retailer}: ${money(price.price, product.currency)} `,
              h("a", { href: price.url, target: "_blank", rel: "noreferrer" }, [hostOf(price.url)]),
            ]),
          ),
        ),
      ]),
    );
  }

  const sources = h("section", { class: "sources" }, [h("h3", {}, ["Sources"])]);
  if (verdict.citations?.length) {
    sources.append(
      h(
        "ol",
        {},
        verdict.citations.map((citation) =>
          h("li", {}, [h("a", { href: citation.url, target: "_blank", rel: "noreferrer" }, [citation.title || citation.url])]),
        ),
      ),
    );
  } else if (verdict.mode === "mock") {
    sources.append(
      h("p", { class: "meta" }, [
        "Demo mode does not search the web. With an API key, Grok cites the pages it compared.",
      ]),
    );
  } else {
    sources.append(h("p", { class: "meta" }, ["Grok did not return sources for this check."]));
  }
  judgment.append(sources);

  const note =
    verdict.mode === "mock"
      ? "This score was computed locally so the app can be tried without an xAI key."
      : `Judged by ${verdict.model} with web search.`;
  judgment.append(h("p", { class: "note" }, [note]));

  resultEl.replaceChildren(h("div", { class: "panel" }, [listing, judgment]));
  resultEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function placeName(retailer) {
  if (!retailer) return null;
  if (retailer.endsWith(".example")) return "Sample market";
  return retailer;
}

function hostOf(value) {
  try {
    return new URL(value).hostname.replace(/^www\./, "");
  } catch {
    return value;
  }
}

async function postCheck(body) {
  setBusy(true);
  setStatus(runMode === "live" ? "Asking Grok to compare this price…" : "Checking the listing…");
  resultEl.replaceChildren();
  try {
    const response = await fetch("/api/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    if (!response.ok) {
      setStatus(payload.error || "The check failed.", true);
      return;
    }
    if (payload.status === "needs_input") {
      setStatus(payload.message, true);
      showManual(payload.product ?? {}, true);
      return;
    }
    setStatus("");
    renderVerdict(payload);
  } catch {
    setStatus("The app couldn't complete that check.", true);
  } finally {
    setBusy(false);
  }
}

lookupForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (busy) return;
  const url = urlInput.value.trim();
  if (!url) {
    setStatus("Paste a product URL, or enter the price yourself.", true);
    return;
  }
  postCheck({ url });
});

manualToggle.addEventListener("click", () => {
  if (manualForm.hidden) showManual();
  else manualForm.hidden = true;
});

sampleButton.addEventListener("click", () => {
  if (busy) return;
  postCheck({ fixture: "northwind-tv" });
});

manualForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (busy) return;
  const body = {
    name: document.querySelector("#manual-name").value,
    price: document.querySelector("#manual-price").value,
    listPrice: document.querySelector("#manual-was").value,
    seller: document.querySelector("#manual-seller").value,
    currency: document.querySelector("#manual-currency").value,
    url: urlInput.value.trim(),
  };
  postCheck(body);
});

const health = await fetch("/api/health");
const config = await health.json();
runMode = config.mode === "live" ? "live" : "mock";
modelName = config.model || modelName;
modePill.textContent = runMode === "live" ? `Live · Grok ${modelName}` : "Demo mode · no API key";
