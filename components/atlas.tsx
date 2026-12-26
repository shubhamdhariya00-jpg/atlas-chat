"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  Archive, ArrowDown, ArrowUp, BookOpen, ChevronDown, ChevronRight, Code2, FileText, LibraryBig,
  Menu, MessageCircle, MoreHorizontal, Paperclip, Pencil, Plus, RotateCw, Search, Settings2,
  Square, Trash2, X,
} from "lucide-react";
import type { ChatEvent, Citation, Conversation, Document, Message, Page, Session, Source, Workspace } from "../lib/types";
import { Library } from "./library";
import { CopyButton, Markdown } from "./markdown";
import { Settings } from "./settings";
import { errorText, Logo, Overlay, request, saveDownload } from "./ui";

type ThreadData = { thread: Conversation; messages: Message[]; before: string | null };
type Branch = Pick<Message, "id" | "content" | "status">;
const emptyPage = { items: [], next: null };
const suggestions = [
  { icon: BookOpen, style: "lavender", title: "Explore my documents", description: "Ask a question and find the source.", prompt: "What are the goals of Project Aurora?", library: true },
  { icon: Pencil, style: "peach", title: "Write a first draft", description: "Start an email, outline, or plan.", prompt: "Draft a friendly email inviting my team to a 30-minute project kickoff.", library: false },
  { icon: Code2, style: "mint", title: "Work through code", description: "Explain, debug, or build something.", prompt: "Explain how async and await work in JavaScript with a small example.", library: false },
];
const accept = ".pdf,.docx,.txt,.md,.markdown";

function SignIn({ complete }: { complete: () => Promise<void> }) {
  const [signUp, setSignUp] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await request(signUp ? "auth/sign-up/email" : "auth/sign-in/email", undefined, {
        method: "POST", body: JSON.stringify(Object.fromEntries(form)),
      });
      await complete();
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }
  return <div className="auth-screen"><form className="auth-card" onSubmit={submit}>
    <Logo /><h1>{signUp ? "Create your account" : "Sign in to Atlas"}</h1>
    {signUp && <label>Name<input className="field" name="name" autoComplete="name" required maxLength={80} /></label>}
    <label>Email<input className="field" name="email" type="email" autoComplete="email" required /></label>
    <label>Password<input className="field" name="password" type="password" autoComplete={signUp ? "new-password" : "current-password"}
      minLength={signUp ? 12 : 1} maxLength={128} required /></label>
    {error && <p role="alert" className="danger">{error}</p>}
    <button className="primary" disabled={busy}>{busy ? "Please wait…" : signUp ? "Create account" : "Sign in"}</button>
    <button type="button" className="text-button" onClick={() => { setSignUp(!signUp); setError(""); }}>
      {signUp ? "Already have an account? Sign in" : "New to Atlas? Create an account"}
    </button>
  </form></div>;
}

function ConversationSearch({ workspace, open, notify }: {
  workspace: string; open: (id: string) => void; notify: (message: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState(false);
  const [results, setResults] = useState<Page<Conversation>>(emptyPage);
  const [loading, setLoading] = useState(true);
  const path = `conversations?q=${encodeURIComponent(query.trim())}&archived=${archived ? 1 : 0}`;
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      request<Page<Conversation>>(path, workspace, { signal: controller.signal })
        .then(setResults).catch(error => { if (!controller.signal.aborted) notify(errorText(error)); })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [path, workspace, notify]);
  return <div className="search-dialog">
    <label className="search-field"><Search size={18} /><input autoFocus placeholder="Search titles and messages" aria-label="Search titles and messages"
      value={query} onChange={event => { setQuery(event.target.value); setLoading(true); }} /></label>
    <label className="check-toggle"><input type="checkbox" checked={archived} onChange={event => { setArchived(event.target.checked); setLoading(true); }} /> Archived conversations</label>
    {loading ? <p role="status" className="muted">Searching…</p> : !results.items.length ? <p className="muted">No conversations found.</p> :
      <div className="search-results">{results.items.map(item => <button key={item.id} onClick={() => open(item.id)}>
        <MessageCircle size={16} /><span>{item.title}</span><ChevronRight size={15} /></button>)}</div>}
    {!loading && results.next && <button className="quiet-button" onClick={async () => {
      try {
        const page = await request<Page<Conversation>>(`${path}&cursor=${encodeURIComponent(results.next || "")}`, workspace);
        setResults({ items: [...results.items, ...page.items], next: page.next });
      } catch (error) { notify(errorText(error)); }
    }}>Load more</button>}
  </div>;
}

export function Atlas() {
  const [session, setSession] = useState<Session | null>(null);
  const [workspaceId, setWorkspaceId] = useState("");
  const [conversations, setConversations] = useState<Page<Conversation>>(emptyPage);
  const [documents, setDocuments] = useState<Page<Document>>(emptyPage);
  const [view, setView] = useState<"chat" | "library">("chat");
  const [thread, setThread] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [before, setBefore] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [library, setLibrary] = useState(false);
  const [selected, setSelected] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dark, setDark] = useState(false);
  const [menu, setMenu] = useState(false);
  const [workspaceMenu, setWorkspaceMenu] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const [modal, setModal] = useState<"search" | "settings" | "rename" | "delete" | "versions" | null>(null);
  const [rename, setRename] = useState("");
  const [versions, setVersions] = useState<Branch[]>([]);
  const [editing, setEditing] = useState<Message | null>(null);
  const [source, setSource] = useState<{ item: Source; data?: Citation; error?: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const mounted = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const uploadVersion = useRef<string | undefined>(undefined);
  const uploadForChat = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef(workspaceId);
  workspaceRef.current = workspaceId;
  const workspace = session?.workspaces?.find(item => item.id === workspaceId);
  const notify = useCallback((message: string) => setNotice(message), []);

  const loadSession = useCallback(async () => {
    const data = await request<Session>("session", undefined, { method: "POST", body: "{}" });
    setSession(data);
    if (data.workspaces?.length) {
      const saved = localStorage.getItem("atlas-workspace");
      setWorkspaceId(data.workspaces.find(item => item.id === saved)?.id ?? data.workspaces[0].id);
    }
  }, []);
  useEffect(() => {
    if (mounted.current) return;
    mounted.current = true;
    setDark(localStorage.getItem("atlas-theme") === "dark");
    void loadSession().catch(cause => setError(errorText(cause)));
  }, [loadSession]);
  useEffect(() => { document.documentElement.dataset.theme = dark ? "dark" : "light"; }, [dark]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  const loadConversations = useCallback(async () => {
    if (!workspaceId) return;
    const data = await request<Page<Conversation>>("conversations", workspaceId);
    if (workspaceRef.current === workspaceId) setConversations(data);
  }, [workspaceId]);
  const loadDocuments = useCallback(async () => {
    if (!workspaceId) return;
    const data = await request<Page<Document>>("documents", workspaceId);
    if (workspaceRef.current === workspaceId) {
      setDocuments(previous => ({ items: [...data.items, ...previous.items.slice(30).filter(file => !data.items.some(item => item.id === file.id))], next: previous.items.length > 30 ? previous.next : data.next }));
    }
  }, [workspaceId]);
  useEffect(() => {
    if (!workspaceId) return;
    void loadConversations().catch(cause => notify(errorText(cause)));
    void loadDocuments().catch(cause => notify(errorText(cause)));
  }, [workspaceId, loadConversations, loadDocuments, notify]);
  const pendingUpload = documents.items.some(file => ["queued", "working"].includes(file.status));
  useEffect(() => {
    if (!pendingUpload) return;
    const timer = setInterval(() => void loadDocuments().catch(() => {}), 1800);
    return () => clearInterval(timer);
  }, [pendingUpload, loadDocuments]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && workspaceId) {
        event.preventDefault();
        setModal(old => old === "search" ? null : "search");
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [workspaceId]);
  useEffect(() => {
    if (input.current) {
      input.current.style.height = "auto";
      input.current.style.height = `${Math.min(input.current.scrollHeight, 155)}px`;
    }
  }, [draft, view]);

  function reset() {
    sequence.current += 1;
    setOpening(false);
    setThread(null);
    setMessages([]);
    setBefore(null);
    setDraft("");
    setEditing(null);
    setSelected([]);
    setError("");
    setView("chat");
    setMobileNav(false);
  }

  function switchWorkspace(id: string) {
    if (busy) return;
    reset();
    setWorkspaceMenu(false);
    setMenu(false);
    setModal(null);
    if (id === workspaceId) return;
    setConversations(emptyPage);
    setDocuments(emptyPage);
    setLibrary(false);
    setWorkspaceId(id);
    localStorage.setItem("atlas-workspace", id);
  }

  async function openThread(id: string) {
    if (active.current) { notify("Stop the current reply before opening another chat."); return; }
    const current = ++sequence.current;
    setOpening(true);
    setModal(null);
    setMobileNav(false);
    setError("");
    setMenu(false);
    try {
      const data = await request<ThreadData>(`conversations/${id}`, workspaceId);
      if (current !== sequence.current) return;
      setThread(data.thread);
      setMessages(data.messages);
      setBefore(data.before);
      setDraft("");
      setEditing(null);
      setSelected([]);
      setView("chat");
      requestAnimationFrame(() => scroll.current?.scrollTo(0, scroll.current.scrollHeight));
    } catch (cause) { if (current === sequence.current) notify(errorText(cause)); }
    finally { if (current === sequence.current) setOpening(false); }
  }

  async function send(action: "send" | "edit" | "regenerate", text: string, messageId?: string) {
    if (active.current || opening || uploading || thread?.archived || (action !== "regenerate" && !text.trim())) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    setMenu(false);
    const original = text;
    let started = false;
    let ended = false;
    setDraft("");
    setEditing(null);
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json", "x-atlas-workspace": workspaceId },
        body: JSON.stringify({ action, text, messageId, conversationId: thread?.id, library, documentIds: selected.map(file => file.id) }),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || "Could not start the reply.");
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      function updateReply(update: (last: Message) => Message) {
        setMessages(old => {
          const last = old.at(-1);
          return last?.role === "assistant" ? [...old.slice(0, -1), update(last)] : old;
        });
      }
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line) as ChatEvent;
          if (event.type === "start") {
            started = true;
            setThread(event.conversation);
            setMessages(event.messages);
            setBefore(event.messages[0]?.parent_id ? event.messages[0].id : null);
            void loadConversations().catch(() => {});
          }
          if (event.type === "sources") updateReply(last => ({ ...last, sources: event.sources }));
          if (event.type === "delta") updateReply(last => ({ ...last, content: last.content + event.text }));
          if (event.type === "done") {
            ended = true;
            updateReply(last => ({ ...last, status: event.status }));
          }
          if (event.type === "error") setError(event.message);
        }
        requestAnimationFrame(() => {
          const box = scroll.current;
          if (box && (box.scrollHeight - box.clientHeight - box.scrollTop < 270 || lines.some(line => line.includes('"type":"start"')))) {
            box.scrollTo(0, box.scrollHeight);
          }
        });
      }
      if (!ended) throw new Error("The reply was interrupted. You can regenerate it.");
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorText(cause));
      if (started && !ended) setMessages(old => {
        const last = old.at(-1);
        return last ? [...old.slice(0, -1), { ...last, status: controller.signal.aborted ? "stopped" : "failed" }] : old;
      });
      if (!started && action !== "regenerate") setDraft(original);
    } finally {
      active.current = null;
      setBusy(false);
    }
  }

  async function showSource(item: Source) {
    setSource({ item });
    try {
      const data = await request<Citation>(`citations/${item.id}`, workspaceId);
      setSource(previous => previous?.item.id === item.id ? { item, data } : previous);
    } catch (cause) { setSource(previous => previous?.item.id === item.id ? { item, error: errorText(cause) } : previous); }
  }

  function selectFile(file: { id: string; name: string }) {
    if (selected.length >= 8 && !selected.some(item => item.id === file.id)) { notify("You can select up to eight files per chat."); return; }
    setSelected(previous => previous.some(item => item.id === file.id) ? previous : [...previous, file].slice(0, 8));
    setLibrary(true);
  }

  function chooseUpload(forChat: boolean, version?: string) {
    uploadForChat.current = forChat;
    uploadVersion.current = version;
    if (upload.current) upload.current.multiple = !version;
    upload.current?.click();
  }

  async function handleFiles(files: FileList | null) {
    if (!files?.length) return;
    const version = uploadVersion.current;
    const forChat = uploadForChat.current;
    setUploading(true);
    try {
      for (const file of Array.from(files).slice(0, version ? 1 : 8)) {
        try {
          const path = version ? `documents/${version}/versions` : "documents";
          const result = await request<{ id: string; duplicate: boolean }>(`${path}?name=${encodeURIComponent(file.name)}`, workspaceId, { method: "POST", body: file });
          if (forChat) selectFile({ id: result.id, name: file.name });
          notify(result.duplicate ? "This file is already in your library." : "Upload received. Indexing will start shortly.");
        } catch (cause) { notify(errorText(cause)); }
      }
    } finally {
      await loadDocuments().catch(cause => notify(errorText(cause)));
      setUploading(false);
      if (upload.current) upload.current.value = "";
    }
  }

  async function changeThread(update: Record<string, unknown> | null) {
    if (!thread) return;
    try {
      if (update) {
        const updated = await request<Conversation>(`conversations/${thread.id}`, workspaceId, { method: "PATCH", body: JSON.stringify(update) });
        setThread(updated);
      } else {
        await request(`conversations/${thread.id}`, workspaceId, { method: "DELETE" });
        reset();
      }
      await loadConversations();
      setModal(null);
      setMenu(false);
    } catch (cause) { notify(errorText(cause)); }
  }

  async function showVersions(message: Message) {
    if (!thread) return;
    try {
      const data = await request<Branch[]>(`conversations/${thread.id}/branches/${message.id}`, workspaceId);
      setVersions(data);
      setModal("versions");
    } catch (cause) { notify(errorText(cause)); }
  }

  function populate(text: string, useLibrary: boolean) {
    setView("chat");
    setLibrary(useLibrary);
    setDraft(text);
    setEditing(null);
    requestAnimationFrame(() => input.current?.focus());
  }

  if (!session) return <div className="load-screen"><Logo /><span>{error || "Opening Atlas…"}</span>
    {error && <button className="quiet-button" onClick={() => { setError(""); void loadSession().catch(cause => setError(errorText(cause))); }}>Try again</button>}</div>;
  if (!session.signedIn) return <SignIn complete={loadSession} />;
  if (!workspace) return <div className="load-screen"><Logo /> Opening workspace…</div>;

  const isHome = !messages.length && !thread;
  const selectedPending = selected.some(item => {
    const file = documents.items.find(doc => doc.id === item.id);
    return file && !file.indexed;
  });
  const submit = () => void send(editing ? "edit" : "send", draft, editing?.id);

  return <div className="app-shell">
    {mobileNav && <button type="button" className="mobile-scrim" aria-label="Close navigation" onClick={() => setMobileNav(false)} />}
    <aside className={`sidebar ${mobileNav ? "sidebar-open" : ""}`} aria-label="Workspace navigation">
      <div className="brand"><Logo /><div><strong>Atlas<span>.</span></strong><small>AI WORKSPACE</small></div></div>
      <button className="new-chat" disabled={busy} onClick={reset}><Plus size={20} /> New chat</button>
      <nav className="navigation">
        <button onClick={() => { setModal("search"); setMobileNav(false); }}><Search size={18} /> Search chats <kbd>⌘ K</kbd></button>
        <button className={view === "library" ? "nav-active" : ""} onClick={() => { setView("library"); setMobileNav(false); }}>
          <LibraryBig size={18} /> Knowledge library</button>
      </nav>
      <div className="recents">
        <div className="sidebar-label"><span>Recent chats</span><button className="icon-button" title="Find archived chats" aria-label="Find archived chats" onClick={() => setModal("search")}><Archive size={15} /></button></div>
        {conversations.items.length ? conversations.items.map(chat => <button className={thread?.id === chat.id && view === "chat" ? "recent active" : "recent"} title={chat.title}
          key={chat.id} onClick={() => void openThread(chat.id)}><MessageCircle size={16} /><span>{chat.title}</span></button>) :
          <p className="recent-empty">Your chats will appear here.</p>}
        {conversations.next && <button className="text-button" onClick={async () => {
          try {
            const data = await request<Page<Conversation>>(`conversations?cursor=${encodeURIComponent(conversations.next || "")}`, workspaceId);
            setConversations({ items: [...conversations.items, ...data.items], next: data.next });
          } catch (cause) { notify(errorText(cause)); }
        }}>Load more</button>}
      </div>
      <div className="sidebar-footer">
        {workspaceMenu && <div className="popover workspace-menu">{session.workspaces?.map(item =>
          <button key={item.id} onClick={() => switchWorkspace(item.id)}>{item.name}{item.id === workspaceId && <span>✓</span>}</button>)}
          <button onClick={() => { setWorkspaceMenu(false); setModal("settings"); }}><Plus size={15} /> Create workspace</button></div>}
        <button className="workspace-picker" aria-expanded={workspaceMenu} onClick={() => setWorkspaceMenu(!workspaceMenu)}>
          <span className="workspace-avatar">{workspace.name.charAt(0).toUpperCase()}</span>
          <span className="workspace-copy"><strong>{workspace.name}</strong><small>{session.user?.name || "Workspace"}</small></span>
          <ChevronDown size={16} /></button>
        <button className="icon-button settings-button" aria-label="Settings" title="Settings" onClick={() => { setModal("settings"); setMobileNav(false); }}><Settings2 size={18} /></button>
      </div>
    </aside>

    <div className="main-shell">
      <header className="topbar">
        <div className="breadcrumbs">
          <button className="icon-button mobile-menu" aria-label="Open navigation" onClick={() => setMobileNav(true)}><Menu size={22} /></button>
          <span>Workspace</span><ChevronRight size={14} /><strong>{view === "library" ? "Knowledge library" : thread?.title ?? "Chat"}</strong>
        </div>
        <div className="header-actions">
          <span className={`provider ${session.mode}`} title={session.mode === "demo" ? "Demo replies use a mock provider" : session.model}>
            <span />{session.mode === "demo" ? "Demo mode" : session.model}
          </span>
          {view === "chat" && thread && <div className="thread-actions">
            <button className="icon-button" title="Conversation options" aria-label="Conversation options" aria-expanded={menu}
              disabled={busy} onClick={() => setMenu(!menu)}><MoreHorizontal size={21} /></button>
            {menu && <div className="popover thread-menu">
              <button onClick={() => { setRename(thread.title); setMenu(false); setModal("rename"); }}><Pencil size={15} /> Rename</button>
              <button onClick={() => void changeThread({ archived: !thread.archived })}><Archive size={15} /> {thread.archived ? "Restore" : "Archive"}</button>
              <button onClick={() => { setMenu(false); void saveDownload(`conversations/${thread.id}/export`, workspaceId, "atlas-conversation.json").catch(cause => notify(errorText(cause))); }}><ArrowDown size={15} /> Export chat</button>
              <button className="danger" onClick={() => { setMenu(false); setModal("delete"); }}><Trash2 size={15} /> Delete</button>
            </div>}
          </div>}
        </div>
      </header>

      {view === "library" ? <Library key={workspaceId} workspace={workspaceId} documents={documents.items} next={documents.next}
        loadMore={async () => {
          try {
            const data = await request<Page<Document>>(`documents?cursor=${encodeURIComponent(documents.next || "")}`, workspaceId);
            setDocuments({ items: [...documents.items, ...data.items], next: data.next });
          } catch (cause) { notify(errorText(cause)); }
        }}
        attach={file => { selectFile(file); setView("chat"); requestAnimationFrame(() => input.current?.focus()); }}
        selected={selected.map(file => file.id)} refresh={() => void loadDocuments().catch(cause => notify(errorText(cause)))}
        chooseUpload={version => chooseUpload(false, version)} notify={notify} ask={prompt => populate(prompt, true)} /> :
        <main className={`chat-view ${isHome ? "is-home" : "has-thread"}`}>
          <div className="chat-scroll" ref={scroll}>
            {isHome ? <section className="welcome">
              <div className="welcome-emblem"><Logo /><span className="orbit-ring" /></div>
              <h1>What’s on your mind?</h1>
              <p>Ask a question, build an idea, or find answers in your documents.</p>
              <div className="suggestions">{suggestions.map(({ icon: Icon, style, title, description, prompt, library: use }) =>
                <button className="suggestion" key={title} onClick={() => populate(prompt, use)}>
                  <span className={`suggestion-icon ${style}`}><Icon size={19} strokeWidth={1.9} /></span>
                  <strong>{title}</strong><span>{description}</span>
                </button>)}</div>
            </section> : <div className="message-list" aria-label="Conversation">
              {before && thread && <button className="quiet-button earlier" onClick={async () => {
                try {
                  const data = await request<ThreadData>(`conversations/${thread.id}?before=${encodeURIComponent(before)}`, workspaceId);
                  setMessages(old => [...data.messages, ...old]);
                  setBefore(data.before);
                } catch (cause) { notify(errorText(cause)); }
              }}>Load earlier messages</button>}
              {messages.map(message => <article className={`message ${message.role}`} key={message.id}>
                {message.role === "assistant" && <Logo small />}
                <div className="message-inner">
                  {message.role === "user" ? <div className="user-bubble">{message.content}</div> :
                    <><div className="message-author">Atlas</div>
                      {message.content ? <Markdown text={message.content} sources={message.sources} openSource={item => void showSource(item)} /> :
                        message.status === "streaming" ? <div className="typing" role="status" aria-label="Atlas is responding"><span /><span /><span /></div> : null}
                      {message.status === "stopped" && <small className="reply-status">Reply stopped</small>}
                      {message.status === "failed" && <small className="reply-status">Reply interrupted</small>}
                      {message.sources.length > 0 && <div className="source-list" aria-label="Retrieved sources">
                        {message.sources.map((item, index) => <button key={item.id} onClick={() => void showSource(item)} title={item.location || item.name}>
                          <FileText size={14} /><span>{index + 1}. {item.name}</span></button>)}</div>}
                    </>}
                  {message.status !== "streaming" && <div className="message-actions">
                    {message.content && <CopyButton value={message.content} label="Copy message" />}
                    {message.role === "user" ? <button className="icon-button" aria-label="Edit message" title="Edit message" disabled={busy || thread?.archived}
                      onClick={() => { setEditing(message); setDraft(message.content); input.current?.focus(); }}><Pencil size={15} /></button> :
                      <button className="icon-button" aria-label="Regenerate reply" title="Regenerate reply" disabled={busy || thread?.archived || selectedPending}
                        onClick={() => void send("regenerate", "", message.id)}><RotateCw size={15} /></button>}
                    <button className="icon-button" aria-label="View message versions" title="View message versions" disabled={busy}
                      onClick={() => void showVersions(message)}><ChevronDown size={16} /></button>
                  </div>}
                </div>
              </article>)}
            </div>}
          </div>

          <div className="composer-region">
            {error && <div className="banner" role="alert">{error}<button className="icon-button" aria-label="Dismiss error" onClick={() => setError("")}><X size={16} /></button></div>}
            {thread?.archived ? <div className="archived-note"><Archive size={17} /> This chat is archived.
              <button className="quiet-button" onClick={() => void changeThread({ archived: false })}>Restore chat</button></div> :
              <form className="composer" onSubmit={event => { event.preventDefault(); if (!selectedPending) submit(); }}>
                {editing && <div className="composer-label">Editing a message<button type="button" className="icon-button" aria-label="Cancel edit" onClick={() => { setEditing(null); setDraft(""); }}><X size={15} /></button></div>}
                {selected.length > 0 && <div className="attached-files">{selected.map(file => {
                  const record = documents.items.find(doc => doc.id === file.id);
                  return <span className="attachment" key={file.id}><FileText size={15} /><span>{file.name}{record && !record.indexed ? ` · ${record.status === "failed" ? "Failed" : "Indexing"}` : ""}</span>
                    <button className="icon-button" type="button" aria-label={`Remove ${file.name}`} onClick={() => setSelected(old => old.filter(item => item.id !== file.id))}><X size={14} /></button></span>;
                })}</div>}
                <textarea ref={input} rows={2} aria-label="Message Atlas" placeholder="Message Atlas…" value={draft} maxLength={16000}
                  onChange={event => setDraft(event.target.value)} onKeyDown={event => {
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      if (!busy && !selectedPending) submit();
                    }
                  }} />
                <div className="composer-actions">
                  <div className="composer-tools">
                    <button type="button" className="icon-button attach-button" title="Attach files" aria-label="Attach files" disabled={uploading}
                      onClick={() => chooseUpload(true)}><Paperclip size={20} /></button>
                    <button type="button" className={`library-toggle ${library || selected.length ? "enabled" : ""}`} disabled={selected.length > 0}
                      aria-pressed={library || selected.length > 0} onClick={() => setLibrary(!library)}><BookOpen size={16} /> Use library</button>
                    {uploading && <span className="upload-status" role="status">Uploading…</span>}
                  </div>
                  {busy ? <button type="button" className="send" title="Stop reply" aria-label="Stop reply" onClick={() => active.current?.abort()}><Square size={17} fill="currentColor" /></button> :
                    <button type="submit" className="send" aria-label={editing ? "Resend edited message" : "Send message"}
                      title={selectedPending ? "Wait for attachments to finish indexing" : "Send message"}
                      disabled={!draft.trim() || selectedPending || opening || uploading}><ArrowUp size={21} strokeWidth={2.4} /></button>}
                </div>
              </form>}
            <p className="composer-note">{session.mode === "demo" ? "Demo replies use a mock provider." : "Check important details and cited sources."}</p>
          </div>
        </main>}
    </div>

    <input type="file" ref={upload} hidden accept={accept} onChange={event => { void handleFiles(event.target.files); }} />
    {notice && <div className="toast" role="status">{notice}<button className="icon-button" aria-label="Dismiss notification" onClick={() => setNotice("")}><X size={16} /></button></div>}
    {modal === "search" && <Overlay title="Search chats" onClose={() => setModal(null)}>
      <ConversationSearch workspace={workspaceId} open={id => void openThread(id)} notify={notify} /></Overlay>}
    {modal === "settings" && <Overlay title="Settings" onClose={() => setModal(null)}>
      <Settings session={session} workspace={workspace} dark={dark} toggleTheme={() => {
        localStorage.setItem("atlas-theme", dark ? "light" : "dark"); setDark(!dark);
      }} onWorkspace={item => { setSession(old => old ? { ...old, workspaces: [...(old.workspaces || []), item] } : old); switchWorkspace(item.id); }}
      onSignOut={() => { setModal(null); reset(); setWorkspaceId(""); setSession({ ...session, signedIn: false }); }} />
    </Overlay>}
    {modal === "rename" && <Overlay title="Rename chat" onClose={() => setModal(null)}><form onSubmit={event => { event.preventDefault(); void changeThread({ title: rename }); }}>
      <input className="field" value={rename} onChange={event => setRename(event.target.value)} maxLength={120} aria-label="Chat title" autoFocus required />
      <div className="form-actions"><button className="primary" disabled={!rename.trim()}>Save title</button></div></form></Overlay>}
    {modal === "delete" && <Overlay title="Delete this chat?" subtitle="This removes the conversation and all of its message versions." onClose={() => setModal(null)}>
      <div className="form-actions"><button className="quiet-button" onClick={() => setModal(null)}>Cancel</button>
        <button className="danger-button" onClick={() => void changeThread(null)}>Delete chat</button></div></Overlay>}
    {modal === "versions" && <Overlay title="Message versions" onClose={() => setModal(null)}>
      {versions.length <= 1 ? <p className="muted">This message has one version.</p> : <div className="search-results">{versions.map(item =>
        <button key={item.id} onClick={async () => {
          if (!thread) return;
          try { await request(`conversations/${thread.id}/branches/${item.id}`, workspaceId, { method: "PUT" }); await openThread(thread.id); }
          catch (cause) { notify(errorText(cause)); }
        }}><MessageCircle size={16} /><span>{item.content || "Unfinished reply"}</span><ChevronRight size={15} /></button>)}</div>}
    </Overlay>}
    {source && <Overlay title={source.item.name} subtitle={source.item.location || "Source excerpt"} onClose={() => setSource(null)} wide>
      {source.error ? <p role="alert">{source.error}</p> : source.data ? <blockquote className="source-excerpt">{source.data.body}</blockquote> : <p role="status">Loading excerpt…</p>}
    </Overlay>}
  </div>;
}
