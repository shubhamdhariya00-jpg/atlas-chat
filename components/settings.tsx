"use client";

import { useEffect, useState, type FormEvent } from "react";
import { LogOut, Moon, Sun } from "lucide-react";
import type { Session, Workspace } from "../lib/types";
import { errorText, request } from "./ui";

type Preference = { enabled: boolean; instructions: string };
type Usage = { requests: number; input: number; output: number; estimatedUsd: number | null };
type Member = { email: string; name: string; role: string };

export function Settings({ session, workspace, dark, toggleTheme, onWorkspace, onSignOut }: {
  session: Session; workspace: Workspace; dark: boolean; toggleTheme: () => void;
  onWorkspace: (workspace: Workspace) => void; onSignOut: () => void;
}) {
  const [pref, setPref] = useState<Preference>({ enabled: false, instructions: "" });
  const [usage, setUsage] = useState<Usage>();
  const [members, setMembers] = useState<Member[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const showMembers = session.mode === "production" && workspace.role !== "member";

  useEffect(() => {
    request<Preference>("preferences", workspace.id).then(data => { setPref(data); setLoaded(true); }).catch(error => setNotice(errorText(error)));
    request<Usage>("usage", workspace.id).then(setUsage).catch(error => setNotice(errorText(error)));
    if (showMembers) request<Member[]>("members", workspace.id).then(setMembers).catch(error => setNotice(errorText(error)));
  }, [workspace.id, showMembers]);

  async function submit(event: FormEvent, action: () => Promise<void>) {
    event.preventDefault();
    setNotice("");
    try { await action(); } catch (error) { setNotice(errorText(error)); }
  }

  return <div className="settings">
    <section><div className="setting-inline"><div><h3>Appearance</h3><p>Choose your color theme.</p></div>
      <button className="quiet-button" onClick={toggleTheme}>{dark ? <Sun size={16} /> : <Moon size={16} />}{dark ? "Light mode" : "Dark mode"}</button></div></section>
    <section><form onSubmit={event => void submit(event, async () => {
      await request("preferences", workspace.id, { method: "PUT", body: JSON.stringify(pref) });
      setNotice("Preferences saved.");
    })}>
      <div className="setting-inline"><div><h3>Saved preferences</h3><p>Tell Atlas how to tailor its replies.</p></div>
        <label className="check-toggle"><input type="checkbox" checked={pref.enabled} disabled={!loaded}
          onChange={event => setPref({ ...pref, enabled: event.target.checked })} /> Use preferences</label></div>
      <textarea className="field" aria-label="Reply preferences" placeholder="Example: Use short examples and explain unfamiliar terms." maxLength={1600}
        value={pref.instructions} disabled={!loaded} onChange={event => setPref({ ...pref, instructions: event.target.value })} />
      <div className="form-actions"><button className="primary" disabled={!loaded}>Save preferences</button>
        <button className="quiet-button" type="button" disabled={!loaded} onClick={() => {
          request("preferences", workspace.id, { method: "DELETE" }).then(() => {
            setPref({ enabled: false, instructions: "" }); setNotice("Preferences cleared.");
          }).catch(error => setNotice(errorText(error)));
        }}>Clear</button></div>
    </form></section>
    <section><h3>Workspace usage</h3>
      <p>Last 24 hours{usage ? ` · ${usage.requests.toLocaleString()} requests · ${(usage.input + usage.output).toLocaleString()} recorded chat tokens` : ""}</p>
      {usage?.estimatedUsd != null && <p>Estimated model cost {new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 }).format(usage.estimatedUsd)}</p>}
      <form className="inline-form" onSubmit={event => void submit(event, async () => {
        const created = await request<Workspace>("workspaces", undefined, { method: "POST", body: JSON.stringify({ name }) });
        onWorkspace(created);
      })}><input className="field" aria-label="New workspace name" placeholder="New workspace name" value={name} maxLength={70} required
        onChange={event => setName(event.target.value)} /><button className="quiet-button">Create workspace</button></form>
    </section>
    {showMembers && <section><h3>Members</h3><p>Add people who already have an Atlas account.</p>
      <form className="inline-form" onSubmit={event => void submit(event, async () => {
        await request("members", workspace.id, { method: "PUT", body: JSON.stringify({ email, role }) });
        setMembers(await request<Member[]>("members", workspace.id));
        setEmail("");
        setNotice("Membership updated.");
      })}><input className="field" type="email" aria-label="Member email" placeholder="Email address" value={email} required onChange={event => setEmail(event.target.value)} />
        {workspace.role === "owner" && <select className="field" aria-label="Workspace role" value={role} onChange={event => setRole(event.target.value)}><option value="member">Member</option><option value="admin">Admin</option></select>}
        <button className="quiet-button">Add</button></form>
      <ul className="member-list">{members.map(member => <li key={member.email}><span>{member.email} · {member.role}</span>
        {member.role !== "owner" && (workspace.role === "owner" || member.role === "member") && <button className="text-button danger" onClick={() => {
          request("members", workspace.id, { method: "DELETE", body: JSON.stringify({ email: member.email }) })
            .then(() => setMembers(old => old.filter(item => item.email !== member.email))).catch(error => setNotice(errorText(error)));
        }}>Remove</button>}</li>)}</ul>
    </section>}
    {session.mode === "production" && <section><button className="quiet-button" onClick={() => {
      request("auth/sign-out", undefined, { method: "POST", body: "{}" }).then(onSignOut).catch(error => setNotice(errorText(error)));
    }}><LogOut size={15} /> Sign out</button></section>}
    {notice && <p role="status" className="form-notice">{notice}</p>}
  </div>;
}
