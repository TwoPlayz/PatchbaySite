import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { now } from "../src/settings.js";
import { SITE, goodResult, sha256, world } from "./fakes.mjs";

const LARGEST = 24 * 1024 * 1024;
const nothingHappened = (w) => {
  assert.equal(w.env.FILES.files.size, 0);
  assert.equal(w.github.dispatched.length, 0);
};

test("from the file to the result", async () => {
  const w = world();
  const zoe = await w.signIn("zoe", { id: 9001 });
  const file = randomBytes(200_000);
  const sent = await w.send(zoe, file);
  assert.equal(sent.status, 202);
  const { id } = sent.data;
  assert.deepEqual(sent.data, { id, status: "queued" });
  assert.equal(w.env.FILES.files.get(`file:${id}`).expirationTtl, 86400);
  assert.deepEqual((await w.call(zoe, "GET", `/api/uploads/${id}`)).data, { id, status: "queued", created: "2026-12-22T12:00:00Z" });

  // Everybody can read what a run is given, so there is nothing in it but the number.
  const [{ ref, inputs }] = w.github.dispatched;
  assert.equal(ref, "main");
  assert.deepEqual(inputs, { upload: id });
  const got = await w.runner(id, "package");
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("x-submitter-id"), "9001");
  assert.equal(got.headers.get("x-submitter-login"), "zoe");
  assert.equal(sha256(Buffer.from(await got.arrayBuffer())), sha256(file));
  assert.equal((await w.call(zoe, "GET", `/api/uploads/${id}`)).data.status, "checking");

  assert.equal((await w.check(id)).status, 200);
  const { data } = await w.call(zoe, "GET", `/api/uploads/${id}`);
  assert.deepEqual(data, { id, status: "passed", created: "2026-12-22T12:00:00Z", file_name: "zoe.glow-1.0.0.patchbay", result: goodResult(file) });
  const { uploads } = (await w.call(zoe, "GET", "/api/uploads")).data;
  assert.deepEqual(uploads, [{ id, status: "passed", created: "2026-12-22T12:00:00Z", file_name: "zoe.glow-1.0.0.patchbay" }]);
});

test("the list has the newest 20", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  for (let i = 0; i < 25; i++) {
    w.env.DB.rows("INSERT INTO uploads (id, user_id, login, created, started, status, size) VALUES (?, ?, 'zoe', ?, ?, 'needs_fix', 1)", `${i}`.padStart(32, "0"), zoe.id, now() + i, now() + i);
  }
  const { uploads } = (await w.call(zoe, "GET", "/api/uploads")).data;
  assert.equal(uploads.length, 20);
  assert.equal(uploads[0].id, "24".padStart(32, "0"));
});

test("only the site gets answers, also if something goes wrong", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  for (const origin of ["https://evil.example", "https://twoplayz.github.io.evil.example", "http://twoplayz.github.io", "null", ""]) {
    for (const [method, path] of [["GET", "/api/me"], ["OPTIONS", "/api/uploads"], ["POST", "/api/uploads"]]) {
      const { status, headers, data } = await w.call(zoe, method, path, { headers: { origin } });
      assert.equal(status, 403);
      assert.equal(data.error.code, "wrong_origin");
      assert.equal(headers.get("access-control-allow-origin"), null);
    }
  }
  const without = await w.fetch("/api/me", { headers: { authorization: `Bearer ${zoe.session}` } });
  assert.equal(without.status, 403);

  const asked = await w.fetch("/api/uploads", { method: "OPTIONS", headers: { origin: SITE } });
  assert.equal(asked.status, 204);
  assert.equal(asked.headers.get("access-control-allow-origin"), SITE);
  assert.equal(asked.headers.get("access-control-allow-credentials"), null);
  for (const [who, method, path, status] of [
    [zoe, "GET", "/api/me", 200],
    [null, "GET", "/api/me", 401],
    [zoe, "GET", "/api/nothing", 404],
    [zoe, "PUT", "/api/me", 404],
    [zoe, "GET", `/api/uploads/${"0".repeat(32)}`, 404],
  ]) {
    const answered = await w.call(who, method, path);
    assert.equal(answered.status, status);
    assert.equal(answered.headers.get("access-control-allow-origin"), SITE);
  }
});

test("every answer has the headers that keep it safe", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  const answers = [zoe.start, zoe.end, await w.fetch("/"), await w.fetch("/favicon.ico"), await w.fetch("/runner/uploads/x/package")];
  answers.push(await w.fetch("/api/me", { headers: { origin: SITE } }), await w.fetch("/api/me", { method: "OPTIONS", headers: { origin: SITE } }));
  for (const { headers } of answers) {
    assert.equal(headers.get("cache-control"), "no-store");
    assert.equal(headers.get("x-content-type-options"), "nosniff");
    assert.equal(headers.get("referrer-policy"), "no-referrer");
    assert.match(headers.get("content-security-policy"), /default-src 'none'/);
  }
});

test("sizes that are wrong, missing or a lie", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  const refused = async (length, bytes, status, code) => {
    const answered = await w.send(zoe, bytes, { "content-length": length });
    assert.equal(answered.status, status, code);
    assert.equal(answered.data.error.code, code);
    nothingHappened(w);
  };
  await refused(String(LARGEST + 1), randomBytes(10), 413, "too_large");
  await refused("999999999999999999999", randomBytes(10), 400, "empty");
  await refused("-5", randomBytes(10), 400, "empty");
  await refused("1e3", randomBytes(1000), 400, "empty");
  await refused("0", randomBytes(10), 400, "empty");
  const { status, data } = await w.call(zoe, "POST", "/api/uploads", {
    body: new ReadableStream({ start: (c) => (c.enqueue(new Uint8Array(10)), c.close()) }),
    headers: { "content-type": "application/octet-stream", "x-turnstile": "human" },
  });
  assert.deepEqual([status, data.error.code], [411, "no_length"]);
  assert.equal(w.env.DB.rows("SELECT count(*) AS count FROM uploads")[0].count, 0);

  // Longer and shorter than it says. That is found while the file flows.
  await refused("10", randomBytes(LARGEST), 400, "upload_broken");
  await refused("1000", randomBytes(999), 400, "upload_broken");
  assert.deepEqual(w.env.DB.rows("SELECT status FROM uploads").map((row) => row.status), ["failed", "failed"]);
  // And they are no reason to let the account wait.
  assert.equal((await w.send(zoe, randomBytes(LARGEST))).status, 202);
});

test("only a file as octet-stream", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  for (const type of ["text/html", "multipart/form-data; boundary=x", "application/octet-stream, text/html"]) {
    assert.equal((await w.send(zoe, undefined, { "content-type": type })).status, 415);
  }
  nothingHappened(w);
});

test("without an answer from Turnstile, or with a wrong one", async (t) => {
  const answers = {
    "a bot": { success: false },
    "from another page": { success: true, hostname: "evil.example", action: "upload" },
    "for another form": { success: true, hostname: "twoplayz.github.io", action: "sign-in" },
    "with the keys for tests": { success: true },
    nothing: null,
    "Cloudflare is down": "down",
  };
  for (const [name, says] of Object.entries(answers)) {
    await t.test(name, async () => {
      const w = world();
      const zoe = await w.signIn("zoe");
      w.github.turnstile = () => says;
      const { status, data } = await w.send(zoe);
      assert.deepEqual([status, data.error.code], [403, "not_human"]);
      nothingHappened(w);
      assert.deepEqual((await w.call(zoe, "GET", "/api/uploads")).data, { uploads: [] });
    });
  }
  await t.test("missing or far too long", async () => {
    const w = world();
    const zoe = await w.signIn("zoe");
    for (const proof of ["", "a".repeat(2049)]) assert.equal((await w.send(zoe, undefined, { "x-turnstile": proof })).data.error.code, "not_human");
    assert.equal((await w.call(zoe, "GET", "/api/me")).data.limits.left, 5);
  });
});

test("uploads of somebody else are not there", async () => {
  const w = world();
  const [zoe, eve] = [await w.signIn("zoe"), await w.signIn("eve")];
  const id = await w.passed(zoe);
  for (const [method, path] of [["GET", ""], ["POST", "/publish"], ["DELETE", ""]]) {
    const { status, data } = await w.call(eve, method, `/api/uploads/${id}${path}`);
    assert.deepEqual([status, data.error.code], [404, "not_found"]);
  }
  await w.rest();
  assert.equal(w.row(id).status, "passed");
  assert.deepEqual((await w.call(eve, "GET", "/api/uploads")).data.uploads, []);
  for (const strange of [`${id}'--`, `${id}/../x`, id.toUpperCase().replace(/^./, "G"), "%00", "../me"]) {
    assert.equal((await w.call(eve, "GET", `/api/uploads/${encodeURIComponent(strange)}`)).status, 404);
  }
});

test("forgetting", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  const id = await w.passed(zoe);
  assert.equal((await w.call(zoe, "DELETE", `/api/uploads/${id}`)).status, 200);
  assert.equal(w.env.FILES.files.size, 0);
  assert.equal((await w.call(zoe, "GET", `/api/uploads/${id}`)).status, 404);
  assert.equal((await w.call(zoe, "DELETE", `/api/uploads/${id}`)).status, 404);
  assert.equal((await w.publish(zoe, id)).status, 404);

  const other = await w.passed(zoe);
  assert.equal((await w.publish(zoe, other)).status, 202);
  const { status, data } = await w.call(zoe, "DELETE", `/api/uploads/${other}`);
  assert.deepEqual([status, data.error.code], [409, "published"]);
});

test("a check that never answers has failed after 20 minutes", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  const { data } = await w.send(zoe);
  w.wait(20 * 60 - 1);
  assert.equal((await w.call(zoe, "GET", `/api/uploads/${data.id}`)).data.status, "queued");
  w.wait(1);
  const { status, message } = (await w.call(zoe, "GET", `/api/uploads/${data.id}`)).data;
  assert.equal(status, "failed");
  assert.match(message, /not the fault of your mod/);
  assert.equal(w.env.FILES.files.size, 0);
  // It comes too late now.
  assert.equal((await w.check(data.id, {}, Buffer.alloc(9))).status, 409);
  // Nobody has to look for it to happen, and the account can go on.
  const { data: next } = await w.send(zoe);
  w.wait(20 * 60);
  await w.round();
  assert.equal(w.row(next.id).status, "failed");
});

test("a file that nobody publishes is gone after a day, and the preview with it", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  const id = await w.passed(zoe, { icon: "iVBORw0KGgoAAAA=" });
  const broken = await w.passed(zoe, {}, { verdict: "needs_fix", mod: null });
  w.wait(23 * 3600);
  const back = await w.signIn("zoe");
  assert.equal((await w.publish(back, id)).data.error.code, "not_passed");
  assert.equal((await w.call(back, "GET", `/api/uploads/${id}`)).data.status, "failed");
  assert.equal(w.env.FILES.files.size, 0);
  w.wait(2 * 3600);
  await w.round();
  const { mod } = JSON.parse(w.row(id).result);
  assert.deepEqual([mod.name, mod.icon, mod.readme], ["Glow", null, ""]);
  assert.equal(w.row(broken).status, "needs_fix");
  w.wait(30 * 24 * 3600);
  await w.round();
  assert.equal(w.env.DB.rows("SELECT count(*) AS count FROM uploads")[0].count, 0);
});

test("a check that cannot be started, and a store that is full", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  w.github.fail = (what) => (what === "dispatch" ? "before" : undefined);
  const { status, data } = await w.send(zoe);
  assert.deepEqual([status, data.error.code], [503, "check_unavailable"]);
  nothingHappened(w);
  w.github.fail = () => undefined;
  w.env.FILES.isBroken = true;
  assert.equal((await w.send(zoe)).data.error.code, "upload_broken");
  w.env.FILES.isBroken = false;
  assert.equal((await w.send(zoe)).status, 202);
});

test("a file that was blocked is refused at once, from everybody", async () => {
  const w = world();
  const [eve, kim] = [await w.signIn("eve"), await w.signIn("kim")];
  const harm = randomBytes(5000);
  const { data } = await w.send(eve, harm);
  await w.check(data.id, { verdict: "malicious" });
  assert.equal(w.env.FILES.files.size, 0);

  const again = await w.send(kim, harm);
  assert.deepEqual([again.status, again.data.status], [202, "blocked"]);
  assert.equal(w.github.dispatched.length, 1);
  assert.equal(w.env.FILES.files.size, 0);
  assert.equal(w.env.DB.rows("SELECT count(*) AS count FROM blocked")[0].count, 2);
  // One that is only as long is another file.
  assert.equal((await w.send(kim, randomBytes(5000))).data.status, "queued");
});

test("the server is not set up yet", async () => {
  const w = world({ settings: { GITHUB_APP_KEY: undefined } });
  const { status, headers, data } = await w.call(null, "GET", "/api/me");
  assert.deepEqual([status, data.error.code, headers.get("access-control-allow-origin")], [503, "not_ready", SITE]);
  assert.equal((await w.fetch("/auth/login?nonce=0123456789abcdef")).status, 503);
  await w.round();
});

test("logs and errors keep secrets", async () => {
  const w = world();
  const zoe = await w.signIn("zoe", { address: "203.0.113.77" });
  const { data } = await w.send(zoe, Buffer.from("the contents of the file"));
  w.env.DB.prepare = () => {
    throw new Error("D1_ERROR: no such table, near secret-in-an-error");
  };
  const token = w.github.identity(w.github.runOf(data.id));
  assert.equal((await w.runner(data.id, "package", { token })).status, 500);
  const { status, data: broken } = await w.call(zoe, "GET", "/api/uploads");
  assert.equal(status, 500);
  assert.deepEqual(broken, { error: { code: "internal", message: "Something broke on our side. Please try it again in a moment." } });
  const logs = w.logs.join("\n");
  assert.match(logs, /"event":"broken"/);
  for (const secret of [zoe.session, token, token.split(".")[2], "203.0.113", "contents of the file", "secret-in-an-error", "client-secret", "human"]) {
    assert.ok(!logs.includes(secret), secret);
  }
  assert.ok(data.id);
});

test("a session is no token for the check, and the other way round", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  const { data } = await w.send(zoe);
  const session = w.github.identity(w.github.runOf(data.id));
  assert.equal((await w.call({ ...zoe, session }, "GET", "/api/me")).status, 401);
  assert.equal((await w.runner(data.id, "package", { token: zoe.session })).status, 401);
});
