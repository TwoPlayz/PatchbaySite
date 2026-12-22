import assert from "node:assert/strict";
import { test } from "node:test";
import { network } from "../src/address.js";
import { world } from "./fakes.mjs";

const codes = (answers) => {
  const counts = {};
  for (const { status, data } of answers) {
    const key = data.error?.code ?? status;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
};

/** Uploads one after the other, each with a check that ends at once. */
async function sendMany(w, who, count) {
  const answers = [];
  for (let i = 0; i < count; i++) {
    const answer = await w.send(who);
    answers.push(answer);
    if (answer.status === 202) await w.check(answer.data.id, { verdict: "needs_fix" });
  }
  return answers;
}

test("an account has one check at a time, however many files it sends at once", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  const answers = await Promise.all(Array.from({ length: 40 }, () => w.send(zoe)));
  assert.deepEqual(codes(answers), { 202: 1, check_running: 39 });
  assert.equal(w.github.dispatched.length, 1);
  assert.equal(w.env.FILES.files.size, 1);
  const refused = answers.find(({ status }) => status === 429);
  assert.equal(refused.data.error.retry_after, 30);
  assert.equal(refused.headers.get("retry-after"), "30");
});

test("5 uploads an hour and 15 a day for an account", async () => {
  const w = world();
  const day = [];
  for (let hour = 0; hour < 4; hour++) {
    // From another address each time, so that only the account counts.
    const answers = await sendMany(w, await w.signIn("zoe", { address: `198.51.100.${hour}` }), 6);
    day.push(codes(answers));
    if (hour === 0) assert.equal(answers[5].data.error.retry_after, 3600);
    w.wait(3600);
  }
  assert.deepEqual(day, [
    { 202: 5, account_limit: 1 },
    { 202: 5, account_limit: 1 },
    { 202: 5, account_limit: 1 },
    { account_limit: 6 },
  ]);
  const me = await w.call(await w.signIn("zoe"), "GET", "/api/me");
  // The first five were four hours ago.
  assert.deepEqual(me.data.limits, { left: 0, resets_in: 20 * 3600 });
  w.wait(20 * 3600 - 1);
  const zoe = await w.signIn("zoe");
  assert.deepEqual(codes(await sendMany(w, zoe, 1)), { account_limit: 1 });
  w.wait(1);
  assert.deepEqual(codes(await sendMany(w, zoe, 1)), { 202: 1 });
});

test("what is left", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  const limits = async () => (await w.call(zoe, "GET", "/api/me")).data.limits;
  await sendMany(w, zoe, 2);
  w.wait(600);
  assert.deepEqual(await limits(), { left: 3, resets_in: 3000 });
  await sendMany(w, zoe, 3);
  assert.deepEqual(await limits(), { left: 0, resets_in: 3000 });
  w.wait(3000);
  assert.deepEqual(await limits(), { left: 2, resets_in: 600 });
});

test("forgetting an upload gives no new one", async () => {
  const w = world();
  const zoe = await w.signIn("zoe");
  for (let i = 0; i < 5; i++) {
    const { data } = await w.send(zoe);
    // While the check runs, it keeps its place.
    assert.equal((await w.call(zoe, "DELETE", `/api/uploads/${data.id}`)).status, 200);
    assert.deepEqual(codes([await w.send(zoe)]), { check_running: 1 });
    await w.check(data.id, { verdict: "failed" }, Buffer.alloc(0));
  }
  assert.deepEqual(codes([await w.send(zoe)]), { account_limit: 1 });
});

test("10 uploads an hour and 30 a day from an address, with many accounts at once and over midnight", async () => {
  const w = world();
  const people = [];
  for (let i = 0; i < 80; i++) people.push(await w.signIn(`bot${i}`, { id: 7000 + i, address: `10.0.0.${i}` }));
  const address = "2001:db8:1:2::1";
  const wave = async (from, to) => codes(await Promise.all(people.slice(from, to).map((who, i) => w.send({ ...who, address: i % 2 ? address : "2001:DB8:1:2:ffff:1:2:3" }))));
  // 22:30, 23:30 and 0:30: the day changes in between.
  w.wait(10.5 * 3600);
  for (const who of people) who.session = (await w.signIn(who.login, { id: who.id, address: `10.0.1.${who.id - 7000}` })).session;
  assert.deepEqual(await wave(0, 20), { 202: 10, address_limit: 10 });
  w.wait(1800);
  assert.deepEqual(await wave(20, 25), { address_limit: 5 });
  w.wait(1800);
  assert.deepEqual(await wave(20, 40), { 202: 10, address_limit: 10 });
  w.wait(3599);
  assert.deepEqual(await wave(40, 45), { address_limit: 5 });
  w.wait(1);
  for (const who of people) who.session = (await w.signIn(who.login, { id: who.id, address: `10.0.2.${who.id - 7000}` })).session;
  assert.deepEqual(await wave(40, 60), { 202: 10, address_limit: 10 });
  w.wait(3600);
  assert.deepEqual(await wave(60, 70), { address_limit: 10 });
  // Somebody else is not bothered by it.
  assert.equal((await w.send({ ...people[75], address: "2001:db8:1:3::1" })).status, 202);
});

test("an address is written down as a hash, and gone after a day", async () => {
  const w = world();
  const zoe = await w.signIn("zoe", { address: "203.0.113.77" });
  const { data } = await w.send(zoe);
  const first = w.row(data.id).address;
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify([w.logs, w.env.DB.rows("SELECT * FROM uploads"), w.env.DB.rows("SELECT * FROM sign_ins")]).includes("203.0.113"));
  w.wait(24 * 3600);
  const { data: next } = await w.send(await w.signIn("zoe", { address: "203.0.113.77" }));
  assert.notEqual(w.row(next.id).address, first);
  await w.round();
  assert.equal(w.row(data.id).address, null);
  assert.equal(w.env.DB.rows("SELECT count(*) AS count FROM sign_ins")[0].count, 1);
});

test("150 uploads a day from all together, and answers without a person do not use them up", async () => {
  const w = world();
  const people = [];
  for (let i = 0; i < 230; i++) people.push(await w.signIn(`p${i}`, { id: 100 + i, address: `10.${i % 5}.${i}.1` }));
  // Without this, a few accounts could stop everybody for a day.
  const bots = await Promise.all(people.slice(200, 230).map((who) => w.send(who, undefined, { "x-turnstile": "bot" })));
  assert.deepEqual(codes(bots), { not_human: 30 });
  // For the account and the address they do count.
  for (let i = 0; i < 4; i++) assert.equal((await w.send(people[200], undefined, { "x-turnstile": "bot" })).data.error.code, "not_human");
  assert.equal((await w.send(people[200])).data.error.code, "account_limit");

  const answers = await Promise.all(people.slice(0, 200).map((who) => w.send(who)));
  assert.deepEqual(codes(answers), { 202: 150, total_limit: 50 });
  assert.equal(w.github.dispatched.length, 150);
});

test("a GitHub account has to be 7 days old", async () => {
  const w = world();
  const young = await w.signIn("young", { since: "2026-12-15T12:00:01Z" });
  const old = await w.signIn("oldenough", { since: "2026-12-15T12:00:00Z" });
  assert.deepEqual(codes([await w.send(young), await w.send(old)]), { account_too_new: 1, 202: 1 });
  assert.equal(w.env.DB.rows("SELECT count(*) AS count FROM uploads")[0].count, 1);
});

test("after 2 blocked files the account cannot upload or publish until a maintainer allows it", async () => {
  const w = world();
  const eve = await w.signIn("eve");
  const good = await w.passed(eve, { id: "eve.nice" });
  for (let i = 0; i < 2; i++) {
    const { status, data } = await w.send(eve);
    assert.equal(status, 202);
    assert.equal((await w.check(data.id, { verdict: "malicious" })).status, 200);
    const shown = (await w.call(eve, "GET", `/api/uploads/${data.id}`)).data;
    assert.equal(shown.status, "blocked");
    // Forgetting it does not help.
    await w.call(eve, "DELETE", `/api/uploads/${data.id}`);
  }
  assert.deepEqual(codes(await Promise.all([w.send(eve), w.send(eve), w.publish(eve, good)])), { account_blocked: 3 });
  assert.deepEqual((await w.call(eve, "GET", "/api/me")).data.limits, { left: 0, resets_in: 0 });
  assert.equal(w.github.pulls.length, 0);
  // Also with another name, a week later.
  w.wait(7 * 24 * 3600);
  const again = await w.signIn("not-eve", { id: eve.id });
  assert.deepEqual(codes([await w.send(again)]), { account_blocked: 1 });
  w.env.DB.rows("UPDATE blocked SET forgiven = 1 WHERE user_id = ?", eve.id);
  assert.equal((await w.send(again)).status, 202);
});

test("networks", () => {
  assert.equal(network("192.0.2.7"), "192.0.2.7");
  assert.equal(network("::ffff:192.0.2.7"), "192.0.2.7");
  assert.equal(network("2001:db8:1:2:3:4:5:6"), "2001:db8:1:2");
  assert.equal(network("2001:0DB8:0001:0002::"), "2001:db8:1:2");
  assert.equal(network("2001:db8::1"), "2001:db8:0:0");
  assert.equal(network("::1"), "0:0:0:0");
});
