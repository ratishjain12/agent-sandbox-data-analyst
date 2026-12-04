import { MessageSquarePlus, Trash2 } from "lucide-react";
import type { SessionSummary } from "../api";

interface Props {
  sessions: SessionSummary[] | null;
  activeId: string;
  onSelect: (id: string) => void;
  onNewChat: () => void;
  onDelete?: (id: string) => void;
}

export function Sidebar({ sessions, activeId, onSelect, onNewChat, onDelete }: Props) {
  return (
    <nav className="flex min-h-0 flex-1 flex-col" aria-label="Conversations">
      <div className="p-3">
        <button
          type="button"
          onClick={onNewChat}
          className="flex w-full items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-sm hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900"
        >
          <MessageSquarePlus className="size-4" /> New chat
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {sessions === null && <p className="px-2 text-sm text-zinc-500">Loading…</p>}
        {sessions?.length === 0 && <p className="px-2 text-sm text-zinc-500">No conversations yet.</p>}
        {sessions && groupByDay(sessions).map(([label, items]) => (
          <section key={label} className="mb-3">
            <h2 className="px-2 py-1 text-xs font-medium text-zinc-500">{label}</h2>
            <ul>
              {items.map((s) => (
                <li key={s.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => onSelect(s.id)}
                    aria-current={s.id === activeId ? "page" : undefined}
                    className="w-full truncate rounded-lg px-2 py-1.5 pr-8 text-left text-sm text-zinc-700 hover:bg-zinc-100 aria-[current=page]:bg-zinc-100 aria-[current=page]:font-medium dark:text-zinc-300 dark:hover:bg-zinc-900 dark:aria-[current=page]:bg-zinc-800"
                    title={s.title}
                  >
                    {s.title}
                  </button>
                  {onDelete && (
                    <button
                      type="button"
                      onClick={() => confirm(`Delete "${s.title}"?`) && onDelete(s.id)}
                      aria-label={`Delete ${s.title}`}
                      className="absolute top-1/2 right-1 -translate-y-1/2 rounded p-1 text-zinc-400 opacity-0 hover:text-red-600 focus:opacity-100 group-hover:opacity-100"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </nav>
  );
}

function groupByDay(sessions: SessionSummary[]): [string, SessionSummary[]][] {
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const day = 86_400_000;
  const groups = new Map<string, SessionSummary[]>();
  for (const s of sessions) {
    const label =
      s.updatedAt >= startOfToday
        ? "Today"
        : s.updatedAt >= startOfToday - day
          ? "Yesterday"
          : s.updatedAt >= startOfToday - 7 * day
            ? "Previous 7 days"
            : "Older";
    groups.set(label, [...(groups.get(label) ?? []), s]);
  }
  return [...groups];
}
