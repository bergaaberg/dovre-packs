/**
 * The HTTP pack on Dovre 2.0: one request on the wire, to this machine or to test and nowhere else.
 *
 * Node's own client and not `fetch`, which can't be told to take the certificate a local API made for
 * itself. That's allowed for this machine only, and `localhost` always means this machine here, so
 * such a request never leaves it. Anywhere else the certificate has to be good, by Node's list or the system's.
 *
 * No redirect is followed: the answer says where to, and that may be somewhere a request can't go.
 */
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { pipeline, type Readable } from "node:stream";
import { getCACertificates } from "node:tls";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

/** The most of an answer that's read. */
export const MAX_ANSWER = 1_000_000;
export const TIMEOUT_MS = 30_000;

/** Whether a host, as a URL has it, is this machine. */
export const loopback = (host: string) => host === "localhost" || host === "[::1]" || (isIP(host) === 4 && host.startsWith("127."));

export type Request = { method: string; url: URL; headers: [string, string][]; body?: string };
export type Answer = { status: number; reason: string; ms: number; size: number; cut: boolean; type: string; headers: [string, string][]; text: string; binary: boolean };
/** `down`: nobody was there to take it. Otherwise it was on its way, and may have gone through. */
export type Failed = { failed: string; down: boolean };
export type Send = (r: Request, o: { signal: AbortSignal; now: () => number }) => Promise<Answer | Failed>;

const DOWN: Record<string, string> = {
  ECONNREFUSED: "Nothing answers there.",
  ENOTFOUND: "There's no such host.",
  EAI_AGAIN: "The host's name couldn't be looked up.",
  EHOSTUNREACH: "The host can't be reached.",
  ENETUNREACH: "The network can't be reached.",
};
const CERTIFICATE = /^(CERT_|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED|ERR_TLS_CERT)/;

let trusted: string[] | undefined;
const certificates = () => (trusted ??= [...new Set([...getCACertificates("default"), ...getCACertificates("system")])]);

/** `localhost`, without asking anyone what it means. */
const here: http.RequestOptions["lookup"] = (_host, o, done) => {
  if (o.all) done(null, [{ address: "127.0.0.1", family: 4 }, { address: "::1", family: 6 }]);
  else done(null, "127.0.0.1", 4);
};

const TEXT = /^(text\/|application\/([\w.+-]*\+)?(json|xml|yaml|javascript|x-www-form-urlencoded|graphql|x-ndjson))/i;
const unpacked: Record<string, () => NodeJS.ReadWriteStream & Readable> = { gzip: createGunzip, "x-gzip": createGunzip, br: createBrotliDecompress, deflate: createInflate };

async function read(from: Readable): Promise<{ bytes: Buffer; cut: boolean }> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of from as AsyncIterable<Buffer>) {
    const room = MAX_ANSWER - size;
    parts.push(part.subarray(0, room));
    size += Math.min(part.length, room);
    // Leaving the loop closes the connection too.
    if (part.length > room) return { bytes: Buffer.concat(parts), cut: true };
  }
  return { bytes: Buffer.concat(parts), cut: false };
}

export function createSend(o: { timeoutMs?: number } = {}): Send {
  const timeoutMs = o.timeoutMs ?? TIMEOUT_MS;
  return async (r, { signal, now }) => {
    const local = loopback(r.url.hostname);
    const secure = r.url.protocol === "https:";
    const late = AbortSignal.timeout(timeoutMs);
    const began = now();
    try {
      const res = await new Promise<http.IncomingMessage>((ok, no) => {
        const req = (secure ? https : http).request(r.url, {
          method: r.method,
          // Given as a list, so that one can be there twice, and then Node adds no Host of its own.
          headers: [["Host", r.url.host], ...r.headers, ["Accept-Encoding", "identity"], ...(r.body === undefined ? [] : [["Content-Length", String(Buffer.byteLength(r.body))]])].flat(),
          agent: false,
          signal: AbortSignal.any([signal, late]),
          ...(local ? { lookup: here } : {}),
          ...(secure ? (local ? { rejectUnauthorized: false } : { ca: certificates() }) : {}),
        }, ok);
        req.on("error", no);
        req.end(r.body);
      });
      const packing = String(res.headers["content-encoding"] ?? "").trim().toLowerCase();
      const unpack = unpacked[packing]?.();
      const { bytes, cut } = await read(unpack ? pipeline(res, unpack, () => {}) as unknown as Readable : res);
      const type = String(res.headers["content-type"] ?? "").slice(0, 200);
      const binary = !TEXT.test(type) && bytes.subarray(0, 4096).includes(0);
      const headers = Array.from({ length: Math.min(res.rawHeaders.length / 2, 100) }, (_, i): [string, string] => [res.rawHeaders[i * 2]!, res.rawHeaders[i * 2 + 1]!.slice(0, 4000)]);
      return { status: res.statusCode ?? 0, reason: (res.statusMessage ?? "").slice(0, 100), ms: Math.max(0, now() - began), size: bytes.length, cut, type, headers, text: binary ? "" : bytes.toString("utf8"), binary };
    } catch (e) {
      if (late.aborted) return { failed: `No answer in ${Math.round(timeoutMs / 1000)} seconds.`, down: false };
      if (signal.aborted) return { failed: "It was stopped.", down: false };
      const err = e as NodeJS.ErrnoException & { errors?: NodeJS.ErrnoException[] };
      const code = err.code ?? err.errors?.[0]?.code ?? "";
      if (DOWN[code]) return { failed: DOWN[code], down: true };
      if (CERTIFICATE.test(code)) return { failed: `Its certificate isn't one this machine trusts (${code}).`, down: true };
      // A code and never the message, which can quote what was sent.
      return { failed: `The connection broke${code ? ` (${code})` : ""}.`, down: false };
    }
  };
}

/** JSON with a line for each value. The values stay as they were written: parsing would round a long number. */
export function pretty(text: string): string {
  try {
    JSON.parse(text);
  } catch {
    return text;
  }
  let out = "";
  let deep = 0;
  const line = () => `\n${"  ".repeat(Math.min(deep, 40))}`;
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g) ?? [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t === "{" || t === "[") {
      if (tokens[i + 1] === "}" || tokens[i + 1] === "]") out += t + tokens[++i];
      else {
        deep++;
        out += t + line();
      }
    } else if (t === "}" || t === "]") {
      deep--;
      out += line() + t;
    } else if (t === ",") out += t + line();
    else if (t === ":") out += ": ";
    else out += t;
  }
  return out;
}
