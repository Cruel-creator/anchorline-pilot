#!/usr/bin/env node
// FND-01 hygiene gate. No dependencies (Node 24 ESM).
//
//   node scripts/check-hygiene.mjs              full check of the tracked tree
//   node scripts/check-hygiene.mjs --staged     check only what is staged (pre-commit hook)
//   node scripts/check-hygiene.mjs --self-test  prove forced adds are blocked, in a throwaway repo
//
// Output rule (D-07): one line per finding, "FAIL <rule-id> <path>", and one
// "PASS <check-name>" per passed check group. Matched text and file contents
// are never printed. Exit code 1 on any FAIL, otherwise 0.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Paths that MUST be ignored by .gitignore.
export const IGNORE_PROBES = [
  ".env",
  ".env.local",
  ".env.production",
  ".env.development.local",
  "token.json",
  "credentials.json",
  "client_secret_123.json",
  "service-account-x.json",
  "key.pem",
  "prompts/x.md",
  "master-prompt.md",
  "build-prompt.txt",
  "BUILD_PROMPT.md",
  "spike-data/headlines.json",
];

// Paths that must NOT be ignored.
export const NOT_IGNORED_PROBES = [".env.example", "src/app/page.tsx", "scripts/check-hygiene.mjs"];

// Forbidden tracked/staged path shapes (case-insensitive).
export const PATH_RULES = [
  { id: "env-file", re: /(^|\/)\.env(?!\.example$)[^/]*$/i },
  { id: "prompt-file", re: /prompt/i },
  { id: "oauth-token-file", re: /(^|\/)token[^/]*\.json$/i },
  { id: "client-secret-file", re: /(^|\/)client_secret[^/]*\.json$/i },
  { id: "credentials-file", re: /(^|\/)credentials[^/]*\.json$/i },
  { id: "service-account-file", re: /(^|\/)service-account[^/]*\.json$/i },
  { id: "private-key-file", re: /\.(pem|key|p12)$/i },
  { id: "spike-data", re: /(^|\/)spike-data\//i },
];

// Secret shapes inside file contents. Each regex is written so that its own
// source text cannot match it (the character after the fixed prefix is "[" or
// a quantifier piece, which is outside the matched class).
export const CONTENT_RULES = [
  { id: "google-api-key", re: /AIza[0-9A-Za-z_-]{35}/ },
  { id: "google-oauth-client-secret", re: /GOCSPX-[A-Za-z0-9_-]{20,}/ },
  { id: "google-refresh-token", re: /1\/\/0[A-Za-z0-9_-]{20,}/ },
  { id: "private-key-block", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { id: "postgres-url-with-password", re: /postgres(?:ql)?:\/\/[^\s:@/]+:[^\s@/]+@/ },
  { id: "alpaca-key-id", re: /\b[PA]K[A-Z0-9]{16,}\b/ },
];

const MAX_BYTES = 2 * 1024 * 1024;
const SKIP_CONTENT_FILES = new Set(["package-lock.json"]);

let failures = 0;

function fail(rule, file) {
  failures += 1;
  console.log(`FAIL ${rule} ${file}`);
}

function pass(name) {
  console.log(`PASS ${name}`);
}

function git(args, opts = {}) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    ...opts,
  });
}

function gitBuf(args) {
  return execFileSync("git", args, { maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

function listZ(args) {
  return git(args).split("\0").filter(Boolean);
}

function isBinary(buf) {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i += 1) if (buf[i] === 0) return true;
  return false;
}

function checkPaths(files, groupName) {
  const before = failures;
  for (const f of files) {
    for (const rule of PATH_RULES) {
      if (rule.re.test(f)) fail(rule.id, f);
    }
  }
  if (failures === before) pass(groupName);
}

function scanBuffer(buf, file) {
  if (buf.length > MAX_BYTES || isBinary(buf)) return;
  if (SKIP_CONTENT_FILES.has(path.posix.basename(file))) return;
  const text = buf.toString("latin1");
  for (const rule of CONTENT_RULES) {
    if (rule.re.test(text)) fail(rule.id, file);
  }
}

function checkContentTracked(files, groupName) {
  const before = failures;
  for (const f of files) {
    let buf;
    try {
      buf = fs.readFileSync(f);
    } catch {
      continue; // tracked but missing from the working tree
    }
    scanBuffer(buf, f);
  }
  if (failures === before) pass(groupName);
}

function checkContentStaged(files, groupName) {
  const before = failures;
  for (const f of files) {
    let buf;
    try {
      buf = gitBuf(["show", `:${f}`]);
    } catch {
      continue;
    }
    scanBuffer(buf, f);
  }
  if (failures === before) pass(groupName);
}

function isIgnored(probe) {
  try {
    execFileSync("git", ["check-ignore", "-q", "--no-index", "--", probe], { stdio: "ignore" });
    return true; // exit 0
  } catch (err) {
    if (err && err.status === 1) return false;
    throw err;
  }
}

function runDefault() {
  let before = failures;
  for (const p of IGNORE_PROBES) if (!isIgnored(p)) fail("ignore-probe-not-ignored", p);
  if (failures === before) pass("ignore-probes");

  before = failures;
  for (const p of NOT_IGNORED_PROBES) if (isIgnored(p)) fail("ignore-probe-wrongly-ignored", p);
  if (failures === before) pass("not-ignored-probes");

  const tracked = listZ(["ls-files", "-z"]);
  checkPaths(tracked, "tracked-paths");
  checkContentTracked(tracked, "tracked-content");
}

function runStaged() {
  const staged = listZ(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]);
  checkPaths(staged, "staged-paths");
  checkContentStaged(staged, "staged-content");
}

function runSelfTest() {
  const scriptPath = fileURLToPath(import.meta.url);
  const repoRoot = path.resolve(path.dirname(scriptPath), "..");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hygiene-"));
  let bad = 0;

  // Strip git env so nothing leaks from a hook context into the throwaway repo.
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];

  const g = (args) => execFileSync("git", args, { cwd: tmp, env, stdio: ["ignore", "pipe", "pipe"] });

  // Fake secrets are assembled at runtime so no literal secret shape is stored in this file.
  const fakeGoogleKey = "AI" + "za" + "A".repeat(35);
  const fakePgUrl = "post" + "gres://" + "user" + ":" + "hunter2" + "@" + "db.example.test/app";

  const cases = [
    { name: "prompt-file", file: "master-prompt.md", body: "hello\n", rule: "prompt-file" },
    { name: "env-file", file: ".env.local", body: "FOO=bar\n", rule: "env-file" },
    { name: "google-api-key", file: "notes.txt", body: `key=${fakeGoogleKey}\n`, rule: "google-api-key" },
    { name: "postgres-url-with-password", file: "db.txt", body: `${fakePgUrl}\n`, rule: "postgres-url-with-password" },
  ];

  try {
    g(["init", "-q"]);
    g(["config", "user.name", "hygiene-selftest"]);
    g(["config", "user.email", "hygiene-selftest@example.test"]);
    fs.copyFileSync(path.join(repoRoot, ".gitignore"), path.join(tmp, ".gitignore"));

    const runStagedChild = () =>
      spawnSync(process.execPath, [scriptPath, "--staged"], { cwd: tmp, env, encoding: "utf8" });

    for (const c of cases) {
      fs.writeFileSync(path.join(tmp, c.file), c.body);
      g(["add", "-f", "--", c.file]);
      const res = runStagedChild();
      const lines = (res.stdout || "").split(/\r?\n/);
      const ok = res.status === 1 && lines.includes(`FAIL ${c.rule} ${c.file}`);
      console.log(`${ok ? "SELFTEST PASS" : "SELFTEST FAIL"} ${c.name}`);
      if (!ok) bad += 1;
      g(["rm", "-f", "-q", "--cached", "--", c.file]);
      fs.rmSync(path.join(tmp, c.file), { force: true });
    }

    fs.writeFileSync(path.join(tmp, "README.md"), "# clean file\n");
    g(["add", "--", "README.md"]);
    const clean = runStagedChild();
    const cleanOk = clean.status === 0 && !/^FAIL /m.test(clean.stdout || "");
    console.log(`${cleanOk ? "SELFTEST PASS" : "SELFTEST FAIL"} clean-file`);
    if (!cleanOk) bad += 1;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  failures += bad;
}

function main() {
  const arg = process.argv[2];
  if (arg === "--self-test") runSelfTest();
  else if (arg === "--staged") runStaged();
  else if (arg === undefined) runDefault();
  else {
    console.error("usage: check-hygiene.mjs [--staged | --self-test]");
    process.exit(2);
  }
  process.exit(failures > 0 ? 1 : 0);
}

main();
