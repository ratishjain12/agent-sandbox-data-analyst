import type { AgentEvent } from "./api";

export interface ToolOutput {
  output: string;
  error: string;
  exit_code: number;
}

export type Part =
  | { kind: "text"; text: string }
  | {
      kind: "tool";
      id: string;
      name: string;
      code: string;
      startedAt: number;
      seconds?: number;
      status?: "success" | "error";
      result?: ToolOutput | string;
    }
  | { kind: "artifact"; artifact: Artifact };

export type Artifact =
  | { kind: "chart"; name: string; figure: { data: unknown[]; layout?: Record<string, unknown> } }
  | { kind: "table"; name: string; csv: string }
  | { kind: "too_large"; name: string };

/** Latest version of every artifact in the conversation, newest first (re-saving a name updates it). */
export function collectArtifacts(messages: Message[]): Artifact[] {
  const latest = new Map<string, Artifact>();
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.kind === "artifact") {
        latest.delete(part.artifact.name);
        latest.set(part.artifact.name, part.artifact);
      }
    }
  }
  return [...latest.values()].reverse();
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  parts: Part[];
  error?: string;
}

/** Folds one server event into the assistant message being streamed (always the last message). */
export function applyEvent(messages: Message[], event: AgentEvent): Message[] {
  const last = messages.at(-1);
  if (!last || last.role !== "assistant") return messages;
  const parts = [...last.parts];

  switch (event.type) {
    case "text": {
      const tail = parts.at(-1);
      if (tail?.kind === "text") parts[parts.length - 1] = { ...tail, text: tail.text + event.text };
      else parts.push({ kind: "text", text: event.text });
      break;
    }
    case "tool_start": {
      const input = event.input as { code?: string; command?: string };
      parts.push({
        kind: "tool",
        id: event.id,
        name: event.name,
        code: input.code ?? input.command ?? JSON.stringify(event.input, null, 2),
        startedAt: Date.now(),
      });
      break;
    }
    case "tool_end": {
      const i = parts.findIndex((p) => p.kind === "tool" && p.id === event.id);
      const tool = parts[i];
      if (tool?.kind === "tool") {
        parts[i] = {
          ...tool,
          status: event.status,
          seconds: (Date.now() - tool.startedAt) / 1000,
          result: parseToolOutput(event.output),
        };
      }
      break;
    }
    case "artifact": {
      const artifact: Artifact =
        event.kind === "chart"
          ? { kind: "chart", name: event.name, figure: event.content as Extract<Artifact, { kind: "chart" }>["figure"] }
          : event.kind === "table"
            ? { kind: "table", name: event.name, csv: String(event.content) }
            : { kind: "too_large", name: event.name };
      parts.push({ kind: "artifact", artifact });
      break;
    }
    case "error":
      return [...messages.slice(0, -1), { ...last, parts, error: event.message }];
    case "done":
      return messages;
  }
  return [...messages.slice(0, -1), { ...last, parts }];
}

function parseToolOutput(raw: string): ToolOutput | string {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "output" in parsed) return parsed as ToolOutput;
  } catch {
    // Not the vended tools' {output, error, exit_code} JSON (e.g. truncated); show it as text.
  }
  return raw;
}

// --- Browser storage: only which conversation each user had open. Transcripts live on the server,
// so nothing here can show one user's chats to another person using the same browser.

const PREFIX = "analyst:";
const openSessionKey = (sub: string) => `${PREFIX}${sub}:open-session`;

export const newSessionId = () => crypto.randomUUID(); // 36 chars; AgentCore needs >= 33

export function getOpenSession(sub: string): string | null {
  try {
    return localStorage.getItem(openSessionKey(sub));
  } catch {
    return null;
  }
}

export function setOpenSession(sub: string, sessionId: string) {
  try {
    localStorage.setItem(openSessionKey(sub), sessionId);
  } catch {
    // Private mode or blocked storage: reload just opens a new chat.
  }
}

/** Removes everything this app stored for the user, plus data from older versions of the app. */
export function clearLocalData(sub: string) {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(`${PREFIX}${sub}:`) || key === `${PREFIX}session` || key.startsWith(`${PREFIX}messages:`)) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // Nothing stored.
  }
}
