// Names-only env presence report (D-07). Prints "NAME: present|missing|invalid"; never a value.
//   npm run check:env -- --section core --section gmail
import { existsSync } from "node:fs";
import { SECTION_NAMES, checkEnvSection } from "../src/lib/env";

const sections: string[] = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--section" && args[i + 1]) {
    sections.push(args[i + 1]);
    i += 1;
  }
}
if (sections.length === 0) sections.push("core");

if (existsSync(".env.local")) {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    console.log("note: .env.local could not be loaded");
  }
}

let bad = false;
const seen = new Set<string>();
for (const section of sections) {
  if (!SECTION_NAMES.includes(section)) {
    console.log(`unknown section: ${section} (use one of ${SECTION_NAMES.join(", ")})`);
    process.exit(2);
  }
  for (const r of checkEnvSection(section, process.env)) {
    if (seen.has(r.name)) continue;
    seen.add(r.name);
    console.log(`${r.name}: ${r.state}`);
    if (r.state !== "present") bad = true;
  }
}
process.exit(bad ? 1 : 0);
