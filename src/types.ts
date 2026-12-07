export const VERDICT_LABELS = ["Great deal", "Fair", "Not a real deal"] as const;

export type VerdictLabel = (typeof VERDICT_LABELS)[number];

export type PriceSource = "json-ld" | "meta" | "text" | "manual" | "mixed" | "none";

export type RunMode = "mock" | "live";

export interface ProductDraft {
  name: string | null;
  price: number | null;
  listPrice: number | null;
  currency: string | null;
  seller: string | null;
  retailer: string | null;
  url: string | null;
  signals: string[];
  source: PriceSource;
}

export interface ProductFacts {
  name: string;
  price: number;
  listPrice: number | null;
  currency: string;
  seller: string | null;
  retailer: string | null;
  url: string | null;
  signals: string[];
  source: PriceSource;
}

export interface ComparedPrice {
  retailer: string;
  price: number;
  url: string;
  note?: string;
}

export interface Citation {
  url: string;
  title?: string;
}

export interface Verdict {
  verdict: VerdictLabel;
  score: number;
  reasoning: string;
  redFlags: string[];
  tips: string[];
  comparedPrices: ComparedPrice[];
  citations: Citation[];
}

export interface VerdictReport extends Verdict {
  mode: RunMode;
  model: string | null;
}

export interface ManualInput {
  name?: string;
  price?: number;
  listPrice?: number | null;
  currency?: string;
  seller?: string;
  url?: string;
}

export type CheckResult =
  | {
      status: "verdict";
      mode: RunMode;
      product: ProductFacts;
      verdict: VerdictReport;
    }
  | {
      status: "needs_input";
      mode: RunMode;
      product: ProductDraft;
      message: string;
    };
