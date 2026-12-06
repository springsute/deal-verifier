import { lookup as defaultLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

export type DnsLookup = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<Array<{ address: string; family: number }>>;

const blocked = new BlockList();
blocked.addSubnet("0.0.0.0", 8, "ipv4");
blocked.addSubnet("10.0.0.0", 8, "ipv4");
blocked.addSubnet("100.64.0.0", 10, "ipv4");
blocked.addSubnet("127.0.0.0", 8, "ipv4");
blocked.addSubnet("169.254.0.0", 16, "ipv4");
blocked.addSubnet("172.16.0.0", 12, "ipv4");
blocked.addSubnet("192.0.0.0", 24, "ipv4");
blocked.addSubnet("192.0.2.0", 24, "ipv4");
blocked.addSubnet("192.168.0.0", 16, "ipv4");
blocked.addSubnet("198.18.0.0", 15, "ipv4");
blocked.addSubnet("198.51.100.0", 24, "ipv4");
blocked.addSubnet("203.0.113.0", 24, "ipv4");
blocked.addSubnet("224.0.0.0", 4, "ipv4");
blocked.addAddress("255.255.255.255", "ipv4");
blocked.addAddress("::1", "ipv6");
blocked.addSubnet("::", 128, "ipv6");
blocked.addSubnet("fc00::", 7, "ipv6");
blocked.addSubnet("fe80::", 10, "ipv6");
blocked.addSubnet("ff00::", 8, "ipv6");

export class UrlSafetyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UrlSafetyError";
  }
}

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  const kind = family === 4 ? "ipv4" : "ipv6";
  const normalized = address.startsWith("::ffff:") ? address.slice(7) : address;
  if (isIP(normalized) === 4) return blocked.check(normalized, "ipv4");
  return blocked.check(address, kind);
}

function hostnameBlocked(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host === "metadata.google.internal") return true;
  return false;
}

export function assertSafeUrlShape(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new UrlSafetyError("That doesn't look like a product URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UrlSafetyError("Only http and https product links can be fetched.");
  }
  if (url.username || url.password) {
    throw new UrlSafetyError("URLs with a username or password aren't fetched.");
  }
  const hostForIp = url.hostname.replace(/^\[|\]$/g, "");
  if (hostnameBlocked(url.hostname) || (isIP(hostForIp) !== 0 && isBlockedAddress(hostForIp))) {
    throw new UrlSafetyError("That address can't be fetched.");
  }
  return url;
}

export async function assertPublicHttpUrl(
  raw: string,
  resolve: DnsLookup = defaultLookup as DnsLookup,
): Promise<URL> {
  const url = assertSafeUrlShape(raw);
  const ipFamily = isIP(url.hostname.replace(/^\[|\]$/g, ""));
  if (ipFamily !== 0) return url;
  let records: Array<{ address: string; family: number }>;
  try {
    records = await resolve(url.hostname, { all: true, verbatim: true });
  } catch {
    throw new UrlSafetyError("Could not resolve that host.");
  }
  if (records.length === 0 || records.some((record) => isBlockedAddress(record.address))) {
    throw new UrlSafetyError("That address can't be fetched.");
  }
  return url;
}
