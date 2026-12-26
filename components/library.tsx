"use client";

import { useEffect, useState } from "react";
import { BookOpen, FileText, RotateCw, Search, Trash2, Upload } from "lucide-react";
import type { Citation, Document } from "../lib/types";
import { errorText, request, saveDownload } from "./ui";

export function Library({ workspace, documents, next, loadMore, attach, selected, refresh, chooseUpload, notify, ask }: {
  workspace: string; documents: Document[]; next: string | null; loadMore: () => void;
  attach: (file: Document) => void; selected: string[]; refresh: () => void;
  chooseUpload: (version?: string) => void; notify: (message: string) => void;
  ask: (prompt: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Citation[]>([]);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Document | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (query.trim()) {
      timer = setTimeout(() => {
        setLoading(true);
        request<Citation[]>(`documents/search?q=${encodeURIComponent(query)}`, workspace, { signal: controller.signal })
          .then(setResults).catch(error => { if (!controller.signal.aborted) notify(errorText(error)); })
          .finally(() => { if (!controller.signal.aborted) setLoading(false); });
      }, 350);
    }
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, workspace, notify]);

  async function update(path: string, method: string) {
    try {
      await request(path, workspace, { method });
      refresh();
      setMenu(null);
      setConfirm(null);
    } catch (error) { notify(errorText(error)); }
  }

  return <main className="library-view">
    <div className="library-heading"><div><div className="section-symbol"><BookOpen size={23} /></div>
      <h1>Knowledge library</h1><p>Upload documents, search across their contents, and use them in chat.</p></div>
      <button className="primary" type="button" onClick={() => chooseUpload()}><Upload size={17} /> Upload files</button>
    </div>
    <label className="search-field"><Search size={18} /><input value={query}
      onChange={event => { setQuery(event.target.value); setResults([]); setLoading(Boolean(event.target.value.trim())); }}
      placeholder="Search document contents" aria-label="Search document contents" /></label>
    {query.trim() ? <section className="library-section" aria-label="Search results">
      <h2>Matching passages</h2>
      {loading ? <p role="status">Searching…</p> : !results.length ? <p>No matching passages. Try a project name or a specific phrase.</p> :
        <div className="result-list">{results.map(result => <article key={result.id} className="result">
          <div className="result-heading"><FileText size={17} /><strong>{result.name}</strong>{result.location && <span>{result.location}</span>}</div>
          <p>{expanded.has(result.id) ? result.body : result.body.slice(0, 290) + (result.body.length > 290 ? "…" : "")}</p>
          {result.body.length > 290 && <button className="text-button" onClick={() => setExpanded(old => {
            const nextSet = new Set(old);
            if (nextSet.has(result.id)) nextSet.delete(result.id); else nextSet.add(result.id);
            return nextSet;
          })}>{expanded.has(result.id) ? "Show less" : "Read passage"}</button>}
          <button className="text-button" onClick={() => ask(`What does ${result.name} say about ${query.trim()}?`)}>Ask in chat</button>
        </article>)}</div>}
    </section> : <section className="library-section" aria-label="Documents">
      <h2>Documents</h2>
      {!documents.length && <div className="empty-library"><FileText size={25} /><p>Upload your first file to start searching.</p></div>}
      <div className="document-list">{documents.map(file => <article className="document-row" key={file.id}>
        <span className="file-icon"><FileText size={19} /></span>
        <div className="document-name"><strong>{file.name}</strong>
          <small title={file.error || undefined}>{file.status === "ready" ? `${file.chunks} searchable ${file.chunks === 1 ? "passage" : "passages"}` :
            file.status === "failed" ? file.error || "Processing failed" : file.indexed ? "Indexing update · previous version available" : "Waiting for indexing"}</small>
        </div>
        <span className={`status ${file.status}`}>{file.status === "working" ? "Indexing" : file.status === "queued" ? "Queued" : file.status === "failed" ? "Failed" : "Ready"}</span>
        {file.indexed && <button className="quiet-button" onClick={() => attach(file)}>{selected.includes(file.id) ? "Selected" : "Use in chat"}</button>}
        {file.canManage && <button className="icon-button dots" aria-label={`Options for ${file.name}`} aria-expanded={menu === file.id}
          onClick={() => setMenu(menu === file.id ? null : file.id)}>···</button>}
        {menu === file.id && <div className="popover document-menu">
          {file.status === "failed" && <button onClick={() => update(`documents/${file.id}/retry`, "POST")}><RotateCw size={15} /> Retry indexing</button>}
          <button onClick={() => { setMenu(null); chooseUpload(file.id); }}><Upload size={15} /> Upload version</button>
          {file.indexed && <button onClick={() => { setMenu(null); void saveDownload(`documents/${file.id}/download`, workspace, file.name).catch(error => notify(errorText(error))); }}><FileText size={15} /> Download original</button>}
          <button className="danger" onClick={() => { setMenu(null); setConfirm(file); }}><Trash2 size={15} /> Delete document</button>
        </div>}
        {confirm?.id === file.id && <div className="inline-confirm"><span>Delete this document and its indexed passages?</span>
          <button className="quiet-button" onClick={() => setConfirm(null)}>Cancel</button>
          <button className="danger-button" onClick={() => update(`documents/${file.id}`, "DELETE")}>Delete</button></div>}
      </article>)}</div>
      {next && <button className="quiet-button more-button" onClick={loadMore}>Load more documents</button>}
    </section>}
  </main>;
}
