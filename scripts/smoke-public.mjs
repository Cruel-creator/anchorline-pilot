// Logged-out HTTP smoke checks (no dependencies).
//
// Usage:
//   node scripts/smoke-public.mjs --local [--port 3100] [--heartbeat] [--routes] [--access]
//   node scripts/smoke-public.mjs [--url <base>] [--wait-sha] [--heartbeat] [--routes] [--access]
//     --url        base URL (default: PUBLIC_BASE_URL from .env.local)
//     --wait-sha   poll / every 15 s (up to 480 s) until data-build-sha equals HEAD
//     --heartbeat  GET /api/jobs/heartbeat with the CRON_SECRET bearer, expect 200 + status ok,
//                  then GET / and expect the heartbeat row (ok, finished within 10 minutes)
//     --routes     every schedule path in vercel.json answers 401 with no bearer and a wrong bearer
//     --run-all    GET every unique schedule path with the bearer and no ce-id; expect HTTP 200 with status ok
//                  or skipped_closed (outside market hours trade-tick reports skipped_closed)
//     --safety     (after --heartbeat) the Account safety panel shows margin multiplier 1 and shorting disabled
//     --access     the Access checks panel lists all five kinds and the schedules verdict is go or partial
//     --local      build a local `next start` first (needs `npm run build`); --heartbeat and --routes
//                  then run against that local server (needs DATABASE_URL and CRON_SECRET in .env.local)
//
// Built around a registry of named checks so later plans add modes and checks
// without restructuring. A check receives the response snapshot
// { status, location, body } and returns null on pass or a short detail string
// on failure. Output never includes the response body.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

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

// Deployment Protection would answer a logged-out visitor with a redirect or a 401/403 login page.
register("no-login-redirect", (snap) => {
  if (snap.status >= 300 && snap.status < 400) return `redirect status ${snap.status}`;
  if (snap.location !== null && /vercel\.com\/login/i.test(snap.location)) return "location points at a Vercel login";
  return null;
});

// Job execution ids start with "manual:" for manual runs; bearer tokens must never be echoed.
register("no-id-leak", (snap) =>
  snap.body.includes("manual:") || snap.body.includes("Bearer")
    ? "an execution id or bearer token marker appears in the page"
    : null,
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

/** @param {number} port @param {{ heartbeat: boolean, routes: boolean, access: boolean, safety?: boolean, runAll?: boolean }} extra @returns {Promise<boolean>} */
async function runLocal(port, extra) {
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
    const base = `http://127.0.0.1:${port}`;
    if (extra.heartbeat) ok = (await runHeartbeat(base)) && ok;
    if (extra.routes) ok = (await runRoutes(base)) && ok;
    if (extra.runAll) ok = (await runAll(base)) && ok;
    if (extra.access) ok = (await runAccess(base)) && ok;
    if (extra.safety) ok = (await runSafety(base)) && ok;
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
      return await checkHeartbeatRowVisible(base);
    }
    console.log(
      `FAIL heartbeat-200 http ${res.status}, json status ${body && body.status ? body.status : "none"}`,
    );
  } catch {
    console.log("FAIL heartbeat-200 request failed");
  }
  return false;
}

/** @param {string} html @returns {{ status: string, finishedAt: string } | null} */
function parseHeartbeatItem(html) {
  const tag = /<li\b[^>]*\bdata-job="heartbeat"[^>]*>/.exec(html);
  if (!tag) return null;
  const status = /\bdata-status="([^"]*)"/.exec(tag[0]);
  const finished = /\bdata-finished-at="([^"]*)"/.exec(tag[0]);
  return { status: status ? status[1] : "", finishedAt: finished ? finished[1] : "" };
}

/** @param {string} base @returns {Promise<boolean>} */
async function checkHeartbeatRowVisible(base) {
  const snap = await fetchSnapshot(`${base.replace(/\/+$/, "")}/`);
  if (snap === null) {
    console.log("FAIL heartbeat-row-visible page request failed");
    return false;
  }
  const item = parseHeartbeatItem(snap.body);
  if (!item) {
    console.log("FAIL heartbeat-row-visible no heartbeat item on the page");
    return false;
  }
  const finishedMs = Date.parse(item.finishedAt);
  if (item.status !== "ok") {
    console.log(`FAIL heartbeat-row-visible data-status is "${item.status}", expected ok`);
    return false;
  }
  if (Number.isNaN(finishedMs) || Date.now() - finishedMs > 600_000 || finishedMs - Date.now() > 60_000) {
    console.log("FAIL heartbeat-row-visible data-finished-at is not within the last 10 minutes");
    return false;
  }
  console.log("PASS heartbeat-row-visible");
  return true;
}

const ACCESS_KINDS = ["alpaca", "alpaca-news", "gmail", "gemini", "schedules"];

/** @param {string} html @returns {Record<string, string>} data-verdict per data-access-kind item */
function parseAccessItems(html) {
  /** @type {Record<string, string>} */
  const items = {};
  for (const tag of html.matchAll(/<li\b[^>]*\bdata-access-kind="([^"]*)"[^>]*>/g)) {
    const verdict = /\bdata-verdict="([^"]*)"/.exec(tag[0]);
    items[tag[1]] = verdict ? verdict[1] : "";
  }
  return items;
}

/** @param {string} base @returns {Promise<boolean>} */
async function runAccess(base) {
  const snap = await fetchSnapshot(`${base.replace(/\/+$/, "")}/`);
  if (snap === null) {
    console.log("FAIL access-panel page request failed");
    return false;
  }
  const items = parseAccessItems(snap.body);
  const missing = ACCESS_KINDS.filter((k) => !(k in items));
  let ok = true;
  if (missing.length === 0) {
    console.log("PASS access-panel");
  } else {
    console.log(`FAIL access-panel missing kinds: ${missing.join(", ")}`);
    ok = false;
  }
  const v = items.schedules;
  if (v === "go" || v === "partial") {
    console.log(`PASS schedules-verdict ${v}`);
  } else {
    console.log(`FAIL schedules-verdict data-verdict is "${v ?? "absent"}", expected go or partial`);
    ok = false;
  }
  return ok;
}

/** @param {string} base @returns {Promise<boolean>} */
async function runSafety(base) {
  const snap = await fetchSnapshot(`${base.replace(/\/+$/, "")}/`);
  if (snap === null) {
    console.log("FAIL safety-panel page request failed");
    return false;
  }
  let ok = true;
  const tag = /<dl\b[^>]*\bdata-safety\b[^>]*>/.exec(snap.body);
  if (tag) {
    console.log("PASS safety-panel");
  } else {
    console.log("FAIL safety-panel no data-safety element on the page");
    ok = false;
  }
  const tagText = tag ? tag[0] : "";
  if (/\bdata-margin-multiplier="1"/.test(tagText)) {
    console.log("PASS margin-multiplier-1");
  } else {
    console.log("FAIL margin-multiplier-1 data-margin-multiplier is not 1");
    ok = false;
  }
  if (/\bdata-no-shorting="true"/.test(tagText)) {
    console.log("PASS no-shorting");
  } else {
    console.log("FAIL no-shorting data-no-shorting is not true");
    ok = false;
  }
  return ok;
}

/** @returns {string[]} unique schedule paths declared in vercel.json, in file order */
function schedulePaths() {
  const cfg = JSON.parse(readFileSync("vercel.json", "utf8"));
  return [...new Set(Object.values(cfg.schedules ?? {}).map((entry) => String(entry.path)))];
}

/** @param {string} base @returns {Promise<boolean>} */
async function runAll(base) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.log("FAIL manual-run CRON_SECRET is not set");
    return false;
  }
  const root = base.replace(/\/+$/, "");
  let ok = true;
  for (const path of schedulePaths()) {
    try {
      const res = await fetch(`${root}${path}`, { headers: { authorization: `Bearer ${secret}` }, redirect: "manual" });
      /** @type {{ status?: string } | null} */
      let body = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      const status = body && typeof body.status === "string" ? body.status : "none";
      if (res.status === 200 && (status === "ok" || status === "skipped_closed")) {
        console.log(`PASS manual-run:${path} ${status}`);
      } else {
        console.log(`FAIL manual-run:${path} http ${res.status}, json status ${status}`);
        ok = false;
      }
    } catch {
      console.log(`FAIL manual-run:${path} request failed`);
      ok = false;
    }
  }
  return ok;
}

/** @param {string} base @returns {Promise<boolean>} */
async function runRoutes(base) {
  const root = base.replace(/\/+$/, "");
  const paths = schedulePaths();
  if (paths.length === 0) {
    console.log("FAIL routes-found vercel.json declares no schedule paths");
    return false;
  }
  let ok = true;
  for (const path of paths) {
    /** @type {Array<[string, Record<string, string>]>} */
    const variants = [
      ["route-401-noauth", {}],
      ["route-401-wrong", { authorization: `Bearer wrong-${randomBytes(8).toString("hex")}` }],
    ];
    for (const [name, headers] of variants) {
      try {
        const res = await fetch(`${root}${path}`, { headers, redirect: "manual" });
        await res.arrayBuffer();
        if (res.status === 401) {
          console.log(`PASS ${name}:${path}`);
        } else {
          console.log(`FAIL ${name}:${path} expected 401, got ${res.status}`);
          ok = false;
        }
      } catch {
        console.log(`FAIL ${name}:${path} request failed`);
        ok = false;
      }
    }
  }
  return ok;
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
  const heartbeat = argv.includes("--heartbeat");
  const routes = argv.includes("--routes");
  const access = argv.includes("--access");
  const safety = argv.includes("--safety");
  const runAllFlag = argv.includes("--run-all");
  if (argv.includes("--local")) {
    const port = Number(argValue(argv, "--port") ?? "3100");
    if (heartbeat || routes || runAllFlag) loadLocalEnv();
    const ok = await runLocal(port, { heartbeat, routes, access, safety, runAll: runAllFlag });
    process.exit(ok ? 0 : 1);
  }
  const waitSha = argv.includes("--wait-sha");
  if (argv.includes("--url") || waitSha || heartbeat || routes || access || safety || runAllFlag) {
    loadLocalEnv();
    const base = argValue(argv, "--url") ?? process.env.PUBLIC_BASE_URL;
    if (!base) {
      console.log("FAIL base-url no --url and PUBLIC_BASE_URL is not set");
      process.exit(1);
    }
    let ok = await runRemote(base, waitSha);
    if (heartbeat) ok = (await runHeartbeat(base)) && ok;
    if (routes) ok = (await runRoutes(base)) && ok;
    if (runAllFlag) ok = (await runAll(base)) && ok;
    if (access) ok = (await runAccess(base)) && ok;
    if (safety) ok = (await runSafety(base)) && ok;
    process.exit(ok ? 0 : 1);
  }
  console.log(
    "usage: node scripts/smoke-public.mjs --local [--port 3100] [--heartbeat] [--routes] [--access] [--safety] [--run-all] | [--url <base>] [--wait-sha] [--heartbeat] [--routes] [--access] [--safety] [--run-all]",
  );
  process.exit(1);
}

main();
