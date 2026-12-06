#!/usr/bin/env node
// Backup restore drill (after `npm run setup`; CI runs it):  npm run backup:drill
//
// A backup only counts once it has been restored. This restores one the way
// EMERGENCY-ACCESS.md says to, and checks nothing was lost:
//
//   1. Exports the running deployment (npx convex export).
//   2. Starts a second, empty Convex backend (compose profile "drill"; its data
//      lives in memory).
//   3. Deploys this commit's functions to it with no secrets, so it can't send
//      email or call n8n, and imports the export with --replace-all.
//   4. Checks every table matches the export, document for document; the audit
//      hash chain verifies through the export's last entry; and the app's own
//      public query returns the same tools as the original.
//   5. Removes that backend and the export, which holds personal data (emails).
//
// It compares against the export file, not the live deployment, because n8n
// may keep writing to the original while this runs (in CI it runs every minute).

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readEnvFile } from "./lib/env-file.mjs";

const CONVEX_CLI = "node_modules/convex/bin/main.js";
const COMPOSE = ["compose", "-f", "docker/compose.yml", "--profile", "drill"];
const SERVICE = "convex-restore";
const RESTORE_URL = "http://127.0.0.1:3310";
// Rows read back per table; far above demo data. `convex data --limit N` asks for N + 1
// rows in its first page, and the backend refuses pages over 32,000 (PageSizeTooLarge).
const MAX_ROWS = 10_000;
const CHAIN_PAGE = 4000; // admin:verifyAuditChain's own maximum

const say = (message) => console.log(`\n▸ ${message}`);
let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "✔" : "✘"} ${name}${!ok && detail ? `\n    ${detail}` : ""}`);
  if (!ok) failures++;
}

/** Runs a command without a shell. `deployment` picks the Convex deployment for the CLI. */
function run(command, args, { deployment, env = {}, inherit = false } = {}) {
  const [file, fileArgs] = command === "convex" ? [process.execPath, [CONVEX_CLI, ...args]] : [command, args];
  const result = spawnSync(file, fileArgs, {
    encoding: "utf8",
    stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
    // The Convex CLI prefers these variables over .env.local, so each call names its
    // deployment explicitly. (Not --env-file: Node 22 reads that flag itself.)
    env: {
      ...process.env,
      ...env,
      ...(deployment && {
        CONVEX_SELF_HOSTED_URL: deployment.url,
        CONVEX_SELF_HOSTED_ADMIN_KEY: deployment.adminKey,
      }),
    },
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) {
    const stderr = result.stderr?.trim().slice(-1500);
    throw new Error(
      `${command} ${args.slice(0, 2).join(" ")} … exited with ${result.status}${stderr ? `\n${stderr}` : ""}`,
    );
  }
  return result.stdout ?? "";
}

/** Same value, keys sorted, so two encodings of one document compare equal. */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

function summarize(documents) {
  const lines = documents.map((document) => JSON.stringify(canonical(document))).sort();
  return {
    count: documents.length,
    digest: createHash("sha256").update(lines.join("\n")).digest("hex"),
    documents,
  };
}

const jsonLines = (text) =>
  text
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith("{"))
    .map((line) => JSON.parse(line));

/** `convex data` with no table prints one table name per line (nothing when empty). */
const tableNames = (text) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[A-Za-z][A-Za-z0-9_]*$/.test(line));

/** The app's tables in an unzipped export: <table>/documents.jsonl. Folders starting with _ are Convex's own. */
function readExport(dir) {
  const tables = new Map();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
    const file = join(dir, entry.name, "documents.jsonl");
    if (existsSync(file)) tables.set(entry.name, summarize(jsonLines(readFileSync(file, "utf8"))));
  }
  return tables;
}

function unzip(zip, into) {
  mkdirSync(into);
  if (process.platform === "win32") {
    // Windows' own bsdtar reads ZIP files; a Git-for-Windows tar earlier on PATH wouldn't.
    run(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", zip, "-C", into]);
  } else {
    run("unzip", ["-q", zip, "-d", into]);
  }
}

function verifyChain(deployment) {
  let afterSeq = 0;
  let checked = 0;
  for (;;) {
    const page = JSON.parse(
      run("convex", ["run", "admin:verifyAuditChain", `{afterSeq: ${afterSeq}, limit: ${CHAIN_PAGE}}`], {
        deployment,
      }),
    );
    checked += page.checked;
    if (!page.intact || page.checked < CHAIN_PAGE)
      return { ...page, checked, lastSeq: page.lastSeq ?? afterSeq };
    afterSeq = page.lastSeq;
  }
}

const local = readEnvFile(".env.local");
const source = { url: local.CONVEX_SELF_HOSTED_URL, adminKey: local.CONVEX_SELF_HOSTED_ADMIN_KEY };
if (!source.url || !source.adminKey) {
  console.error("No local Convex deployment in .env.local. Run `npm run setup` first.");
  process.exit(1);
}
if (new URL(source.url).port === new URL(RESTORE_URL).port) {
  console.error(`The deployment in .env.local uses the drill's port (${RESTORE_URL}). Refusing to run.`);
  process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), "lendloop-drill-"));
const zip = join(work, "backup.zip");
const drillEnv = { CONVEX_RESTORE_INSTANCE_SECRET: randomBytes(32).toString("hex") };

try {
  say("1. Export the running deployment");
  run("convex", ["export", "--path", zip], { deployment: source, inherit: true });
  unzip(zip, join(work, "backup"));
  const backup = readExport(join(work, "backup"));
  console.log(`  ${[...backup].map(([table, { count }]) => `${table} ${count}`).join(", ")}`);
  const tooBig = [...backup].filter(([, { count }]) => count >= MAX_ROWS);
  if (tooBig.length)
    throw new Error(`Tables over ${MAX_ROWS} rows can't be compared here: ${tooBig.map(([t]) => t)}`);

  say("2. Start an empty Convex backend");
  run("docker", [...COMPOSE, "up", "-d", "--wait", SERVICE], { env: drillEnv, inherit: true });
  const keyOutput = run("docker", [...COMPOSE, "exec", "-T", SERVICE, "./generate_admin_key.sh"], {
    env: drillEnv,
  });
  const target = { url: RESTORE_URL, adminKey: keyOutput.trim().split(/\r?\n/).filter(Boolean).at(-1) };
  if (!target.adminKey?.includes("|")) throw new Error("Couldn't read the restore backend's admin key.");

  // Never import over a deployment that already holds data, whatever the CLI resolved.
  const existing = tableNames(run("convex", ["data"], { deployment: target }));
  if (existing.length)
    throw new Error(`The restore target isn't empty (${existing.join(", ")}). Refusing to import.`);
  console.log(`  ${RESTORE_URL} is up and empty`);

  say("3. Deploy this commit's functions (no secrets) and import the export");
  // The one required variable; a placeholder issuer, so no real session is accepted.
  run("convex", ["env", "set", "CLERK_FRONTEND_API_URL", "https://clerk-not-configured.invalid"], {
    deployment: target,
  });
  run("convex", ["deploy", "--codegen", "disable", "--typecheck", "disable"], {
    deployment: target,
    inherit: true,
  });
  run("convex", ["import", "--replace-all", "--yes", zip], { deployment: target, inherit: true });

  say("4. Compare the restored data with the export");
  const restoredTables = tableNames(run("convex", ["data"], { deployment: target }));
  for (const table of [...new Set([...backup.keys(), ...restoredTables])].sort()) {
    const expected = backup.get(table) ?? summarize([]);
    const actual = restoredTables.includes(table)
      ? summarize(
          jsonLines(
            run("convex", ["data", table, "--format", "jsonLines", "--limit", String(MAX_ROWS)], {
              deployment: target,
            }),
          ),
        )
      : summarize([]);
    check(
      `${table}: ${expected.count} document${expected.count === 1 ? "" : "s"}, identical to the export`,
      actual.count === expected.count && actual.digest === expected.digest,
      actual.count === expected.count
        ? "same count, different contents"
        : `restored ${actual.count}, expected ${expected.count}`,
    );
  }

  const audit = backup.get("auditLog")?.documents ?? [];
  const lastSeq = audit.reduce((max, entry) => Math.max(max, entry.seq), 0);
  const chain = verifyChain(target);
  check(
    `the audit hash chain verifies over all ${audit.length} entries, through #${lastSeq}`,
    chain.intact && chain.checked === audit.length && chain.lastSeq === lastSeq,
    JSON.stringify(chain),
  );

  const publicTools = (deployment) =>
    JSON.parse(run("convex", ["run", "tools:listPublic", "{}"], { deployment }));
  const [before, after] = [publicTools(source), publicTools(target)];
  check(
    `the app's public query returns the same ${before.length} tools from the restored data`,
    JSON.stringify(after) === JSON.stringify(before),
    `original ${before.length}, restored ${after.length}`,
  );
} catch (error) {
  console.error(`\n✘ ${error.message}`);
  failures++;
} finally {
  say("5. Clean up");
  spawnSync("docker", [...COMPOSE, "rm", "--stop", "--force", "--volumes", SERVICE], {
    stdio: "ignore",
    env: { ...process.env, ...drillEnv },
  });
  rmSync(work, { recursive: true, force: true });
  console.log("  removed the restore backend and the export");
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nThe backup restores intact.");
process.exit(failures ? 1 : 0);
