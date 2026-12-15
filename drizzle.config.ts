import { defineConfig } from "drizzle-kit";

// drizzle-kit does not load .env.local by itself.
try {
  process.loadEnvFile(".env.local");
} catch {
  // No .env.local (for example CI).
}

// DRIZZLE_MIGRATE_URL is set only by `db:verify --fresh` inside a child process
// environment (never in .env.local or Vercel). Otherwise migrations use the
// unpooled Neon URL.
const url = process.env.DRIZZLE_MIGRATE_URL || process.env.DATABASE_URL_UNPOOLED;
if (!url) {
  throw new Error("Missing environment variable: DATABASE_URL_UNPOOLED (or DRIZZLE_MIGRATE_URL for db:verify --fresh)");
}

export default defineConfig({
  dialect: "postgresql",
  // The barrel, not the directory: drizzle-kit would otherwise import schema.test.ts (vitest) as schema.
  schema: "./src/db/tables.ts",
  out: "./drizzle",
  dbCredentials: { url },
});
