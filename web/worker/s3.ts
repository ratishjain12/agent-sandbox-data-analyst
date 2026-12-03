import { AwsClient } from "aws4fetch";
import type { Env } from "./env";

export interface PresignedPost {
  url: string;
  fields: Record<string, string>;
}

export interface Dataset {
  name: string;
  size: number;
  lastModified: string;
}

export const datasetPrefix = (sub: string) => `users/${sub}/datasets/`;

const bucketUrl = (env: Env) => `https://${env.DATA_BUCKET}.s3.${env.AWS_REGION}.amazonaws.com/`;

/**
 * A browser-upload form signed for exactly one key and a size range. Unlike a presigned PUT, the
 * POST policy lets S3 itself reject a different key or an oversized file.
 */
export async function presignPost(env: Env, key: string, maxBytes: number, expiresSeconds = 300): Promise<PresignedPost> {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""); // YYYYMMDDTHHMMSSZ
  const date = amzDate.slice(0, 8);
  const credential = `${env.AWS_ACCESS_KEY_ID}/${date}/${env.AWS_REGION}/s3/aws4_request`;

  const policy = btoa(
    JSON.stringify({
      expiration: new Date(now.getTime() + expiresSeconds * 1000).toISOString(),
      conditions: [
        { bucket: env.DATA_BUCKET },
        ["eq", "$key", key],
        ["content-length-range", 1, maxBytes],
        { "x-amz-algorithm": "AWS4-HMAC-SHA256" },
        { "x-amz-credential": credential },
        { "x-amz-date": amzDate },
      ],
    }),
  );

  let signingKey: ArrayBuffer = new TextEncoder().encode(`AWS4${env.AWS_SECRET_ACCESS_KEY}`).buffer as ArrayBuffer;
  for (const part of [date, env.AWS_REGION, "s3", "aws4_request", policy]) {
    signingKey = await hmac(signingKey, part);
  }
  const signature = [...new Uint8Array(signingKey)].map((b) => b.toString(16).padStart(2, "0")).join("");

  return {
    url: bucketUrl(env),
    fields: {
      key,
      policy,
      "x-amz-algorithm": "AWS4-HMAC-SHA256",
      "x-amz-credential": credential,
      "x-amz-date": amzDate,
      "x-amz-signature": signature,
    },
  };
}

export interface SessionSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

const MAX_LISTED_SESSIONS = 30; // each needs one GET; keeps us well under the free plan's 50 subrequests

const sessionsPrefix = (sub: string) => `users/${sub}/sessions/`;

const aws = (env: Env) =>
  new AwsClient({
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    region: env.AWS_REGION,
    service: "s3",
  });

export async function listDatasets(env: Env, sub: string): Promise<Dataset[]> {
  const prefix = datasetPrefix(sub);
  return (await listObjects(env, prefix))
    .filter((o) => !o.key.endsWith("/"))
    .map((o) => ({ name: o.key.slice(prefix.length), size: o.size, lastModified: o.lastModified }));
}

/** The user's most recent conversations, newest first, from each session's small meta.json. */
export async function listSessions(env: Env, sub: string): Promise<SessionSummary[]> {
  const prefix = sessionsPrefix(sub);
  const metas = (await listObjects(env, prefix))
    .filter((o) => o.key.endsWith("/meta.json"))
    .sort((a, b) => b.lastModified.localeCompare(a.lastModified))
    .slice(0, MAX_LISTED_SESSIONS);
  const sessions = await Promise.all(
    metas.map(async ({ key }) => {
      const response = await aws(env).fetch(objectUrl(env, key));
      if (!response.ok) return null; // deleted between list and get
      const meta = (await response.json()) as Omit<SessionSummary, "id">;
      return { id: key.slice(prefix.length, -"/meta.json".length), ...meta };
    }),
  );
  return sessions.filter((s): s is SessionSummary => s !== null).sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The saved transcript JSON, or null if the session doesn't exist (for this user). */
export async function getTranscript(env: Env, sub: string, sessionId: string): Promise<string | null> {
  const response = await aws(env).fetch(objectUrl(env, `${sessionsPrefix(sub)}${sessionId}/transcript.json`));
  if (response.status === 404 || response.status === 403) return null; // 403: S3 hides missing keys without ListBucket
  if (!response.ok) throw new Error(`S3 get failed: ${response.status}`);
  return response.text();
}

export async function deleteDataset(env: Env, sub: string, name: string): Promise<void> {
  const response = await aws(env).fetch(objectUrl(env, `${datasetPrefix(sub)}${name}`), { method: "DELETE" });
  if (!response.ok && response.status !== 404) throw new Error(`S3 delete failed: ${response.status}`);
}

export async function deleteSession(env: Env, sub: string, sessionId: string): Promise<void> {
  for (const file of ["meta.json", "transcript.json"]) {
    const response = await aws(env).fetch(objectUrl(env, `${sessionsPrefix(sub)}${sessionId}/${file}`), {
      method: "DELETE",
    });
    if (!response.ok && response.status !== 404) throw new Error(`S3 delete failed: ${response.status}`);
  }
}

async function listObjects(env: Env, prefix: string) {
  const objects: { key: string; size: number; lastModified: string }[] = [];
  let token = "";
  do {
    const query = `list-type=2&prefix=${encodeURIComponent(prefix)}${token ? `&continuation-token=${encodeURIComponent(token)}` : ""}`;
    const response = await aws(env).fetch(`${bucketUrl(env)}?${query}`);
    if (!response.ok) throw new Error(`S3 list failed: ${response.status}`);
    // Workers have no DOMParser; S3's ListObjectsV2 XML is flat and well-formed enough for this.
    const xml = await response.text();
    for (const [, item] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      objects.push({
        key: unescapeXml(tag(item, "Key")),
        size: Number(tag(item, "Size")),
        lastModified: tag(item, "LastModified"),
      });
    }
    token = tag(xml, "IsTruncated") === "true" ? unescapeXml(tag(xml, "NextContinuationToken")) : "";
  } while (token);
  return objects;
}

const objectUrl = (env: Env, key: string) => `${bucketUrl(env)}${key.split("/").map(encodeURIComponent).join("/")}`;

async function hmac(key: ArrayBuffer, data: string): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(data));
}

const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1] ?? "";

const unescapeXml = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
