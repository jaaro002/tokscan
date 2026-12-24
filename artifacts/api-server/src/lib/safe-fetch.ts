// Fetching links that strangers paste in.
//
// TokScan accepts any URL, so a link could point at the server's own network
// (localhost, cloud metadata, private ranges). Every connection made here,
// including each redirect hop, is checked against the address it actually
// connects to, so a hostname that resolves to a private address is refused too.

import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import net from "node:net";
import zlib from "node:zlib";

const blocked = new net.BlockList();
for (const [addr, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(addr, bits, "ipv4");

const globalV6 = new net.BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
// Ranges inside 2000::/3 that embed an IPv4 address or are not public.
const blockedV6 = new net.BlockList();
blockedV6.addSubnet("2001::", 23, "ipv6");
blockedV6.addSubnet("2001:db8::", 32, "ipv6");
blockedV6.addSubnet("2002::", 16, "ipv6");

/** For local tests only. Never set this on a public server. */
const allowPrivate = () => process.env.TOKSCAN_TEST_ALLOW_PRIVATE_HOSTS === "1";

export function isPublicAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return !blocked.check(ip, "ipv4");
  if (net.isIPv6(ip)) return globalV6.check(ip, "ipv6") && !blockedV6.check(ip, "ipv6");
  return false;
}

export class BlockedAddressError extends Error {}

const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    const ok = allowPrivate() ? addresses : addresses.filter((a) => isPublicAddress(a.address));
    if (!ok.length) return callback(new BlockedAddressError(`${hostname} is not a public address`), "", 0);
    if (options.all) return (callback as any)(null, ok);
    callback(null, ok[0]!.address, ok[0]!.family);
  });
};

export interface SafeResponse {
  status: number;
  /** Address after redirects. */
  url: string;
  contentType: string;
  body: Buffer;
  text(): string;
  json(): any;
}

export interface SafeFetchOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Reading stops here. */
  maxBytes?: number;
  /** Return the first maxBytes instead of failing on a larger body. */
  truncate?: boolean;
}

export const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function requestOnce(url: URL, opts: SafeFetchOptions, signal: AbortSignal) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return reject(new BlockedAddressError("Only http and https links are supported"));
    }
    // A literal IP skips DNS, so the lookup guard never sees it.
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(host) && !allowPrivate() && !isPublicAddress(host)) {
      return reject(new BlockedAddressError(`${host} is not a public address`));
    }
    const req = (url.protocol === "https:" ? https : http).request(
      url,
      {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
          "Accept-Encoding": "gzip, deflate, br",
          ...opts.headers,
        },
        lookup: guardedLookup,
        signal,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.destroy();
          return resolve({ status, headers: res.headers, body: Buffer.alloc(0) });
        }
        const max = opts.maxBytes ?? 5_000_000;
        const encoding = res.headers["content-encoding"];
        const decoder =
          encoding === "gzip" ? zlib.createGunzip()
          : encoding === "br" ? zlib.createBrotliDecompress()
          : encoding === "deflate" ? zlib.createInflate()
          : null;
        const stream: NodeJS.ReadableStream = decoder ? res.pipe(decoder) : res;
        const chunks: Buffer[] = [];
        let size = 0;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve({ status, headers: res.headers, body: Buffer.concat(chunks) });
        };
        const fail = (err: Error) => {
          if (done) return;
          done = true;
          req.destroy();
          reject(err);
        };
        // Counted after decompression, so a zip bomb can't get past the limit.
        stream.on("data", (chunk: Buffer) => {
          if (done) return;
          if (size + chunk.length > max) {
            if (!opts.truncate) return fail(new Error("Response too large"));
            chunks.push(chunk.subarray(0, max - size));
            finish();
            req.destroy();
            return;
          }
          size += chunk.length;
          chunks.push(chunk);
        });
        stream.on("end", finish);
        stream.on("error", fail);
        res.on("error", fail);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

export async function safeFetch(input: string, opts: SafeFetchOptions = {}): Promise<SafeResponse> {
  const signal = AbortSignal.timeout(opts.timeoutMs ?? 15_000);
  let url = new URL(input);
  for (let hop = 0; hop < 8; hop++) {
    const res = await requestOnce(url, opts, signal);
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      url = new URL(res.headers.location, url);
      continue;
    }
    return {
      status: res.status,
      url: url.href,
      contentType: (res.headers["content-type"] ?? "").toLowerCase(),
      body: res.body,
      text: () => res.body.toString("utf8"),
      json: () => JSON.parse(res.body.toString("utf8")),
    };
  }
  throw new Error("Too many redirects");
}
