import { accessToken, signIn } from "./auth";
import type { Message } from "./chat";

export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "tool_start"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_end"; id: string; status: "success" | "error"; output: string }
  | { type: "artifact"; kind: "chart" | "table" | "too_large"; name: string; content: unknown }
  | { type: "done"; usage: { input_tokens: number; output_tokens: number } }
  | { type: "error"; message: string };

export interface Dataset {
  name: string;
  size: number;
  lastModified: string;
}

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${await accessToken()}`, "Content-Type": "application/json" },
  });
  if (response.status === 401) {
    await signIn();
    throw new Error("Session expired, signing in again");
  }
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error(error);
  }
  return response;
}

export async function streamChat(prompt: string, sessionId: string, onEvent: (e: AgentEvent) => void, signal?: AbortSignal) {
  const response = await api("/chat", { method: "POST", body: JSON.stringify({ prompt, sessionId }), signal });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const frames = buffer.split("\n\n");
    buffer = frames.pop()!;
    for (const frame of frames) {
      const data = frame.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
      if (!data) continue;
      const event = JSON.parse(data);
      // The runtime SDK reports unhandled failures as {error, error_type, message} rather than our schema.
      onEvent("type" in event ? event : { type: "error", message: event.message ?? "Agent error" });
    }
  }
}

export interface SessionSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

export async function getMe(): Promise<{ demo: boolean }> {
  return (await api("/me")).json();
}

export async function listSessions(): Promise<SessionSummary[]> {
  const { sessions } = await (await api("/sessions")).json();
  return sessions;
}

/** The saved messages of a conversation, or null if it has none yet (e.g. a brand-new chat). */
export async function getSession(id: string): Promise<Message[] | null> {
  try {
    const { messages } = await (await api(`/sessions/${encodeURIComponent(id)}`)).json();
    return messages;
  } catch (e) {
    if (e instanceof Error && e.message === "Conversation not found") return null;
    throw e;
  }
}

export async function deleteSession(id: string): Promise<void> {
  await api(`/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function deleteDataset(name: string): Promise<void> {
  await api(`/datasets/${encodeURIComponent(name)}`, { method: "DELETE" });
}

export async function listDatasets(): Promise<Dataset[]> {
  const { datasets } = await (await api("/datasets")).json();
  return datasets;
}

/** Uploads straight to S3 with a presigned POST; the file never passes through the Worker. */
export async function uploadDataset(file: File): Promise<void> {
  const { url, fields } = await (await api("/uploads", {
    method: "POST",
    body: JSON.stringify({ filename: file.name, size: file.size }),
  })).json();
  const form = new FormData();
  for (const [key, value] of Object.entries(fields as Record<string, string>)) form.append(key, value);
  form.append("file", file); // must be the last field for S3 POST uploads
  const response = await fetch(url, { method: "POST", body: form });
  if (!response.ok) {
    const code = (await response.text()).match(/<Code>([^<]+)/)?.[1];
    throw new Error(`Upload failed${code ? `: ${code}` : ""}`);
  }
}
