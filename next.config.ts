import type { NextConfig } from "next";

const config: NextConfig = {
  serverExternalPackages: [
    "@electric-sql/pglite", "@electric-sql/pglite-pgvector", "pg", "pdfjs-dist", "mammoth", "@aws-sdk/client-s3",
  ],
  poweredByHeader: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
};
export default config;
