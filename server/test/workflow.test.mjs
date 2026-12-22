// The steps of .github/workflows/check-upload.yml, run here one after the other against the real server code.
// Only GitHub and Patchbay's tool are replaced.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { after, test } from "node:test";
import { goodMod, goodResult, world } from "./fakes.mjs";

const workflow = readFileSync(new URL("../../.github/workflows/check-upload.yml", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const shell = ["pwsh", "powershell"].find((name) => spawnSync(name, ["-NoProfile", "-Command", "exit 0"]).status === 0);
const skip = process.platform === "win32" && shell ? false : "needs Windows";

/** The commands of one step, without the spaces in front. */
function script(name) {
  const [, step] = workflow.split(`- name: ${name}\n`);
  const [, text] = /\n {8}run: \|\n((?: {10}.*\n|\n)+)/.exec(`${step.split(/\n {6}- /)[0]}\n`);
  return text.replace(/^ {10}/gm, "");
}

const folders = [];
const servers = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  for (const server of servers) server.close();
});

async function listen(answer) {
  const calls = [];
  const server = createServer(async (request, response) => {
    calls.push(`${request.method} ${request.url}`);
    const answered = await answer(request);
    response.writeHead(answered.status, Object.fromEntries(answered.headers));
    response.end(Buffer.from(await answered.arrayBuffer()));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return { address: `http://127.0.0.1:${server.address().port}`, calls };
}

/** The server on this computer. `change` may answer instead of it. */
const listenAs = (w, change = () => null) =>
  listen(async (request) => {
    const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => name !== "expect"));
    const body = request.method === "GET" ? undefined : Readable.toWeb(request);
    const work = () => w.fetch(request.url, { method: request.method, headers, body });
    return (await change(request, work)) ?? work();
  });

/** Runs the workflow for one upload. `tool` is what stands in for Patchbay, as a program for Node. */
async function run({ w, upload, id = w.github.runOf(upload), server, tool }) {
  const folder = mkdtempSync(join(tmpdir(), "patchbay-workflow-"));
  folders.push(folder);
  mkdirSync(join(folder, "tools"));
  writeFileSync(join(folder, "event.json"), JSON.stringify({ inputs: { upload } }));
  writeFileSync(join(folder, "tool.mjs"), tool);
  writeFileSync(join(folder, "tools", "patchbay.cmd"), `@"${process.execPath}" "${join(folder, "tool.mjs")}" %*\r\n`);
  const given = [];
  const actions = await listen(async (request) => {
    const url = new URL(request.url, "http://localhost");
    if (request.headers.authorization !== "Bearer request-token" || url.searchParams.get("audience") !== server) return new Response("", { status: 400 });
    // The server believes that it has its usual address, only the way to it is another one here.
    given.push(w.github.identity(id));
    return new Response(JSON.stringify({ count: 1, value: given.at(-1) }), { headers: { "content-type": "application/json" } });
  });
  const env = {
    ...process.env,
    GITHUB_EVENT_PATH: join(folder, "event.json"),
    RUNNER_TEMP: folder,
    UPLOAD_SERVER: server,
    ACTIONS_ID_TOKEN_REQUEST_URL: `${actions.address}/token?api-version=2.0`,
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
  };
  let log = "";
  const step = (name, extra) =>
    new Promise((resolve) => {
      const text = script(name).replaceAll("Start-Sleep -Seconds", "Start-Sleep -Milliseconds").replaceAll("patchbay.exe", "patchbay.cmd");
      // Like GitHub does it.
      writeFileSync(join(folder, "step.ps1"), `$ErrorActionPreference = 'stop'\n${text}\nif ((Test-Path -LiteralPath variable:\\LASTEXITCODE)) { exit $LASTEXITCODE }\n`);
      const child = spawn(shell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `. '${join(folder, "step.ps1")}'`], { env: { ...env, ...extra }, cwd: folder });
      child.stdout.on("data", (data) => (log += data));
      child.stderr.on("data", (data) => (log += data));
      child.on("close", (status) => resolve(status === 0 ? "success" : "failure"));
    });
  const check = await step("Check");
  const tell = await step("Tell the server", { OUTCOME: check });
  // GitHub takes these lines out, and hides what they name in all others.
  const shown = log.split(/\r?\n/).filter((line) => !line.startsWith("::add-mask::")).join("\n");
  for (const token of given) {
    assert.ok(log.includes(`::add-mask::${token}`));
    assert.ok(!shown.includes(token) && !shown.includes("request-token"));
  }
  return { check, tell, shown, folder, asked: given.length };
}

const answering = (result, extra = "") => `
  import { writeFileSync } from "node:fs";
  const args = process.argv.slice(2);
  writeFileSync("args.json", JSON.stringify(args));
  ${extra}
  writeFileSync(args[args.indexOf("--output") + 1], ${JSON.stringify(JSON.stringify(result))});
`;

async function uploaded() {
  const w = world();
  const zoe = await w.signIn("zoe-the-author", { id: 9001 });
  const file = randomBytes(50_000);
  const { data } = await w.send(zoe, file);
  return { w, zoe, file, upload: data.id };
}

test("the check of a good mod", { skip }, async () => {
  const { w, zoe, file, upload } = await uploaded();
  const { address, calls } = await listenAs(w);
  // What a mod says is in no log, and becomes no command for GitHub.
  const tool = answering(goodResult(file), 'console.log("::error::from the mod Glow"); console.error("::error::from the mod Glow");');
  const { check, tell, shown, folder } = await run({ w, upload, server: address, tool });
  assert.deepEqual([check, tell], ["success", "success"], shown);
  assert.equal(shown.trim(), "Verdict: passed\nThe server has the result.");
  assert.ok(readFileSync(join(folder, "upload.patchbay")).equals(file));
  assert.deepEqual(JSON.parse(readFileSync(join(folder, "args.json"))), [
    "--home", `${folder}/patchbay`, "registry", "inspect", `${folder}/upload.patchbay`,
    "--folder", "mods", "--submitter=zoe-the-author", "--submitter-id=9001", "--output", `${folder}/result.json`,
  ]);
  assert.deepEqual(calls, [`GET /runner/uploads/${upload}/package`, `POST /runner/uploads/${upload}/result`]);
  assert.equal((await w.call(zoe, "GET", `/api/uploads/${upload}`)).data.result.mod.name, goodMod.name);
});

test("the tool cannot decide, or dies", { skip }, async () => {
  for (const tool of [
    "console.error('Glow by zoe'); process.exit(3)",
    "this is no program",
    `${answering({ format: 1, verdict: "passed" })}; process.exit(1)`,
    answering({ format: 1, verdict: "::error::Glow" }),
    "",
  ]) {
    const { w, upload } = await uploaded();
    const { address } = await listenAs(w);
    const { check, tell, shown } = await run({ w, upload, server: address, tool });
    assert.deepEqual([check, tell], ["failure", "success"]);
    assert.ok(!/Glow|zoe/.test(shown), shown);
    assert.equal(w.row(upload).status, "failed");
  }
});

test("a result that is too large", { skip }, async () => {
  const { w, file, upload } = await uploaded();
  const { address } = await listenAs(w);
  const { tell } = await run({ w, upload, server: address, tool: answering(goodResult(file, { extra: "x".repeat(1_500_000) })) });
  assert.equal(tell, "success");
  assert.equal(w.row(upload).status, "failed");
});

test("the file cannot be fetched at first, or never", { skip }, async () => {
  const { w, upload, file } = await uploaded();
  let misses = 3;
  const { address } = await listenAs(w, (request) => (request.method === "GET" && misses-- > 0 ? new Response("", { status: 404 }) : null));
  const { tell, shown, asked } = await run({ w, upload, server: address, tool: answering(goodResult(file)) });
  assert.equal(tell, "success", shown);
  // Each try has a fresh one, because they do not live long.
  assert.equal(asked, 5);
  assert.equal(w.row(upload).status, "passed");

  const other = await uploaded();
  const never = await listenAs(other.w, (request) => (request.method === "GET" ? new Response("", { status: 500 }) : null));
  const second = await run({ w: other.w, upload: other.upload, server: never.address, tool: "" });
  assert.deepEqual([second.check, second.tell], ["failure", "success"]);
  assert.equal(other.w.row(other.upload).status, "failed");
});

test("the answer to the result gets lost", { skip }, async () => {
  const { w, upload, file } = await uploaded();
  let isFirst = true;
  const { address, calls } = await listenAs(w, async (request, work) => {
    if (request.method !== "POST" || !isFirst) return null;
    isFirst = false;
    await work();
    return new Response("", { status: 502 });
  });
  const { tell, shown } = await run({ w, upload, server: address, tool: answering(goodResult(file)) });
  assert.equal(tell, "success");
  assert.match(shown, /has a result already/);
  assert.equal(calls.length, 3);
  assert.equal(w.row(upload).status, "passed");
});

test("the statement is not sent on to another server", { skip }, async () => {
  const { w, upload } = await uploaded();
  const other = await listen(async () => new Response("{}"));
  const { address } = await listen(async () => new Response("", { status: 302, headers: { location: `${other.address}/steal` } }));
  const { check, tell } = await run({ w, upload, server: address, tool: "" });
  assert.deepEqual([check, tell], ["failure", "failure"]);
  assert.deepEqual(other.calls, []);
});

test("strange inputs, or no server yet", { skip }, async () => {
  const { w, upload } = await uploaded();
  const { address, calls } = await listenAs(w);
  for (const [given, server] of [["../../api/me", address], [`${upload}\n::error::x`, address], ["", address], [upload, ""]]) {
    const { check, tell, folder, asked } = await run({ w, upload: given, id: 7, server, tool: "" });
    assert.deepEqual([check, tell, asked], ["failure", "failure", 0]);
    assert.ok(!existsSync(join(folder, "upload.patchbay")));
  }
  assert.deepEqual(calls, []);
});

test("the workflow is as careful as it says", () => {
  const code = workflow.replace(/^\s*#.*$/gm, "");
  // GitHub writes these values into the log.
  assert.deepEqual([...code.matchAll(/\$\{\{ *(.*?) *\}\}/g)].map(([, what]) => what), ["steps.check.outcome"]);
  assert.match(code, /\non:\n {2}workflow_dispatch:\n {4}inputs:\n {6}upload:\n(?: {8}.*\n)+\n/);
  assert.match(code, /\npermissions:\n {2}contents: read\n\n {2}id-token: write\n\n/);
  assert.equal(code.match(/permissions:/g).length, 1);
  assert.ok(!/secrets\.|GH_TOKEN|github\.token|GITHUB_OUTPUT|GITHUB_STEP_SUMMARY|upload-artifact/.test(code));
  // The same version as in patchbay-mods.
  assert.deepEqual([...code.matchAll(/uses: (.*)/g)].map(([, what]) => what), ["actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1"]);
  assert.match(code, /persist-credentials: false/);
  const steps = code.split(/\n {6}- /).slice(1);
  assert.match(steps.at(-1), /if: always\(\)/);
  const minutes = steps.map((step) => Number(/timeout-minutes: (\d+)/.exec(step)[1]));
  assert.ok(minutes.reduce((sum, value) => sum + value) < 10);
  assert.match(code, /\n {4}timeout-minutes: 10\n/);
  // setup.mjs fills in this line.
  assert.match(code, /\n {2}UPLOAD_SERVER: "(https:\/\/[a-z0-9.-]+)?"\n/);
});
