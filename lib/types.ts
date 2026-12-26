export type Source = { id: string; name: string; location: string | null };
export type Citation = Source & { body: string };
export type Message = {
  id: string; parent_id: string | null; role: "user" | "assistant"; content: string;
  status: "complete" | "streaming" | "stopped" | "failed"; sources: Source[];
};
export type Conversation = { id: string; title: string; archived: boolean; updated_at: string };
export type Document = {
  id: string; name: string; status: string; error: string | null; indexed: boolean;
  chunks: number; updated_at: string; canManage: boolean;
};
export type Workspace = { id: string; name: string; role: "owner" | "admin" | "member" };
export type Session = {
  mode: "demo" | "production"; signedIn: boolean; model: string;
  user?: { name: string; email: string }; workspaces?: Workspace[];
};
export type Page<T> = { items: T[]; next: string | null };
export type ChatEvent =
  | { type: "start"; messages: Message[]; conversation: Conversation }
  | { type: "sources"; sources: Source[] }
  | { type: "delta"; text: string }
  | { type: "done"; status: Message["status"] }
  | { type: "error"; message: string };
