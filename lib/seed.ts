import { randomUUID } from "node:crypto";
import type { Sql } from "./db";

const samples = [
  ["Workspace handbook.md", "Getting started", "Atlas Library accepts PDF, DOCX, TXT, and Markdown files. The ingestion worker extracts the text and splits it into smaller, searchable passages. When a file is ready, ask a question in chat with Use library enabled. Open a numbered citation to read the excerpt behind the answer."],
  ["Project Aurora brief.txt", "Section 1", "Project Aurora is a redesign of the customer onboarding experience. The pilot begins on May 18 with 25 participants. Its goals are to reduce time to first value from seven days to three and increase onboarding completion to 80 percent. The design team owns the prototype, and the research team schedules participant interviews."],
  ["Research playbook.md", "Interview checklist", "Before a customer interview, confirm the participant’s consent, prepare five open-ended questions, and schedule 30 minutes. Ask about recent behavior and specific examples. After the interview, separate direct observations from interpretations, and record follow-up questions in the research notes."],
];

export async function seedDemo(sql: Sql, workspaceId: string, userId: string) {
  for (const [name, location, body] of samples) {
    const documentId = randomUUID();
    const versionId = randomUUID();
    await sql.query("INSERT INTO documents (id,workspace_id,owner_id,name,current_version_id) VALUES ($1,$2,$3,$4,$5)",
      [documentId, workspaceId, userId, name, versionId]);
    await sql.query("INSERT INTO document_versions (id,document_id,checksum,status,chunk_count) VALUES ($1,$2,'sample','ready',1)",
      [versionId, documentId]);
    await sql.query("INSERT INTO document_chunks (id,workspace_id,document_id,version_id,ordinal,location,body) VALUES ($1,$2,$3,$4,0,$5,$6)",
      [randomUUID(), workspaceId, documentId, versionId, location, body]);
  }
}
