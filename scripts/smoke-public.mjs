// Logged-out HTTP smoke checks (no dependencies).
//
// Usage:
//   node scripts/smoke-public.mjs --local [--port 3100]
//   node scripts/smoke-public.mjs [--url <base>] [--wait-sha] [--heartbeat]
//     --url        base URL (default: PUBLIC_BASE_URL from .env.local)
//     --wait-sha   poll / every 15 s (up to 480 s) until data-build-sha equals HEAD
//     --heartbeat  GET /api/jobs/heartbeat with the CRON_SECRET bearer, expect 200 + status ok
//
// Built around a registry of named checks so later plans add modes and checks
// without restructuring. A check receives the response snapshot
// { status, location, body } and returns null on pass or a short detail string
// on failure. Output never includes the response body.

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

/** @typedef {{ status: number, location: string | null, body: string }} Snapshot */
/** @type {Array<{ name: string, run: (snap: Snapshot) => string | null }>} */
const CHECKS = [];

/** @param {string} name @param {(snap: Snapshot) => string | null} run */
function register(name, run) {
  CHECKS.push({ name, run });
}

register("status-200", (snap) =>
  snap.status === 200 ? null : `expected 200, got ${snap.status}`,
);

register("no-redirect", (snap) =>
  snap.location === null ? null : "response carries a location header",
);

register("app-marker", (snap) =>
  snap.body.includes('data-app="anchorline-status"')
    ? null
    : "status-page marker not found",
);

register("trading-banner", (snap) =>
  snap.body.includes("Trading: not yet enabled")
    ? null
    : "trading banner text not found",
);

register("no-email-leak", (snap) =>
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/.test(
    snap.body,
  )
    ? "an email-address pattern appears in the page"
    : null,
);

/** @param {string[]} argv @param {string} flag */
function argValue(argv, flag) {
  const i = argv.indexOf(flag);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {string} url @returns {Promise<Snapshot | null>} */
async function fetchSnapshot(url) {
  try {
    const res = await fetch(url, { redirect: "manual" });
    const body = await res.text();
    return { status: res.status, location: res.headers.get("location"), body };
  } catch {
    return null;
  }
}

/** @param {import("node:child_process").ChildProcess} child */
function stopChild(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
    });
  } else {
    child.kill("SIGTERM");
  }
}

/** @param {number} port @returns {Promise<boolean>} */
async function runLocal(port) {
  if (!existsSync(".next/BUILD_ID")) {
    console.log("FAIL build-present .next/BUILD_ID missing (run npm run build)");
    return false;
  }

  const child = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "-p", String(port)],
    { stdio: "ignore", shell: false },
  );

  let ok = true;
  try {
    const url = `http://127.0.0.1:${port}/`;
    /** @type {Snapshot | null} */
    let snap = null;
    for (let i = 0; i < 60 && snap === null; i += 1) {
      snap = await fetchSnapshot(url);
      if (snap === null) await sleep(1000);
    }
    if (snap === null) {
      console.log("FAIL server-up no response within 60s");
      return false;
    }
    for (const check of CHECKS) {
      const detail = check.run(snap);
      if (detail === null) {
        console.log(`PASS ${check.name}`);
      } else {
        console.log(`FAIL ${check.name} ${detail}`);
        ok = false;
      }
    }
  } finally {
    stopChild(child);
  }
  return ok;
}

/** @param {string} base @param {boolean} waitSha @returns {Promise<boolean>} */
async function runRemote(base, waitSha) {
  const root = `${base.replace(/\/+$/, "")}/`;
  let ok = true;
  /** @type {Snapshot | null} */
  let snap = null;
  if (waitSha) {
    const head = spawnSync("git", ["rev-parse", "--short=7", "HEAD"], {
      encoding: "utf8",
    }).stdout.trim();
    const deadline = Date.now() + 480_000;
    let live = false;
    while (Date.now() < deadline) {
      snap = await fetchSnapshot(root);
      const m = snap && /data-build-sha="([^"]*)"/.exec(snap.body);
      if (m && m[1] === head) {
        live = true;
        break;
      }
      await sleep(15_000);
    }
    if (!live) {
      console.log(`FAIL build-sha-live HEAD ${head} not served within 480s`);
      return false;
    }
    console.log("PASS build-sha-live");
  } else {
    snap = await fetchSnapshot(root);
  }
  if (snap === null) {
    console.log("FAIL page-reachable no response");
    return false;
  }
  for (const check of CHECKS) {
    const detail = check.run(snap);
    if (detail === null) {
      console.log(`PASS ${check.name}`);
    } else {
      console.log(`FAIL ${check.name} ${detail}`);
      ok = false;
    }
  }
  return ok;
}

/** @param {string} base @returns {Promise<boolean>} */
async function runHeartbeat(base) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.log("FAIL heartbeat-200 CRON_SECRET is not set");
    return false;
  }
  try {
    const res = await fetch(`${base.replace(/\/+$/, "")}/api/jobs/heartbeat`, {
      headers: { authorization: `Bearer ${secret}` },
      redirect: "manual",
    });
    /** @type {{ status?: string } | null} */
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (res.status === 200 && body && body.status === "ok") {
      console.log("PASS heartbeat-200");
      return true;
    }
    console.log(
      `FAIL heartbeat-200 http ${res.status}, json status ${body && body.status ? body.status : "none"}`,
    );
  } catch {
    console.log("FAIL heartbeat-200 request failed");
  }
  return false;
}

function loadLocalEnv() {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    // No .env.local: values must come from the process environment.
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--local")) {
    const port = Number(argValue(argv, "--port") ?? "3100");
    const ok = await runLocal(port);
    process.exit(ok ? 0 : 1);
  }
  const waitSha = argv.includes("--wait-sha");
  const heartbeat = argv.includes("--heartbeat");
  if (argv.includes("--url") || waitSha || heartbeat) {
    loadLocalEnv();
    const base = argValue(argv, "--url") ?? process.env.PUBLIC_BASE_URL;
    if (!base) {
      console.log("FAIL base-url no --url and PUBLIC_BASE_URL is not set");
      process.exit(1);
    }
    let ok = await runRemote(base, waitSha);
    if (heartbeat) ok = (await runHeartbeat(base)) && ok;
    process.exit(ok ? 0 : 1);
  }
  console.log(
    "usage: node scripts/smoke-public.mjs --local [--port 3100] | [--url <base>] [--wait-sha] [--heartbeat]",
  );
  process.exit(1);
}

main();
