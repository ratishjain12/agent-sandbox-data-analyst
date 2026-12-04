import { AuthError, verifyUser, type User } from "./auth";
import type { Env } from "./env";
import { checkUsage, type UsageKind } from "./limiter";
import {
  datasetPrefix,
  deleteDataset,
  deleteSession,
  getTranscript,
  listDatasets,
  listSessions,
  presignPost,
} from "./s3";

export { UsageLimiter } from "./limiter";

const MAX_PROMPT_CHARS = 8000;
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
// AgentCore requires runtime session ids of at least 33 characters.
const SESSION_ID = /^[A-Za-z0-9-]{33,100}$/;
const DATASET_NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,99}\.(parquet|csv|xlsx)$/i;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/api/")) return json({ error: "Not found" }, 404);

    let user: User;
    try {
      user = await verifyUser(request, env);
    } catch (e) {
      return json({ error: e instanceof AuthError ? e.message : "Unauthorized" }, 401);
    }

    const route = `${request.method} ${pathname}`;
    // The public demo login is shared by everyone, so it can't change what other visitors see.
    const demo = !!env.DEMO_USER_SUB && user.sub === env.DEMO_USER_SUB;
    if (demo && (route === "POST /api/uploads" || request.method === "DELETE")) {
      return json({ error: "Uploading and deleting are turned off in the demo account." }, 403);
    }
    try {
      // Counted before validation on purpose: malformed requests from a valid account still count.
      const limited: UsageKind | null =
        route === "POST /api/chat" ? "message" : route === "POST /api/uploads" ? "upload" : null;
      if (limited) {
        const verdict = await checkUsage(env, user.sub, limited, demo);
        if (!verdict.ok) {
          return json({ error: verdict.reason }, 429, { "Retry-After": String(verdict.retryAfter) });
        }
      }
      switch (route) {
        case "GET /api/me":
          return json({ demo });
        case "POST /api/chat":
          return await chat(request, env, user);
        case "POST /api/uploads":
          return await createUpload(request, env, user);
        case "GET /api/datasets":
          return json({ datasets: await listDatasets(env, user.sub) });
        case "GET /api/sessions":
          return json({ sessions: await listSessions(env, user.sub) });
      }
      const datasetName = pathname.match(/^\/api\/datasets\/([^/]+)$/)?.[1];
      if (datasetName && request.method === "DELETE") {
        const name = decodeURIComponent(datasetName);
        if (!DATASET_NAME.test(name)) throw new BadRequest("Invalid dataset name");
        await deleteDataset(env, user.sub, name);
        return new Response(null, { status: 204 });
      }
      // /api/sessions/:id — the id is only ever used under the verified user's own prefix.
      const sessionId = pathname.match(/^\/api\/sessions\/([^/]+)$/)?.[1];
      if (sessionId) {
        if (!SESSION_ID.test(sessionId)) throw new BadRequest("Invalid session id");
        if (request.method === "GET") {
          const transcript = await getTranscript(env, user.sub, sessionId);
          return transcript === null
            ? json({ error: "Conversation not found" }, 404)
            : new Response(transcript, { headers: { "Content-Type": "application/json" } });
        }
        if (request.method === "DELETE") {
          await deleteSession(env, user.sub, sessionId);
          return new Response(null, { status: 204 });
        }
      }
      return json({ error: "Not found" }, 404);
    } catch (e) {
      if (e instanceof BadRequest) return json({ error: e.message }, 400);
      console.error(route, e);
      return json({ error: "Internal error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;

/** Streams the AgentCore Runtime's SSE response straight through; AgentCore re-validates the token. */
async function chat(request: Request, env: Env, user: User): Promise<Response> {
  const { prompt, sessionId } = await body(request);
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > MAX_PROMPT_CHARS) {
    throw new BadRequest(`prompt must be a non-empty string of at most ${MAX_PROMPT_CHARS} characters`);
  }
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) {
    throw new BadRequest("sessionId must be 33-100 letters, digits or dashes");
  }

  const runtimeUrl =
    `https://bedrock-agentcore.${env.AWS_REGION}.amazonaws.com/runtimes/` +
    `${encodeURIComponent(env.RUNTIME_ARN)}/invocations?qualifier=DEFAULT`;
  const upstream = await fetch(runtimeUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${user.token}`,
      "X-Amzn-Bedrock-AgentCore-Runtime-Session-Id": sessionId,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify({ prompt }),
  });

  if (!upstream.ok) {
    console.error("AgentCore invoke failed", upstream.status, await upstream.text());
    // 403 here means the session id belongs to another user (AgentCore pins sessions to identities).
    return json({ error: upstream.status === 403 ? "Session not available" : "Agent unavailable" }, upstream.status === 403 ? 403 : 502);
  }
  return new Response(upstream.body, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
  });
}

/** Returns a presigned POST that can only write users/{sub}/datasets/{filename}, up to the size cap. */
async function createUpload(request: Request, env: Env, user: User): Promise<Response> {
  const { filename, size } = await body(request);
  if (typeof filename !== "string" || !DATASET_NAME.test(filename)) {
    throw new BadRequest("filename must end in .parquet, .csv or .xlsx and use letters, digits, spaces, '.', '_' or '-'");
  }
  if (typeof size !== "number" || !Number.isInteger(size) || size < 1 || size > MAX_UPLOAD_BYTES) {
    throw new BadRequest(`size must be between 1 byte and ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`);
  }
  const upload = await presignPost(env, `${datasetPrefix(user.sub)}${filename}`, MAX_UPLOAD_BYTES);
  return json(upload);
}

async function body(request: Request): Promise<Record<string, unknown>> {
  try {
    const parsed = await request.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new BadRequest("Request body must be a JSON object");
}

class BadRequest extends Error {}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });
