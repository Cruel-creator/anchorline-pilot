import { attachDatabasePool } from "@vercel/functions";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getDbEnv } from "@/lib/env";

// Runtime client: one lazily built pooled Pool (Neon pooled URL), max 5 connections.
// Never run migrations from build or request code.
let pool: Pool | undefined;

function getPool(): Pool {
  if (!pool) {
    const p = new Pool({ connectionString: getDbEnv().DATABASE_URL, max: 5 });
    attachDatabasePool(p);
    pool = p;
  }
  return pool;
}

export function getDb() {
  return drizzle(getPool());
}

/** Ends the shared runtime pool (tests). A later getDb() builds a fresh one. */
export async function closeDb(): Promise<void> {
  if (pool) {
    const p = pool;
    pool = undefined;
    await p.end();
  }
}

/** Client for scripts and integration tests: not attached to Vercel, optionally on the unpooled URL. */
export function createScriptDb(opts: { unpooled?: boolean } = {}) {
  const env = getDbEnv();
  const connectionString = opts.unpooled ? env.DATABASE_URL_UNPOOLED : env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("Missing environment variable: DATABASE_URL_UNPOOLED");
  }
  const scriptPool = new Pool({ connectionString, max: 2 });
  return {
    db: drizzle(scriptPool),
    pool: scriptPool,
    close: () => scriptPool.end(),
  };
}
