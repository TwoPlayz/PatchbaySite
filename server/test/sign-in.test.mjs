import assert from "node:assert/strict";
import { test } from "node:test";
import { seal } from "../src/crypto.js";
import { now } from "../src/settings.js";
import { SITE, world } from "./fakes.mjs";

const PAGE = `${SITE}/PatchbaySite/publish.html`;
const NONCE = "0123456789abcdef0123456789abcdef";
const answerOf = (response) => {
  const url = new URL(response.headers.get("location"));
  assert.equal(url.origin + url.pathname, PAGE);
  assert.equal(url.search, "");
  return Object.fromEntries(new URLSearchParams(url.hash.slice(1)));
};

test("somebody signs in", async () => {
  const w = world();
  const zoe = await w.signIn("zoe", { id: 9001 });
  assert.equal(zoe.answer.get("nonce"), NONCE);
  const asked = new URL(zoe.start.headers.get("location")).searchParams;
  assert.deepEqual([...asked.keys()].sort(), ["client_id", "code_challenge", "code_challenge_method", "redirect_uri", "state"]);
  assert.match(zoe.start.headers.get("set-cookie"), /^__Host-[^;]+; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/);
  assert.match(zoe.end.headers.get("set-cookie"), /=; Path=\/; Max-Age=0;/);

  const { status, data } = await w.call(zoe, "GET", "/api/me");
  assert.equal(status, 200);
  assert.deepEqual(data, {
    login: "zoe",
    id: 9001,
    avatar: "https://avatars.githubusercontent.com/u/9001?v=4",
    authors: [],
    limits: { left: 5, resets_in: 0 },
  });
  const kim = await w.signIn("kims-new-name", { id: 501 });
  assert.deepEqual((await w.call(kim, "GET", "/api/me")).data.authors, ["kim"]);
});

test("GitHub's token is taken back at once and is in no answer, log or row", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  await w.rest();
  assert.equal(w.github.revoked.length, 1);
  const [token] = w.github.revoked;
  const everything = [zoe.session, zoe.end.headers.get("location"), ...w.logs, JSON.stringify(w.env.DB.rows("SELECT * FROM sign_ins"))].join();
  assert.ok(!everything.includes(token));
  assert.ok(!Buffer.from(zoe.session.split(".")[0], "base64url").toString().includes(token));
});

test("a state is bound to the browser and works once", async (t) => {
  const w = world();
  const start = async () => {
    const response = await w.fetch(`/auth/login?nonce=${NONCE}`);
    const next = new URL(w.github.agree(response.headers.get("location"), { id: 1, login: "zoe", created_at: "2020-01-01T00:00:00Z" }));
    return { cookie: response.headers.get("set-cookie").split(";")[0], next };
  };
  const finish = (next, cookie) => w.fetch(next.pathname + next.search, { headers: cookie ? { cookie } : {} });

  await t.test("the link of an attacker, without a cookie", async () => {
    const { next } = await start();
    assert.deepEqual(answerOf(await finish(next)), { error: "expired" });
  });
  await t.test("the link of an attacker, with the cookie of the victim", async () => {
    const [attacker, victim] = [await start(), await start()];
    assert.deepEqual(answerOf(await finish(attacker.next, victim.cookie)), { error: "expired", nonce: NONCE });
  });
  await t.test("without a state", async () => {
    const { next, cookie } = await start();
    next.searchParams.delete("state");
    assert.equal(answerOf(await finish(next, cookie)).error, "expired");
  });
  await t.test("a second time", async () => {
    const { next, cookie } = await start();
    assert.ok(answerOf(await finish(next, cookie)).session);
    // Even with a code that is good.
    const again = new URL(w.github.agree(`https://github.com/login/oauth/authorize?${new URLSearchParams({ state: next.searchParams.get("state"), redirect_uri: "https://uploads.test/auth/callback" })}`, { id: 2 }));
    assert.equal(answerOf(await finish(again, cookie)).error, "expired");
  });
  await t.test("twice at the same time", async () => {
    const { next, cookie } = await start();
    const both = (await Promise.all([finish(next, cookie), finish(next, cookie)])).map(answerOf);
    assert.equal(both.filter(({ session }) => session).length, 1);
  });
  await t.test("after ten minutes", async () => {
    const { next, cookie } = await start();
    w.wait(601);
    assert.equal(answerOf(await finish(next, cookie)).error, "expired");
  });
  await t.test("a changed cookie", async () => {
    const { next, cookie } = await start();
    const [name, body, signature] = /^([^=]+)=([^.]+)\.(.+)$/.exec(cookie).slice(1);
    const data = JSON.parse(Buffer.from(body, "base64url"));
    const forged = Buffer.from(JSON.stringify({ ...data, nonce: "f".repeat(32) })).toString("base64url");
    assert.deepEqual(answerOf(await finish(next, `${name}=${forged}.${signature}`)), { error: "expired" });
  });
});

test("saying no, a wrong nonce, and GitHub being down", async () => {
  const w = world();
  const start = await w.fetch(`/auth/login?nonce=${NONCE}`);
  const cookie = start.headers.get("set-cookie").split(";")[0];
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const denied = await w.fetch(`/auth/callback?error=access_denied&state=${state}`, { headers: { cookie } });
  assert.deepEqual(answerOf(denied), { error: "access_denied", nonce: NONCE });

  for (const nonce of ["", "short", "a".repeat(200), "a%0d%0aset-cookie:x=1aaaaaaaaaaa", "%3Cscript%3Ealert(1)%3C/script%3E"]) {
    const response = await w.fetch(`/auth/login?nonce=${nonce}`);
    assert.deepEqual(answerOf(response), { error: "bad_request" });
  }

  const { callback, cookie: other } = await (async () => {
    const response = await w.fetch(`/auth/login?nonce=${NONCE}`);
    const to = new URL(w.github.agree(response.headers.get("location"), { id: "no number", login: "a b", created_at: "" }));
    return { callback: to, cookie: response.headers.get("set-cookie").split(";")[0] };
  })();
  const strange = await w.fetch(callback.pathname + callback.search, { headers: { cookie: other } });
  assert.deepEqual(answerOf(strange), { error: "github_failed", nonce: NONCE });
});

test("20 sign-ins an hour from an address, also at once and over midnight", async () => {
  const w = world();
  // Half an hour before the key of the hashes changes.
  w.wait(11.5 * 3600);
  const start = (address) => w.fetch(`/auth/login?nonce=${NONCE}`, { headers: { "cf-connecting-ip": address } });
  const all = await Promise.all(Array.from({ length: 50 }, () => start("203.0.113.5")));
  const through = all.filter((response) => response.headers.get("location").startsWith("https://github.com/"));
  assert.equal(through.length, 20);
  assert.equal(answerOf(all.find((response) => !through.includes(response))).error, "too_many_sign_ins");
  w.wait(3500);
  assert.equal(answerOf(await start("203.0.113.5")).error, "too_many_sign_ins");
  assert.match((await start("203.0.113.6")).headers.get("location"), /^https:\/\/github/);
  w.wait(101);
  assert.match((await start("203.0.113.5")).headers.get("location"), /^https:\/\/github/);
});

test("a session that was changed, is too old, or was made for something else", async () => {
  const w = world();
  const zoe = await w.signIn("zoe", { id: 9001 });
  const me = async (session) => (await w.call({ ...zoe, session }, "GET", "/api/me")).status;
  assert.equal(await me(zoe.session), 200);
  const [body, signature] = zoe.session.split(".");
  const data = JSON.parse(Buffer.from(body, "base64url"));
  const forge = (change) => Buffer.from(JSON.stringify({ ...data, ...change })).toString("base64url");
  const flipped = (signature[0] === "A" ? "B" : "A") + signature.slice(1);
  for (const wrong of [
    `${forge({ id: 47205311, login: "TwoPlayz" })}.${signature}`,
    `${forge({ until: data.until + 9999 })}.${signature}`,
    `${body}.${flipped}`,
    `${body}.`,
    body,
    `.${signature}`,
    `${zoe.session}.x`,
    "",
    "null",
    "a".repeat(5000),
    await seal(w.env, "runner", data),
    await seal(w.env, "sign-in", data),
    await seal({ SIGNING_KEY: "another key" }, "session", data),
    await seal(w.env, "session", { ...data, until: now() }),
    await seal(w.env, "session", { ...data, until: undefined }),
  ]) {
    assert.equal(await me(wrong), 401, wrong.slice(0, 80));
  }
  assert.equal((await w.call(null, "GET", "/api/me")).data.error.code, "signed_out");
  w.wait(2 * 3600 - 1);
  assert.equal(await me(zoe.session), 200);
  w.wait(1);
  assert.equal(await me(zoe.session), 401);
});
