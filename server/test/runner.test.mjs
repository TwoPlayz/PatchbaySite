import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, randomBytes } from "node:crypto";
import { mock, test } from "node:test";
import { forgetKeys } from "../src/actions.js";
import { readResult } from "../src/result.js";
import { goodMod, goodResult, world } from "./fakes.mjs";

const send = (w, id, token, body) =>
  w.runner(id, "result", { token, method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

/** An upload that waits for its check, and a try of both calls with some token. */
async function waiting() {
  const w = world();
  const file = randomBytes(100);
  const { id } = (await w.send(await w.signIn("zoe"), file)).data;
  const run = w.github.runOf(id);
  const status = async (token) => {
    const got = await w.runner(id, "package", { token });
    const answered = await send(w, id, token, goodResult(file));
    return [got.status, answered.status];
  };
  return { w, id, status, me: (...how) => w.github.identity(run, ...how) };
}

test("only our workflow on main can answer", async () => {
  const { w, id, status, me } = await waiting();
  const ours = "TwoPlayz/PatchbaySite";
  const file = ".github/workflows/check-upload.yml";
  for (const [what, change] of [
    ["another repository", { repository: "eve/PatchbaySite", workflow_ref: `eve/PatchbaySite/${file}@refs/heads/main` }],
    ["only the name of another repository", { repository: "eve/PatchbaySite" }],
    ["the workflow of another repository", { workflow_ref: `eve/PatchbaySite/${file}@refs/heads/main` }],
    ["somebody who took over our name", { repository_owner_id: "666" }],
    ["another branch", { ref: "refs/heads/evil", workflow_ref: `${ours}/${file}@refs/heads/evil` }],
    ["a tag that is called main", { ref: "refs/tags/main", workflow_ref: `${ours}/${file}@refs/tags/main` }],
    ["a pull request", { ref: "refs/pull/5/merge", event_name: "pull_request" }],
    ["another workflow", { workflow_ref: `${ours}/.github/workflows/site.yml@refs/heads/main` }],
    ["another event", { event_name: "push" }],
    ["a computer of somebody", { runner_environment: "self-hosted" }],
    ["another issuer", { iss: "https://token.actions.example.com" }],
    ["another server", { aud: "https://evil.example" }],
    ["the usual audience", { aud: "https://github.com/TwoPlayz" }],
    ["several audiences", { aud: ["https://uploads.test"] }],
    ["expired", { exp: Date.now() / 1000 }],
    ["without an end", { exp: undefined }],
    ["not good yet", { nbf: Date.now() / 1000 + 120 }],
    ["no run", { run_id: undefined }],
    ["a strange run", { run_id: "1e3" }],
  ]) {
    assert.deepEqual(await status(me(change)), [401, 401], what);
  }
  assert.equal(w.row(id).status, "queued");
  assert.deepEqual(await status(me()), [200, 200]);
});

test("only GitHub's signature counts", async () => {
  const { w, id, status, me } = await waiting();
  const [header, claims, signature] = me().split(".");
  const part = (data) => Buffer.from(JSON.stringify(data)).toString("base64url");
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const none = part({ alg: "none", typ: "JWT", kid: "key-1" });
  const shared = part({ alg: "HS256", typ: "JWT", kid: "key-1" });
  const flipped = (signature[0] === "A" ? "B" : "A") + signature.slice(1);
  const changed = part({ ...JSON.parse(Buffer.from(claims, "base64url")), run_id: "7" });
  for (const wrong of [
    me({}, { key: other.privateKey }),
    me({}, { header: { kid: "key-2" } }),
    me({}, { header: { kid: undefined } }),
    me({}, { header: { alg: "none" } }),
    me({}, { key: other.privateKey, header: { jwk: other.publicKey.export({ format: "jwk" }) } }),
    `${none}.${claims}.`,
    `${none}.${claims}.${signature}`,
    `${shared}.${claims}.${createHmac("sha256", "key").update(`${shared}.${claims}`).digest("base64url")}`,
    `${header}.${changed}.${signature}`,
    `${header}.${claims}.${flipped}`,
    `${header}.${claims}`,
    `${header}.${claims}.${signature}.x`,
    `${part(null)}.${part(null)}.${signature}`,
    "x.y.z",
    "",
    "a".repeat(9000),
  ]) {
    assert.deepEqual(await status(wrong), [401, 401], wrong.slice(0, 60));
  }
  assert.equal((await w.fetch(`/runner/uploads/${id}/package`)).status, 401);
  assert.equal(w.row(id).status, "queued");
});

test("a run can only answer for its own upload", async () => {
  const w = world();
  const [zoe, eve] = [await w.signIn("zoe"), await w.signIn("eve")];
  const file = randomBytes(100);
  const mine = (await w.send(zoe, file)).data.id;
  const other = (await w.send(eve)).data.id;
  // The second one was started by hand.
  for (const run of [w.github.runOf(other), 4711]) {
    const token = w.github.identity(run);
    assert.equal((await w.runner(mine, "package", { token })).status, 404);
    assert.equal((await send(w, mine, token, goodResult(file))).status, 403);
    assert.equal((await send(w, "0".repeat(32), token, goodResult(file))).status, 403);
  }
  assert.deepEqual([w.row(mine).status, w.row(other).status], ["queued", "queued"]);
  assert.equal((await w.check(mine)).status, 200);
});

test("GitHub does not say which run it started", async () => {
  const w = world();
  mock.method(globalThis, "fetch", async (address, options) => {
    const answered = await w.github.fetch(address, options);
    return String(address).endsWith("/dispatches") ? new Response(null, { status: 204 }) : answered;
  });
  const { status, data } = await w.send(await w.signIn("zoe"));
  assert.deepEqual([status, data.error.code], [503, "check_unavailable"]);
  const [{ inputs, run }] = w.github.dispatched;
  assert.equal(w.row(inputs.upload).status, "failed");
  assert.equal(w.env.FILES.files.size, 0);
  assert.equal((await send(w, inputs.upload, w.github.identity(run), { format: 1, verdict: "passed" })).status, 403);
});

test("GitHub's keys", async () => {
  const { w, id, status, me } = await waiting();
  // Strangers cannot make us ask GitHub all the time.
  for (let i = 0; i < 20; i++) {
    await status("x.y.z");
    await status(me({ repository: "eve/x" }));
  }
  assert.equal(w.github.askedForKeys, 0);
  for (let i = 0; i < 20; i++) await status(me({}, { header: { kid: `unknown-${i}` } }));
  assert.equal(w.github.askedForKeys, 1);

  // A new key is found, after a moment.
  w.github.actionsKey = "key-2";
  assert.equal((await w.runner(id, "package")).status, 401);
  w.wait(61);
  assert.equal((await w.runner(id, "package")).status, 200);
  assert.equal(w.github.askedForKeys, 2);

  // If GitHub does not answer, the known one still counts for a while. After that the check tries again.
  w.github.fail = (what) => what === "keys";
  assert.equal((await w.runner(id, "package")).status, 200);
  forgetKeys();
  assert.equal((await w.runner(id, "package")).status, 503);
  w.github.fail = () => undefined;
  assert.equal((await w.check(id)).status, 200);
});

test("an answer after the time is over", async () => {
  const { w, id, status, me } = await waiting();
  w.wait(20 * 60 - 1);
  assert.equal((await w.runner(id, "package")).status, 200);
  w.wait(1);
  assert.deepEqual(await status(me()), [404, 409]);
});

test("a result is taken once, also if two come at the same time", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  const { data } = await w.send(zoe);
  const answers = await Promise.all([
    w.check(data.id, { verdict: "malicious" }),
    ...Array.from({ length: 5 }, () => w.check(data.id)),
  ]);
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409, 409, 409, 409, 409]);
  const { status } = w.row(data.id);
  const { count } = w.env.DB.rows("SELECT count(*) AS count FROM blocked")[0];
  assert.equal(count, status === "blocked" ? 1 : 0);
  assert.equal((await w.check(data.id, { verdict: "malicious" }, Buffer.from("x"))).status, 409);
  assert.equal(w.row(data.id).status, status);
});

test("the verdicts", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  for (const [verdict, status, keeps] of [
    ["passed", "passed", 1],
    ["needs_fix", "needs_fix", 0],
    ["malicious", "blocked", 0],
    ["failed", "failed", 0],
  ]) {
    w.env.FILES.files.clear();
    const { data } = await w.send(zoe);
    assert.deepEqual(await (await w.check(data.id, { verdict })).json(), { status });
    assert.equal(w.env.FILES.files.size, keeps);
    assert.equal(w.row(data.id).has_file, keeps);
  }
});

test("a file that was blocked while its check ran", async () => {
  const w = world();
  const [zoe, eve] = [await w.signIn("zoe"), await w.signIn("eve")];
  const file = randomBytes(100);
  const [hers, mine] = [(await w.send(eve, file)).data.id, (await w.send(zoe, file)).data.id];
  await w.check(hers, { verdict: "malicious" });
  assert.deepEqual(await (await w.check(mine)).json(), { status: "blocked" });
  assert.equal(w.row(mine).has_file, 0);
});

test("a result that makes no sense counts as failed", async () => {
  const file = randomBytes(100);
  for (const wrong of [
    "",
    "nonsense",
    "null",
    "[]",
    { format: 1, verdict: "failed" },
    goodResult(file, { format: 2 }),
    goodResult(file, { verdict: "published" }),
    goodResult(file, { verdict: "__proto__" }),
    goodResult(file, { sha256: "abc" }),
    goodResult(file, { sha256: goodResult(file).sha256.toUpperCase() }),
    goodResult(file, { size: 99 }),
    goodResult(file, { size: "100" }),
    goodResult(file, { mod: null }),
    goodResult(file, { mod: { ...goodMod, id: "zoe" } }),
    goodResult(file, { mod: { ...goodMod, id: "zoe.glow\n" } }),
    goodResult(file, { mod: { ...goodMod, id: "../../x.y" } }),
    goodResult(file, { mod: { ...goodMod, id: ["zoe.glow"] } }),
    goodResult(file, { mod: { ...goodMod, version: "1.0" } }),
    goodResult(file, { mod: { ...goodMod, version: "1.0.0+build" } }),
    goodResult(file, { mod: { ...goodMod, version: "1.0.0/../../2.0.0" } }),
    goodResult(file, { mod: { ...goodMod, version: "1.0.0-01" } }),
  ]) {
    const w = world();
    const { data } = await w.send(await w.signIn("zoe"), file);
    const answered = await send(w, data.id, undefined, wrong);
    assert.deepEqual([answered.status, (await answered.json()).status], [200, "failed"], JSON.stringify(wrong));
    assert.equal(w.row(data.id).result, null);
  }
});

test("only what the contract describes is kept of a result", () => {
  const file = Buffer.from("x");
  const given = goodResult(file, {
    evil: 1,
    attention: ["a", 5, { toString: "x" }, "b".repeat(5000)],
    problems: [{ code: "PB4001", severity: "fatal", title: 1, message: "m", notes: "no list", extra: 1 }, null, 7],
    mod: {
      ...goodMod,
      extra: 1,
      authors: Array(100).fill("a"),
      side: "server",
      website: "javascript:alert(1)",
      icon: "PHN2Zz48c2NyaXB0Pg==",
      name: "\ud800 half",
    },
  });
  const result = readResult(JSON.stringify(given), 1);
  assert.deepEqual(Object.keys(result), ["format", "verdict", "sha256", "size", "mod", "new_author", "attention", "problems"]);
  assert.deepEqual(Object.keys(result.mod).sort(), Object.keys(goodMod).sort());
  assert.equal(result.mod.authors.length, 16);
  assert.deepEqual([result.mod.side, result.mod.website, result.mod.icon, result.mod.name], ["client", null, null, "\ufffd half"]);
  assert.deepEqual(result.attention.map((line) => line.length), [1, 1000]);
  assert.deepEqual(result.problems[0], { code: "PB4001", severity: "error", title: "", message: "m", notes: [], help: [] });
  assert.equal(result.problems.length, 3);
});

test("the largest result the check can make fits, a larger one is refused", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  const { data } = await w.send(zoe);
  const icon = `iVBORw0KGgo${"A".repeat(699_052 - 11)}`;
  const problems = Array(50).fill({ code: "PB4001", severity: "warning", title: "t".repeat(200), message: "m".repeat(1500), notes: [], help: [] });
  assert.equal((await w.check(data.id, { mod: { ...goodMod, icon, readme: "r".repeat(65536) }, problems })).status, 200);
  const shown = (await w.call(zoe, "GET", `/api/uploads/${data.id}`)).data.result;
  assert.equal(shown.mod.icon, icon);
  assert.equal(shown.problems.length, 50);

  const { data: next } = await w.send(zoe);
  // A stream has no `Content-Length` to look at.
  for (const body of ["x".repeat(1_500_001), new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(100_000).fill(32)) })]) {
    const answered = await w.runner(next.id, "result", { method: "POST", body });
    assert.equal(answered.status, 413);
  }
  assert.equal(w.row(next.id).status, "queued");
});
