// Proof that the production server refuses to serve on a live host or live key (FND-05).
//
// Usage: npm run build && node scripts/check-boot-guard.mjs
//
// Spawns `next start -p 3101` three times with ALPACA_BASE_URL / ALPACA_KEY_ID
// overridden in the child environment (fake keys only, built by concatenation).
//   refuses-live-host  PASS when the child exits non-zero or `/` never returns 200
//   refuses-live-key   PASS when the child exits non-zero or `/` never returns 200
//   allows-paper       PASS when `/` returns 200
// Output carries case names and verdicts only; never env values.

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

const PORT = 3101;
const WAIT_MS = 30_000;
const PK = "P" + "K" + "FAKEBOOTGUARD00000000";
const AK = "A" + "K" + "FAKEBOOTGUARD00000000";
const PAPER_URL = "https://" + "paper-api.alpaca.markets";
const LIVE_URL = "https://" + "api.alpaca.markets";

const CASES = [
  { name: "refuses-live-host", url: LIVE_URL, key: PK, expectServe: false },
  { name: "refuses-live-key", url: PAPER_URL, key: AK, expectServe: false },
  { name: "allows-paper", url: PAPER_URL, key: PK, expectServe: true },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get200() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(3000) });
    await res.arrayBuffer();
    return res.status === 200;
  } catch {
    return false;
  }
}

function killTree(child) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try {
      process.kill(child.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

/** Returns { exited, code, served } after at most WAIT_MS. */
async function runCase(c) {
  const require = createRequire(import.meta.url);
  const nextBin = require.resolve("next/dist/bin/next");
  const child = spawn(process.execPath, [nextBin, "start", "-p", String(PORT)], {
    env: { ...process.env, ALPACA_BASE_URL: c.url, ALPACA_KEY_ID: c.key },
    stdio: "ignore",
  });
  let exited = false;
  let code = null;
  child.on("exit", (exitCode) => {
    exited = true;
    code = exitCode;
  });
  try {
    const deadline = Date.now() + WAIT_MS;
    let served = false;
    while (Date.now() < deadline) {
      if (exited) break;
      if (await get200()) {
        served = true;
        break;
      }
      await sleep(500);
    }
    if (!served && c.expectServe === false && !exited) {
      // Give a refusing server a moment to be proven not serving; one last probe.
      served = await get200();
    }
    return { exited, code, served };
  } finally {
    killTree(child);
    await sleep(500);
  }
}

if (!existsSync(".next/BUILD_ID")) {
  console.log("FAIL prerequisite (run npm run build first: .next/BUILD_ID missing)");
  process.exit(1);
}

let failed = false;
for (const c of CASES) {
  const r = await runCase(c);
  const pass = c.expectServe ? r.served : !r.served && (r.exited ? r.code !== 0 : true);
  console.log(`${pass ? "PASS" : "FAIL"} ${c.name}`);
  if (!pass) failed = true;
}
process.exit(failed ? 1 : 0);
