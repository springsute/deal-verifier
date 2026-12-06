import { readFileSync } from "node:fs";

export function loadEnvFile(file = ".env"): void {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

export function grokModelFromEnv(): string {
  const model = process.env.GROK_MODEL?.trim();
  if (model && /^[A-Za-z0-9._:-]{1,64}$/.test(model)) return model;
  return "grok-4.7";
}

export function hasApiKey(): boolean {
  return Boolean(process.env.XAI_API_KEY?.trim());
}
