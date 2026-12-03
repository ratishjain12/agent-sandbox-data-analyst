import { ArrowUp, ChartColumn, FileWarning, Square, Table2 } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { streamChat } from "../api";
import { applyEvent, type Artifact, type Message } from "../chat";
import { artifactTitle } from "./ArtifactCard";
import { ToolStep } from "./ToolStep";

interface Props {
  sessionId: string;
  messages: Message[];
  setMessages: (update: (messages: Message[]) => Message[]) => void;
  datasets: string[];
  onOpenArtifact: (name: string) => void;
  /** Called when a turn finishes (the server has saved the transcript by then). */
  onTurnEnd: () => void;
  prefill: { text: string; id: number } | null;
}

export function Chat({ sessionId, messages, setMessages, datasets, onOpenArtifact, onTurnEnd, prefill }: Props) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!prefill) return;
    setInput(prefill.text);
    textarea.current?.focus();
  }, [prefill]);

  // Block body on purpose: scrollIntoView now returns a Promise in Chrome, and an effect's return
  // value is treated as its cleanup; React would call the Promise on unmount and crash the app.
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages]);

  // Leaving this chat stops reading its stream; the server still finishes and saves the turn.
  useEffect(() => () => abort.current?.abort(), []);

  async function send(prompt: string) {
    if (!prompt.trim() || busy) return;
    setInput("");
    setBusy(true);
    setMessages((m) => [
      ...m,
      { id: crypto.randomUUID(), role: "user", parts: [{ kind: "text", text: prompt }] },
      { id: crypto.randomUUID(), role: "assistant", parts: [] },
    ]);
    abort.current = new AbortController();
    try {
      await streamChat(prompt, sessionId, (event) => setMessages((m) => applyEvent(m, event)), abort.current.signal);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) {
        setMessages((m) => applyEvent(m, { type: "error", message: e instanceof Error ? e.message : "Request failed" }));
      }
    } finally {
      setBusy(false);
      abort.current = null;
      onTurnEnd();
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    send(input);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(input);
    }
  }

  const suggestions = datasets.length
    ? [`What's in ${datasets[0]}?`, `Summarize the key numbers in ${datasets[0]}`]
    : ["Upload a dataset on the right to get started"];

  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label="Chat">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-4 py-6">
          {messages.length === 0 && (
            <div className="mt-[18vh] text-center">
              <h1 className="text-xl font-medium text-zinc-900 dark:text-zinc-100">What do you want to know?</h1>
              <p className="mt-1 text-sm text-zinc-500">Ask in plain English. Analysis runs in an isolated sandbox.</p>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                {suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    disabled={!datasets.length}
                    onClick={() => send(s)}
                    className="rounded-full border border-zinc-200 px-3 py-1.5 text-sm text-zinc-600 hover:bg-zinc-50 disabled:cursor-default disabled:hover:bg-transparent dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {messages.map((message, i) => (
            <MessageView
              key={message.id}
              message={message}
              pending={busy && i === messages.length - 1}
              onOpenArtifact={onOpenArtifact}
            />
          ))}
          <div ref={bottom} />
        </div>
      </div>

      <form onSubmit={onSubmit} className="mx-auto w-full max-w-3xl px-4 pb-4">
        <div className="flex items-end gap-2 rounded-2xl border border-zinc-300 bg-white p-2 focus-within:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900">
          <textarea
            ref={textarea}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            rows={1}
            maxLength={8000}
            placeholder="Ask about your data…"
            aria-label="Message"
            className="field-sizing-content max-h-48 min-h-9 flex-1 resize-none bg-transparent px-2 py-1.5 text-[15px] outline-none placeholder:text-zinc-400"
          />
          {busy ? (
            <button type="button" onClick={() => abort.current?.abort()} aria-label="Stop" className="send-button">
              <Square className="size-3.5 fill-current" />
            </button>
          ) : (
            <button type="submit" disabled={!input.trim()} aria-label="Send" className="send-button">
              <ArrowUp className="size-4" />
            </button>
          )}
        </div>
        {busy && input.trim() && (
          <p className="mt-1.5 px-2 text-xs text-zinc-500" role="status">
            Your message is saved. Send it when the current answer finishes.
          </p>
        )}
      </form>
    </section>
  );
}

function MessageView({
  message,
  pending,
  onOpenArtifact,
}: {
  message: Message;
  pending: boolean;
  onOpenArtifact: (name: string) => void;
}) {
  if (message.role === "user") {
    const text = message.parts.map((p) => (p.kind === "text" ? p.text : "")).join("");
    return (
      <div className="my-4 flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-zinc-100 px-4 py-2.5 text-[15px] dark:bg-zinc-800">
          {text}
        </div>
      </div>
    );
  }
  const lastChip = new Map<string, number>();
  message.parts.forEach((part, i) => part.kind === "artifact" && lastChip.set(part.artifact.name, i));

  return (
    <div className="my-4 text-[15px] leading-relaxed">
      {message.parts.map((part, i) =>
        part.kind === "tool" ? (
          <ToolStep key={part.id} tool={part} />
        ) : part.kind === "artifact" ? (
          lastChip.get(part.artifact.name) === i && (
            <ArtifactChip key={i} artifact={part.artifact} onOpen={() => onOpenArtifact(part.artifact.name)} />
          )
        ) : (
          <div key={i} className="md">
            <Markdown remarkPlugins={[remarkGfm]}>{part.text}</Markdown>
          </div>
        ),
      )}
      {pending && message.parts.length === 0 && <p className="animate-pulse text-sm text-zinc-500">Thinking…</p>}
      {message.error && (
        <p role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {message.error}
        </p>
      )}
    </div>
  );
}

function ArtifactChip({ artifact, onOpen }: { artifact: Artifact; onOpen: () => void }) {
  const Icon = artifact.kind === "chart" ? ChartColumn : artifact.kind === "table" ? Table2 : FileWarning;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="my-1 mr-2 inline-flex max-w-full items-center gap-2 rounded-lg border border-zinc-200 px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900"
    >
      <Icon className="size-4 shrink-0" />
      <span className="truncate">{artifactTitle(artifact)}</span>
    </button>
  );
}
