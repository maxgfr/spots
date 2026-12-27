/**
 * The backup a former version kept as one JSON object of an S3 bucket: AWS, or any
 * S3-compatible service (Cloudflare R2, Scaleway, OVH, MinIO…) through its
 * endpoint. Nothing here writes. Requests go straight from the browser, signed with SigV4, so the
 * bucket must allow this site in its CORS configuration. Every failure is an
 * `S3Error` with a code the screen can explain.
 */
import { type Credentials, signRequest, uriEncode } from "./sigv4";

export interface S3Target {
  /** Empty for AWS; the base URL of an S3-compatible service otherwise. */
  endpoint?: string;
  region: string;
  bucket: string;
  key: string;
  /** `endpoint/bucket/key` rather than `bucket.endpoint/key`. */
  pathStyle: boolean;
}

export type S3Credentials = Credentials;

export type S3ErrorCode =
  /** The keys were refused, or they cannot read or write the object. */
  | "auth"
  /** The bucket does not exist. */
  | "not-found"
  /** No answer: offline, or (much more often) the bucket's CORS does not allow this site. */
  | "network"
  /** The endpoint, region, bucket or key cannot be right. */
  | "bad-config"
  /** The object is not a spots backup. */
  | "not-a-backup"
  | "server";

export class S3Error extends Error {
  constructor(
    readonly code: S3ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** The endpoint as a base URL without trailing slash ("" for AWS); https when no scheme is given. */
export function cleanEndpoint(input: string | undefined): string {
  const s = (input ?? "").trim().replace(/\/+$/, "");
  if (!s) return "";
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new S3Error("bad-config", "Not an endpoint URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new S3Error("bad-config", "The endpoint must be an http(s) URL");
  }
  if (url.search || url.hash) throw new S3Error("bad-config", "The endpoint has a query");
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function encodeKey(key: string): string {
  return key.split("/").map(uriEncode).join("/");
}

/** The object's URL, virtual-hosted or path-style, on AWS or on the endpoint. */
export function objectUrl(t: S3Target): string {
  const key = encodeKey(t.key);
  const endpoint = cleanEndpoint(t.endpoint);
  if (!endpoint) {
    return t.pathStyle
      ? `https://s3.${t.region}.amazonaws.com/${t.bucket}/${key}`
      : `https://${t.bucket}.s3.${t.region}.amazonaws.com/${key}`;
  }
  if (t.pathStyle) return `${endpoint}/${t.bucket}/${key}`;
  const base = new URL(endpoint);
  return `${base.protocol}//${t.bucket}.${base.host}${base.pathname.replace(/\/+$/, "")}/${key}`;
}

/** The host to show for a custom endpoint, or null on AWS. */
export function endpointHost(t: S3Target): string | null {
  const endpoint = cleanEndpoint(t.endpoint);
  return endpoint ? new URL(endpoint).host : null;
}

/** The `<Code>` of an S3 XML error, when there is one. */
export function errorCode(xml: string): string | null {
  return xml.match(/<Code>\s*([^<]*?)\s*<\/Code>/)?.[1] ?? null;
}

const AUTH = new Set([
  "SignatureDoesNotMatch",
  "InvalidAccessKeyId",
  "AccessDenied",
  "InvalidToken",
  "ExpiredToken",
  "RequestTimeTooSkewed",
]);
const BAD_CONFIG = new Set([
  "AuthorizationHeaderMalformed",
  "PermanentRedirect",
  "IncorrectEndpoint",
  "InvalidBucketName",
  "InvalidRegionName",
  "InvalidRequest",
]);

async function send(credentials: S3Credentials, target: S3Target): Promise<Response> {
  const url = objectUrl(target);
  const signed = await signRequest({
    method: "GET",
    url,
    region: target.region,
    credentials,
  });
  try {
    return await fetch(url, { method: "GET", headers: signed.headers, cache: "no-store" });
  } catch {
    throw new S3Error(
      "network",
      "The bucket could not be reached: offline, or its CORS configuration does not allow this site",
    );
  }
}

/** Turns a failed answer into an `S3Error`; null for a missing object. */
async function failure(res: Response): Promise<S3Error | null> {
  const code = errorCode(await res.text().catch(() => ""));
  if (code === "NoSuchBucket") return new S3Error("not-found", "The bucket does not exist");
  if (code === "NoSuchKey" || (res.status === 404 && !code)) return null;
  if ((code && AUTH.has(code)) || res.status === 401 || res.status === 403) {
    return new S3Error("auth", `S3 refused the keys${code ? ` (${code})` : ""}`);
  }
  if ((code && BAD_CONFIG.has(code)) || (res.status >= 300 && res.status < 400)) {
    return new S3Error("bad-config", `S3 refused the bucket's address${code ? ` (${code})` : ""}`);
  }
  if (res.status === 404) return new S3Error("not-found", `Not found (${code})`);
  return new S3Error("server", `S3 answered ${res.status}${code ? ` (${code})` : ""}`);
}

/** The object's text and ETag, or null when it does not exist. */
export async function getObject(
  credentials: S3Credentials,
  target: S3Target,
): Promise<{ content: string; etag: string } | null> {
  const res = await send(credentials, target);
  if (!res.ok) {
    const err = await failure(res);
    if (err) throw err;
    return null;
  }
  return { content: await res.text(), etag: res.headers.get("etag") ?? "" };
}
