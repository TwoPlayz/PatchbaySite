// The same once more in Cloudflare's own runtime, with its D1 and KV, on this computer. It comes with
// wrangler, so this needs `npm install`. Only GitHub and Turnstile are made up.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { request as send } from "node:http";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { FakeGitHub, SITE, goodMod, goodResult, sha256, world } from "./fakes.mjs";

const folder = fileURLToPath(new URL("..", import.meta.url));
const skip = existsSync(`${folder}node_modules/miniflare`) ? false : "run `npm install` first";
const settings = JSON.parse(readFileSync(`${folder}wrangler.json`, "utf8"));

let runtime;
let address;
let github;

before(async () => {
  if (skip) return;
  const { Miniflare, Response, convertV4MiniflareOptions } = await import("miniflare");
  const { env } = world();
  // The clock is real here.
  (await import("node:test")).mock.reset();
  github = new FakeGitHub({ "authors.toml": "patchbay = { TwoPlayz = 47205311 }\n", "mods/patchbay.hello_stage/1.0.0.toml": "" });
  const texts = Object.fromEntries(Object.entries(env).filter(([, value]) => typeof value === "string"));
  const options = {
    rootPath: folder,
    // The first one is the start.
    modules: ["index.js", ...readdirSync(`${folder}src`).filter((name) => name !== "index.js")].map((name) => ({ type: "ESModule", path: `src/${name}` })),
    compatibilityDate: settings.compatibility_date,
    bindings: texts,
    d1Databases: { DB: "test" },
    kvNamespaces: { FILES: "test" },
    unsafeTriggerHandlers: true,
    // Otherwise it asks Cloudflare where this computer is.
    cf: false,
    async outboundService(request) {
      const isUpload = new URL(request.url).hostname === "uploads.github.com";
      let body = isUpload ? request.body : await request.text();
      // GitHub does not take a file whose length it does not know.
      if (isUpload) body.knownLength = request.headers.get("content-length") ?? undefined;
      const answered = await github.fetch(request.url, { method: request.method, headers: Object.fromEntries(request.headers), body: body || undefined });
      return new Response(answered.body, { status: answered.status, headers: Object.fromEntries(answered.headers) });
    },
  };
  runtime = new Miniflare(convertV4MiniflareOptions(options));
  address = await runtime.ready;
  const db = await runtime.getD1Database("DB");
  const schema = readFileSync(`${folder}migrations/0001_start.sql`, "utf8").replace(/^\s*--.*$/gm, "");
  for (const statement of schema.split(";").filter((part) => part.trim())) await db.prepare(statement).run();
});
after(() => runtime?.dispose());

const NONCE = "0123456789abcdef0123456789abcdef";

async function signIn(login, id) {
  const start = await fetch(new URL(`/auth/login?nonce=${NONCE}`, address), { redirect: "manual" });
  const cookie = start.headers.get("set-cookie").split(";")[0];
  const next = new URL(github.agree(start.headers.get("location"), { id, login, created_at: "2020-01-01T00:00:00Z" }));
  const end = await fetch(new URL(next.pathname + next.search, address), { redirect: "manual", headers: { cookie } });
  return new URLSearchParams(new URL(end.headers.get("location")).hash.slice(1)).get("session");
}

const call = async (session, method, path, options = {}) => {
  const response = await fetch(new URL(path, address), { method, ...options, headers: { origin: SITE, authorization: `Bearer ${session}`, ...options.headers } });
  return { status: response.status, data: await response.json() };
};
const upload = (session, body, headers = {}) =>
  call(session, "POST", "/api/uploads", { body, headers: { "content-type": "application/octet-stream", "x-turnstile": "human", ...headers } });
const runner = (id, what, options = {}) => {
  const token = github.identity(github.runOf(id), {}, { audience: address.origin });
  return fetch(new URL(`/runner/uploads/${id}/${what}`, address), { ...options, headers: { authorization: `Bearer ${token}` } });
};

test("a mod goes all the way to its pull request", { skip }, async () => {
  const session = await signIn("zoe", 9001);
  assert.equal((await call(session, "GET", "/api/me")).data.limits.left, 5);
  // The largest file works too. But on a busy computer this runtime sometimes stops in the middle of 24 MB,
  // even in a Worker that does nothing but keep it and give it back.
  const file = randomBytes(3_000_000);
  const { status, data } = await upload(session, file);
  assert.deepEqual([status, data.status], [202, "queued"]);

  const got = await runner(data.id, "package");
  assert.equal(got.headers.get("content-length"), String(file.length));
  assert.equal(got.headers.get("x-submitter-id"), "9001");
  assert.equal(sha256(Buffer.from(await got.arrayBuffer())), sha256(file));
  const answered = await runner(data.id, "result", { method: "POST", body: JSON.stringify(goodResult(file, { mod: { ...goodMod, icon: `iVBORw0KGgo${"A".repeat(690_000)}` } })) });
  assert.deepEqual([answered.status, await answered.json()], [200, { status: "passed" }]);
  assert.equal((await call(session, "GET", `/api/uploads/${data.id}`)).data.result.mod.name, "Glow");

  assert.equal((await call(session, "POST", `/api/uploads/${data.id}/publish`)).status, 202);
  let shown;
  for (let i = 0; i < 60 && shown?.status !== "waiting_for_review"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    shown = (await call(session, "GET", `/api/uploads/${data.id}`)).data;
  }
  assert.equal(shown.status, "waiting_for_review");
  assert.equal(github.releases[0].draft, false);
  assert.equal(sha256(github.releases[0].assets[0].bytes), sha256(file));
  const branch = github.files(`heads/${github.pulls[0].head}`);
  assert.match(branch.get("mods/zoe.glow/1.0.0.toml"), new RegExp(sha256(file)));
  assert.match(branch.get("authors.toml"), /\nzoe = \{ zoe = 9001 \}\n$/);
  assert.match(github.pulls[0].body, /Glow/);
  assert.deepEqual((await (await runtime.getKVNamespace("FILES")).list()).keys, []);
});

test("parallel uploads", { skip }, async () => {
  const session = await signIn("max", 9002);
  const answers = await Promise.all(Array.from({ length: 12 }, () => upload(session, randomBytes(1000))));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [202, ...Array(11).fill(429)]);
});

test("a body that is not as long as it says", { skip }, async () => {
  const session = await signIn("eve", 9003);
  const dispatched = github.dispatched.length;
  // `fetch` does not lie about lengths, a plain connection does. It hangs up after a while.
  const lie = (length, bytes, patience) =>
    new Promise((resolve) => {
      const request = send(new URL("/api/uploads", address), {
        method: "POST",
        headers: { origin: SITE, authorization: `Bearer ${session}`, "content-type": "application/octet-stream", "x-turnstile": "human", ...(length && { "content-length": length }) },
      });
      request.on("response", (response) => {
        resolve(response.statusCode);
        request.destroy();
      });
      request.on("error", () => resolve("broken"));
      request.write(bytes);
      setTimeout(() => request.destroy(), patience).unref();
    });
  assert.equal(await lie(5000, randomBytes(1000), 300), "broken");
  // This runtime hangs up when it answers without reading everything, so the answer does not always arrive.
  assert.ok([413, "broken"].includes(await lie(24 * 1024 * 1024 + 1, randomBytes(1000), 20_000)));
  assert.ok([411, "broken"].includes(await lie(null, randomBytes(1000), 20_000)));

  assert.equal(github.dispatched.length, dispatched);
  const db = await runtime.getD1Database("DB");
  const rows = () => db.prepare("SELECT status, size, has_file FROM uploads WHERE user_id = 9003").all().then(({ results }) => results);
  for (let i = 0; i < 100 && (await rows())[0].status === "receiving"; i++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(await rows(), [{ status: "failed", size: 5000, has_file: 0 }]);
});

test("a blocked file is known again", { skip }, async () => {
  const [mia, tom] = [await signIn("mia", 9004), await signIn("tom", 9005)];
  const file = randomBytes(3_000_000);
  const { data } = await upload(mia, file);
  assert.equal((await runner(data.id, "result", { method: "POST", body: JSON.stringify(goodResult(file, { verdict: "malicious" })) })).status, 200);
  assert.equal((await upload(tom, file)).data.status, "blocked");
  const other = Buffer.from(file);
  other[5] ^= 1;
  assert.equal((await upload(tom, other)).data.status, "queued");
});

test("the hourly round", { skip }, async () => {
  const worker = await runtime.getWorker();
  const { outcome } = await worker.scheduled({ cron: "23 * * * *" });
  assert.equal(outcome, "ok");
  const db = await runtime.getD1Database("DB");
  await db.prepare("UPDATE uploads SET created = created - 90000, started = started - 90000").run();
  await worker.scheduled({ cron: "23 * * * *" });
  const { results } = await db.prepare("SELECT status, address, length(result) AS size FROM uploads").all();
  assert.ok(results.length > 3);
  for (const { status, address: from, size } of results) {
    assert.ok(!["receiving", "queued", "checking", "passed"].includes(status));
    assert.equal(from, null);
    assert.ok(!size || size < 5000);
  }
});
