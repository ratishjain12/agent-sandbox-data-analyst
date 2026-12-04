import { LogOut, Menu, MessageSquarePlus, X } from "lucide-react";
import type { User } from "oidc-client-ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { deleteSession, getMe, getSession, listDatasets, listSessions, type Dataset, type SessionSummary } from "./api";
import { loadUser, signIn, signOut } from "./auth";
import { collectArtifacts, getOpenSession, newSessionId, setOpenSession, type Message } from "./chat";
import { artifactDomId } from "./components/ArtifactCard";
import { Chat } from "./components/Chat";
import { Sidebar } from "./components/Sidebar";
import { Workspace } from "./components/Workspace";

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    loadUser()
      .then(setUser)
      .catch((e) => {
        setAuthError(e instanceof Error ? e.message : "Sign-in failed");
        setUser(null);
      });
  }, []);

  if (user === undefined) return null;
  if (!user) return <SignIn error={authError} />;
  // Keyed by user: a different account never sees the previous one's in-memory state.
  return <Analyst key={user.profile.sub} sub={user.profile.sub} email={String(user.profile.email ?? "")} />;
}

function SignIn({ error }: { error: string | null }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-4 text-center">
      <h1 className="text-2xl font-semibold">Data Analyst</h1>
      <p className="max-w-sm text-sm text-zinc-500">
        Upload a dataset and ask questions in plain English. Code runs in an isolated sandbox.
      </p>
      <button
        type="button"
        onClick={() => signIn()}
        className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
      >
        Sign in
      </button>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </main>
  );
}

function Analyst({ sub, email }: { sub: string; email: string }) {
  const [sessionId, setSessionId] = useState(() => getOpenSession(sub) ?? newSessionId());
  const [messages, setMessagesState] = useState<Message[]>([]);
  const [loadingChat, setLoadingChat] = useState(false);
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null);
  const [datasets, setDatasets] = useState<Dataset[] | null>(null);
  const [demo, setDemo] = useState(false);
  const [tab, setTab] = useState<"chat" | "workspace">("chat");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [focusedArtifact, setFocusedArtifact] = useState<string | null>(null);
  const [prefill, setPrefill] = useState<{ text: string; id: number } | null>(null);

  const askAbout = useCallback((dataset: string) => {
    setPrefill({ text: `Give me an overview of ${dataset}: what it contains, its columns, and anything notable.`, id: Date.now() });
    setTab("chat");
  }, []);
  const activeSession = useRef(sessionId);
  const artifacts = useMemo(() => collectArtifacts(messages), [messages]);

  const refreshSessions = useCallback(() => {
    listSessions().then(setSessions).catch(() => setSessions((s) => s ?? []));
  }, []);
  const refreshDatasets = useCallback(async () => setDatasets(await listDatasets()), []);

  const openSession = useCallback(
    (id: string, { fetch = true } = {}) => {
      activeSession.current = id;
      setSessionId(id);
      setOpenSession(sub, id);
      setMessagesState([]);
      setFocusedArtifact(null);
      setTab("chat");
      setDrawerOpen(false);
      if (!fetch) return;
      setLoadingChat(true);
      getSession(id)
        .then((saved) => activeSession.current === id && setMessagesState(saved ?? []))
        .catch(() => activeSession.current === id && setMessagesState([]))
        .finally(() => activeSession.current === id && setLoadingChat(false));
    },
    [sub],
  );
  const newChat = useCallback(() => openSession(newSessionId(), { fetch: false }), [openSession]);

  useEffect(() => {
    const stored = getOpenSession(sub);
    if (stored) openSession(stored);
    refreshSessions();
    refreshDatasets().catch(() => setDatasets([]));
    getMe()
      .then((me) => setDemo(me.demo))
      .catch(() => {});
  }, [sub, openSession, refreshSessions, refreshDatasets]);

  // Bound to one session: a stream still finishing for a chat you navigated away from is ignored.
  const setMessages = useCallback(
    (update: (m: Message[]) => Message[]) => {
      if (activeSession.current === sessionId) setMessagesState(update);
    },
    [sessionId],
  );

  const openArtifact = useCallback((name: string) => {
    setFocusedArtifact(name);
    setTab("workspace"); // on phones the panel is a tab; on desktop it's always visible
    requestAnimationFrame(() => {
      document.getElementById(artifactDomId(name))?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }, []);

  async function removeSession(id: string) {
    await deleteSession(id);
    if (id === sessionId) newChat();
    refreshSessions();
  }

  const names = datasets?.map((d) => d.name) ?? [];
  const sidebar = (
    <Sidebar
      sessions={sessions}
      activeId={sessionId}
      onSelect={openSession}
      onNewChat={newChat}
      onDelete={demo ? undefined : removeSession}
    />
  );

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-zinc-200 px-4 dark:border-zinc-800">
        <button type="button" onClick={() => setDrawerOpen(true)} className="icon-button -ml-2 lg:hidden" aria-label="Conversations">
          <Menu className="size-4" />
        </button>
        <span className="hidden font-semibold whitespace-nowrap sm:inline">Data Analyst</span>
        <nav className="ml-4 flex gap-1 lg:hidden" aria-label="Panels">
          {(["chat", "workspace"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              aria-pressed={tab === t}
              className="rounded-md px-2 py-1 text-sm whitespace-nowrap text-zinc-500 aria-pressed:bg-zinc-100 aria-pressed:text-zinc-900 dark:aria-pressed:bg-zinc-800 dark:aria-pressed:text-zinc-100"
            >
              {t === "workspace" ? "Data & artifacts" : "Chat"}
            </button>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-1">
          <span className="mr-2 hidden text-sm text-zinc-500 sm:inline">{email}</span>
          <button type="button" onClick={newChat} className="icon-button lg:hidden" aria-label="New chat" title="New chat">
            <MessageSquarePlus className="size-4" />
          </button>
          <button type="button" onClick={() => signOut()} className="icon-button" aria-label="Sign out" title="Sign out">
            <LogOut className="size-4" />
          </button>
        </div>
      </header>

      {demo && (
        <p className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-center text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          Shared demo account: everyone signed in here sees the same chats, uploads are off, and all visitors share 15
          messages a day. Chats reset every night (00:00 UTC).
        </p>
      )}
      <main className="flex min-h-0 flex-1">
        <div className="hidden w-64 shrink-0 flex-col border-r border-zinc-200 lg:flex dark:border-zinc-800">{sidebar}</div>
        {drawerOpen && (
          <div className="fixed inset-0 z-20 lg:hidden">
            <button type="button" aria-label="Close conversations" className="absolute inset-0 bg-black/40" onClick={() => setDrawerOpen(false)} />
            <div className="absolute inset-y-0 left-0 flex w-72 flex-col bg-white shadow-xl dark:bg-zinc-950">
              <div className="flex h-12 items-center justify-between border-b border-zinc-200 px-4 dark:border-zinc-800">
                <span className="font-medium">Conversations</span>
                <button type="button" onClick={() => setDrawerOpen(false)} className="icon-button -mr-2" aria-label="Close">
                  <X className="size-4" />
                </button>
              </div>
              {sidebar}
            </div>
          </div>
        )}

        <div className={`min-h-0 flex-1 flex-col ${tab === "chat" ? "flex" : "hidden"} lg:flex`}>
          {loadingChat ? (
            <p className="m-auto animate-pulse text-sm text-zinc-500">Loading conversation…</p>
          ) : (
            <Chat
              key={sessionId}
              sessionId={sessionId}
              messages={messages}
              setMessages={setMessages}
              datasets={names}
              onOpenArtifact={openArtifact}
              onTurnEnd={refreshSessions}
              prefill={prefill}
            />
          )}
        </div>
        <div
          className={`min-h-0 w-full flex-col border-zinc-200 lg:w-[400px] lg:shrink-0 lg:border-l dark:border-zinc-800 ${
            tab === "workspace" ? "flex" : "hidden"
          } lg:flex`}
        >
          <Workspace
            datasets={datasets}
            artifacts={artifacts}
            focusedArtifact={focusedArtifact}
            onDatasetsChanged={refreshDatasets}
            onAskAbout={askAbout}
            readOnly={demo}
          />
        </div>
      </main>
    </div>
  );
}
