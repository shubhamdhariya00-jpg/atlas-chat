# Atlas Chat

Atlas is a self-hostable AI chat workspace with streaming replies, conversation branches, and a searchable document library. The default demo works without credentials. Production mode uses an OpenAI model, PostgreSQL with pgvector, and a private S3-compatible bucket.

## Run the demo

Use Node.js 22 and npm.

```bash
npm ci
npm run dev
```

Open [Atlas Chat](http://127.0.0.1:3000). Enable **Use library** and ask “What are the goals of Project Aurora?” Open a numbered citation to see the passage. Upload your own PDF, DOCX, TXT, or Markdown file from **Knowledge library**.

The demo starts with three sample files and creates a local workspace for your browser. It persists files and history under `.atlas/`, uses embedded PostgreSQL for keyword search, and generates labeled mock replies. Run just one demo web process per data directory. Keep the demo bound to loopback.

## Enable live model replies

1. Copy `.env.example` to `.env.local`. Set `ATLAS_MODE=production` and `APP_URL` to the origin you'll actually use.
2. Set a randomly generated `BETTER_AUTH_SECRET` of at least 32 characters and your project’s `OPENAI_API_KEY`. Keep both in the server environment. The default chat model is `gpt-5.4`; change `OPENAI_MODEL` to a Responses API model your project can access. The default embedding model is `text-embedding-3-small` with 768 dimensions.
3. Set `DATABASE_URL` for PostgreSQL with pgvector and configure a private S3-compatible bucket. For a local stack, run `docker compose up -d` and use the development endpoint and credentials below.
4. Run `npm run migrate`. Start `npm run worker` in a separate process, then run `npm run dev`.
5. Create an account in Atlas, upload a file, and confirm a cited answer works before importing the full collection.

Local Docker values for steps 1–3

```dotenv
DATABASE_URL=postgresql://atlas:atlas-local-development@127.0.0.1:5432/atlas
S3_ENDPOINT=http://127.0.0.1:9000
S3_REGION=us-east-1
S3_BUCKET=atlas
S3_ACCESS_KEY_ID=atlas-local
S3_SECRET_ACCESS_KEY=atlas-local-development
```

For deployment, build with `npm run build`, run `npm run migrate`, and run the web service with `npm start` and the worker with `npm run worker`. Use `-- --hostname 0.0.0.0` on the web command if your container or platform requires it. Use the same server environment for the web service and worker. Serve through HTTPS and configure the proxy to stream responses without buffering. Run the worker in a separate process or container with its own CPU and memory limits. Restrict access to trusted users at the hosting layer before sharing real data. Atlas includes email/password accounts and workspace roles. For a public rollout, add email verification, password recovery, and deployment-specific abuse controls.

OpenAI setup and API details are in the [developer quickstart](https://developers.openai.com/api/docs/quickstart) and [streaming guide](https://developers.openai.com/api/docs/guides/streaming-responses).

## Import a large collection

For a few files, use **Upload files**. For large batches, use the import command with database and bucket access on a trusted server. It scans a directory recursively, skips symlinks and unsupported file types, and enqueues each file. Find your workspace ID in the signed-in response to `/api/session`. Use the existing workspace owner's email.

```bash
npm run import-library -- "<workspace-id>" "owner@example.com" "/path/to/documents"
```

The importer can be rerun. An identical filename and file checksum in a workspace reuses the existing document. A changed file can be uploaded as a new version from the document’s menu. A ready version stays searchable until a newer version finishes indexing. Workers use PostgreSQL leases and `SKIP LOCKED` to claim durable jobs; start additional workers as needed for production throughput and OpenAI ingestion limits. The per-file limit is 15 MB. Text extraction supports searchable PDFs and textual DOCX files. Run OCR first for image-only PDFs.

PostgreSQL full-text GIN indexes serve keyword queries. pgvector HNSW serves semantic candidates, and the application combines the two result lists. Workspace and current-version checks apply to candidate retrieval. The model receives a small set of passages and a bounded conversation context. Hybrid retrieval depends on embedding API availability; keyword retrieval can continue during embedding errors. Reindex the collection before switching to a different embedding model so stored vectors and query vectors use the same model.

### Measured retrieval performance

Synthetic benchmark on one local Node.js 22 process using embedded PostgreSQL. Each row describes 50 timed queries after five warmups. Latency covers database retrieval and ranking. Live embedding latency, network latency, PDF extraction, and model generation are outside the measured interval.

| Search workload | Indexed chunks | Median | p95 | Labeled queries with an expected hit |
|---|---:|---:|---:|---:|
| Keyword | 50,000 | 5.53 ms | 6.64 ms | 50/50 |
| Keyword | 250,000 | 5.61 ms | 7.72 ms | 50/50 |
| Keyword | 1,000,000 | 8.04 ms | 18.42 ms | 50/50 |
| Hybrid, synthetic vectors | 5,000 | 8.06 ms | 15.23 ms | 50/50 |

Run the benchmark in an isolated database directory:

```bash
npm run benchmark -- 250000,1000000
npm run benchmark -- 1000,5000 --vectors
```

The benchmark can generate up to two million synthetic chunks. The measured results above establish the tested sizes. Benchmark your document mix, concurrent load, workspace distribution, and embedding quality on the target infrastructure before setting a production capacity or latency target. Use `--external` only against a dedicated benchmark PostgreSQL database after migrating it.

## Data and access

- Each account has a personal workspace. Workspace owners can add existing accounts as members or admins. Workspace members can search shared workspace documents. Conversations and reply preferences belong to the individual user.
- Original files are private. The server gates signed downloads, citation lookups, search, and conversation exports. Signed download URLs expire after 45 seconds.
- Document deletion removes all of its chunks, versions, and jobs from retrieval. Object deletion is retried by the worker. Replies already saved in a conversation can contain quotations; delete the conversation to remove its saved messages and branches. Published backups and object-store versioning need their own retention policy.
- The app stores conversations, preferences, documents, and usage until removed. Chat requests send relevant context to OpenAI. Indexing sends extracted passages for embedding. Model calls set `store: false`. Follow your API project's data policy for service-side retention.
- Usage controls cap requests per minute and per rolling 24 hours. Optional cost estimates use recorded chat tokens and configured per-million-token rates. Provider billing includes additional items such as embeddings and retries.

## Checks

```bash
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run smoke
```

Set `CHROMIUM_PATH` to use a compatible local Chromium binary. Smoke tests use an isolated demo database and exercise desktop and mobile widths. A successful demo check verifies application behavior with the mock provider. Verify live answer quality, production account configuration, and external storage with your own credentials and infrastructure.
