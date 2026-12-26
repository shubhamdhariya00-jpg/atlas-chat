"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { Orbit, X } from "lucide-react";

export async function request<T>(path: string, workspace?: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (workspace) headers.set("x-atlas-workspace", workspace);
  if (typeof init?.body === "string") headers.set("content-type", "application/json");
  const response = await fetch(`/api/${path}`, { ...init, headers, cache: "no-store" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || data.message || "The request could not be completed.");
  return data as T;
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : "The request could not be completed.";
}

export function Logo({ small = false }: { small?: boolean }) {
  return <span className={small ? "logo small" : "logo"} aria-hidden="true"><Orbit size={small ? 18 : 24} strokeWidth={1.9} /></span>;
}

export function Overlay({ title, subtitle, onClose, children, wide = false }: {
  title: string; subtitle?: string; onClose: () => void; children: ReactNode; wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} className={wide ? "overlay wide" : "overlay"} aria-label={title}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.currentTarget === event.target) onClose(); }}>
    <div className="dialog-inner">
      <div className="dialog-heading">
        <div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
        <button className="icon-button" type="button" title="Close" aria-label="Close" onClick={onClose}><X size={20} /></button>
      </div>
      {children}
    </div>
  </dialog>;
}

export async function saveDownload(path: string, workspace: string, name: string) {
  const response = await fetch(`/api/${path}`, { headers: { "x-atlas-workspace": workspace } });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.error || "The download could not be completed.");
  }
  if (path.endsWith("/download") && response.headers.get("content-type")?.includes("application/json")) {
    const { signedUrl } = await response.json();
    const link = document.createElement("a");
    link.href = signedUrl;
    link.referrerPolicy = "no-referrer";
    link.click();
    return;
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
