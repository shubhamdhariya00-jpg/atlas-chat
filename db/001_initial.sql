CREATE EXTENSION IF NOT EXISTS vector;

-- Better Auth tables. Account passwords are hashed by Better Auth.
CREATE TABLE "user" (
  id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE, "emailVerified" boolean NOT NULL,
  image text, "createdAt" timestamptz NOT NULL, "updatedAt" timestamptz NOT NULL
);
CREATE TABLE session (
  id text PRIMARY KEY, token text NOT NULL UNIQUE, "expiresAt" timestamptz NOT NULL,
  "createdAt" timestamptz NOT NULL, "updatedAt" timestamptz NOT NULL, "ipAddress" text, "userAgent" text,
  "userId" text NOT NULL REFERENCES "user" ON DELETE CASCADE
);
CREATE INDEX ON session ("userId");
CREATE TABLE account (
  id text PRIMARY KEY, "accountId" text NOT NULL, "providerId" text NOT NULL,
  "userId" text NOT NULL REFERENCES "user" ON DELETE CASCADE, "accessToken" text, "refreshToken" text,
  "idToken" text, "accessTokenExpiresAt" timestamptz, "refreshTokenExpiresAt" timestamptz, scope text,
  password text, "createdAt" timestamptz NOT NULL, "updatedAt" timestamptz NOT NULL
);
CREATE INDEX ON account ("userId");
CREATE TABLE verification (
  id text PRIMARY KEY, identifier text NOT NULL, value text NOT NULL, "expiresAt" timestamptz NOT NULL,
  "createdAt" timestamptz NOT NULL, "updatedAt" timestamptz NOT NULL
);
CREATE INDEX ON verification (identifier);

CREATE TABLE workspaces (
  id text PRIMARY KEY, name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE memberships (
  workspace_id text REFERENCES workspaces ON DELETE CASCADE,
  user_id text REFERENCES "user" ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','admin','member')),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX ON memberships (user_id, workspace_id);
CREATE TABLE preferences (
  user_id text PRIMARY KEY REFERENCES "user" ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false, instructions text NOT NULL DEFAULT ''
);
CREATE TABLE conversations (
  id uuid PRIMARY KEY, workspace_id text NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES "user" ON DELETE CASCADE,
  title text NOT NULL, archived boolean NOT NULL DEFAULT false, head_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON conversations (workspace_id, user_id, archived, updated_at DESC, id DESC);
CREATE INDEX conversations_search ON conversations USING gin (to_tsvector('simple', title));
CREATE TABLE messages (
  id uuid PRIMARY KEY, conversation_id uuid NOT NULL REFERENCES conversations ON DELETE CASCADE,
  parent_id uuid REFERENCES messages ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user','assistant')),
  content text NOT NULL, status text NOT NULL DEFAULT 'complete',
  sources jsonb NOT NULL DEFAULT '[]', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON messages (conversation_id, created_at);
CREATE INDEX ON messages (parent_id);
CREATE INDEX messages_search ON messages USING gin (to_tsvector('simple', content));

CREATE TABLE documents (
  id uuid PRIMARY KEY, workspace_id text NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  owner_id text NOT NULL REFERENCES "user" ON DELETE CASCADE,
  name text NOT NULL, current_version_id uuid, archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON documents (workspace_id, archived, updated_at DESC, id DESC);
CREATE TABLE document_versions (
  id uuid PRIMARY KEY, document_id uuid NOT NULL REFERENCES documents ON DELETE CASCADE,
  checksum text NOT NULL, storage_key text, embedding_model text,
  status text NOT NULL DEFAULT 'queued', error text, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, checksum), UNIQUE (storage_key)
);
CREATE TABLE document_chunks (
  id uuid PRIMARY KEY, workspace_id text NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES document_versions ON DELETE CASCADE,
  ordinal integer NOT NULL, location text, body text NOT NULL, embedding vector(768),
  search tsvector GENERATED ALWAYS AS (to_tsvector('simple', body)) STORED,
  UNIQUE (version_id, ordinal)
);
CREATE INDEX ON document_chunks (workspace_id, document_id);
CREATE INDEX ON document_chunks USING gin (search);
CREATE INDEX ON document_chunks USING hnsw (embedding vector_cosine_ops);
CREATE TABLE ingestion_jobs (
  id uuid PRIMARY KEY, version_id uuid NOT NULL UNIQUE REFERENCES document_versions ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued', attempts integer NOT NULL DEFAULT 0, lease_id uuid,
  available_at timestamptz NOT NULL DEFAULT now(), lease_until timestamptz
);
CREATE INDEX ON ingestion_jobs (available_at) WHERE status IN ('queued','working');
CREATE TABLE storage_cleanup (
  storage_key text PRIMARY KEY, available_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE usage_records (
  id uuid PRIMARY KEY, workspace_id text NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES "user" ON DELETE CASCADE,
  model text NOT NULL, input_tokens integer, output_tokens integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON usage_records (workspace_id, created_at DESC);
CREATE TABLE "rateLimit" (
  id text PRIMARY KEY, key text NOT NULL UNIQUE, count integer NOT NULL, "lastRequest" bigint NOT NULL
);
CREATE INDEX documents_name_search ON documents USING gin (to_tsvector('simple', name));
ALTER TABLE document_versions ADD COLUMN chunk_count integer NOT NULL DEFAULT 0;
CREATE INDEX ON document_versions (document_id,created_at DESC,id DESC);
CREATE INDEX ON document_versions (created_at DESC);
