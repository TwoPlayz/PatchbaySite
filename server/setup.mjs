// Sets up the server for uploads at Cloudflare and its App at GitHub:
//
//     node setup.mjs                      can be run again at any time
//     node setup.mjs allow <number>       lets a blocked GitHub account upload again
//
// README.md says what you need before.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Stop, allow, setUp } from "./setup-steps.mjs";

const folder = fileURLToPath(new URL(".", import.meta.url));
const root = dirname(folder);
const program = join(folder, "node_modules/wrangler/bin/wrangler.js");
// Its log files would have the secrets in them that it prints for us.
const env = { ...process.env, WRANGLER_WRITE_LOGS: "false", WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" };

function wrangler(args, { input, isShown = false, more = {} } = {}) {
  const done = spawnSync(process.execPath, [program, ...args], {
    cwd: folder,
    env: { ...env, ...more },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...(isShown ? { stdio: "inherit" } : { input: input ?? "" }),
  });
  return { isOk: done.status === 0, output: done.stdout ?? "", error: done.stderr ?? "" };
}

const tools = {
  wrangler,
  fetch,
  wait,
  say: console.log,
  useAccount: (id) => (env.CLOUDFLARE_ACCOUNT_ID = id),
  /** Where the server can be reached. */
  deploy() {
    const place = mkdtempSync(join(tmpdir(), "patchbay-setup-"));
    try {
      const file = join(place, "deploy.json");
      if (!wrangler(["deploy"], { isShown: true, more: { WRANGLER_OUTPUT_FILE_PATH: file } }).isOk) return [];
      const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
      return lines.findLast(({ type }) => type === "deploy")?.targets ?? [];
    } finally {
      rmSync(place, { recursive: true, force: true });
    }
  },
  async ask(question) {
    const input = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await input.question(question);
    } finally {
      input.close();
    }
  },
  open(address) {
    const [command, ...args] = { win32: ["rundll32", "url.dll,FileProtocolHandler"], darwin: ["open"] }[process.platform] ?? ["xdg-open"];
    const browser = spawn(command, [...args, address], { stdio: "ignore", detached: true });
    // The address is on the screen too.
    browser.on("error", () => {});
    browser.unref();
  },
  read(path) {
    const file = join(root, path);
    return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  },
  write(path, text) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    if (this.read(path) !== text) writeFileSync(file, text);
  },
};

try {
  if (Number(process.versions.node.split(".")[0]) < 24) throw new Stop("Install Node.js 24 or newer from https://nodejs.org first.");
  if (!existsSync(program)) {
    console.log("Getting wrangler, Cloudflare's own tool");
    if (spawnSync("npm ci", { cwd: folder, shell: true, stdio: "inherit" }).status !== 0) throw new Stop("npm did not work. Read above what it says.");
  }
  const [what, account] = process.argv.slice(2);
  if (what === "allow") await allow(tools, account);
  else if (what === undefined) await setUp(tools);
  else throw new Stop("Use `node setup.mjs` or `node setup.mjs allow <number>`.");
} catch (error) {
  if (!(error instanceof Stop)) throw error;
  console.error(`\n${error.message}`);
  process.exitCode = 1;
}
