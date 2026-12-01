import { ChevronRight, LoaderCircle, SquareTerminal, TriangleAlert } from "lucide-react";
import { useState } from "react";
import type { Part } from "../chat";

const LABELS: Record<string, [running: string, done: string]> = {
  python_repl: ["Running Python", "Ran Python"],
  shell: ["Running a command", "Ran a command"],
};

export function ToolStep({ tool }: { tool: Extract<Part, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  const running = !tool.status;
  const [runningLabel, doneLabel] = LABELS[tool.name] ?? [`Running ${tool.name}`, `Ran ${tool.name}`];
  const result = typeof tool.result === "string" ? { output: tool.result, error: "", exit_code: 0 } : tool.result;
  const failed = tool.status === "error" || (result?.exit_code ?? 0) !== 0;

  return (
    <div className="my-2 rounded-lg border border-zinc-200 text-sm dark:border-zinc-800">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-zinc-600 hover:bg-zinc-50 dark:text-zinc-400 dark:hover:bg-zinc-900"
      >
        {running ? (
          <LoaderCircle className="size-4 animate-spin" />
        ) : failed ? (
          <TriangleAlert className="size-4 text-amber-600" />
        ) : (
          <SquareTerminal className="size-4" />
        )}
        <span className="flex-1">
          {running ? `${runningLabel}…` : failed ? `${doneLabel} · error` : doneLabel}
        </span>
        {tool.seconds !== undefined && <span className="tabular-nums text-xs">{tool.seconds.toFixed(1)}s</span>}
        <ChevronRight className={`size-4 transition-transform ${open ? "rotate-90" : ""}`} />
      </button>
      {open && (
        <div className="space-y-2 border-t border-zinc-200 p-3 dark:border-zinc-800">
          <pre className="code">{tool.code}</pre>
          {result?.output && <pre className="code">{result.output}</pre>}
          {result?.error && <pre className="code text-red-700 dark:text-red-400">{result.error}</pre>}
        </div>
      )}
    </div>
  );
}
