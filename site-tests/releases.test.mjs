import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "../site/js/config.js";
import { newest, read } from "../site/js/releases.js";
import { oldRelease, release } from "./mock.mjs";

const REPOSITORY = config.releases;
const MINUTE = 60_000;

function storage() {
  const kept = new Map();
  return { getItem: (name) => kept.get(name) ?? null, setItem: (name, value) => kept.set(name, value) };
}

/** Answers in turn, and counts the questions. */
function github(...answers) {
  const fetch = async (address) => {
    fetch.asked.push(address);
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (answer instanceof Error) throw answer;
    return typeof answer === "number" ? new Response("{}", { status: answer }) : Response.json(answer);
  };
  fetch.asked = [];
  return fetch;
}

test("a release tells everything the page shows", () => {
  const found = read(release(REPOSITORY), REPOSITORY);
  const start = `https://github.com/${REPOSITORY}/releases/download/v0.1.1/`;
  assert.equal(found.version, "0.1.1");
  assert.deepEqual([found.name, found.address, found.tools], ["Patchbay.exe", `${start}Patchbay.exe`, `${start}Patchbay-Dev.zip`]);
  assert.equal(found.size, 61_204_480);
  assert.equal(`sha256:${found.sha256}`, release(REPOSITORY).assets.find(({ name }) => name === "Patchbay.exe").digest);
  assert.ok(found.published > 0);
});

test("the first release was a zip file, and can be downloaded until there is a newer one", () => {
  const found = read(oldRelease(REPOSITORY), REPOSITORY);
  assert.equal(found.version, "0.1.0");
  assert.equal(found.name, "Patchbay.zip");
  assert.equal(found.address, `https://github.com/${REPOSITORY}/releases/download/v0.1.0/Patchbay.zip`);
  assert.equal(found.size, 48_213_377);
  assert.match(found.sha256, /^[0-9a-f]{64}$/);
  assert.equal(found.tools, null);
  const both = release(REPOSITORY, "0.1.1", ["Patchbay.zip", "Patchbay.exe"]);
  assert.equal(read(both, REPOSITORY).name, "Patchbay.exe");
});

test("the tools for authors are only offered if they are there", () => {
  assert.equal(read(release(REPOSITORY, "0.1.1", ["Patchbay.exe"]), REPOSITORY).tools, null);
  assert.equal(read(release(REPOSITORY, "0.1.1", ["Patchbay-Dev.zip"]), REPOSITORY), null, "they are not Patchbay");
  for (const more of [{ state: "starter" }, { browser_download_url: "https://evil.example/Patchbay-Dev.zip" }]) {
    const answer = release(REPOSITORY);
    Object.assign(answer.assets.find(({ name }) => name === "Patchbay-Dev.zip"), more);
    const found = read(answer, REPOSITORY);
    assert.deepEqual([found.name, found.tools], ["Patchbay.exe", null]);
  }
});

test("only the file of Patchbay counts, and only from its repository", () => {
  const change = (more) => ({ ...release(REPOSITORY), ...more });
  const file = release(REPOSITORY).assets.find(({ name }) => name === "Patchbay.exe");
  assert.equal(read(change({ assets: [] }), REPOSITORY), null);
  assert.equal(read(change({ assets: undefined }), REPOSITORY), null);
  assert.equal(read(change({ draft: true }), REPOSITORY), null);
  assert.equal(read(change({ assets: [{ ...file, name: "Source.zip" }] }), REPOSITORY), null);
  assert.equal(read(change({ assets: [{ ...file, state: "starter" }] }), REPOSITORY), null, "still being uploaded");
  for (const address of ["javascript:alert(1)", "https://evil.example/Patchbay.exe", "https://github.com/TwoPlayz/Other/releases/download/v1/Patchbay.exe", undefined]) {
    assert.equal(read(change({ assets: [{ ...file, browser_download_url: address }] }), REPOSITORY), null, address);
  }
  const several = change({ assets: [{ ...file, name: "patchbay-cli.zip" }, file] });
  assert.equal(read(several, REPOSITORY).address, file.browser_download_url);
  assert.equal(read(null, REPOSITORY), null);
});

test("what is missing is left out", () => {
  for (const make of [release, oldRelease]) {
    const answer = make(REPOSITORY);
    for (const file of answer.assets) Object.assign(file, { digest: null, size: undefined });
    Object.assign(answer, { published_at: "soon", tag_name: "nightly" });
    const found = read(answer, REPOSITORY);
    assert.deepEqual([found.sha256, found.size, found.published, found.version], [null, null, null, "nightly"]);
    assert.ok(found.address);
  }
  for (const digest of [undefined, "", "sha512:00", `sha256:${"g".repeat(64)}`]) {
    const answer = release(REPOSITORY, "0.1.1", ["Patchbay.exe"]);
    answer.assets[0].digest = digest;
    assert.equal(read(answer, REPOSITORY).sha256, null, digest);
  }
});

test("GitHub is asked once in ten minutes", async () => {
  const place = storage();
  const fetch = github(release(REPOSITORY));
  const at = (now) => newest(REPOSITORY, { fetch, storage: place, now });
  assert.equal((await at(1000)).state, "found");
  assert.equal((await at(1000 + 9 * MINUTE)).release.version, "0.1.1");
  assert.equal(fetch.asked.length, 1);
  await at(1000 + 10 * MINUTE);
  assert.equal(fetch.asked.length, 2);
  assert.equal(fetch.asked[0], `https://api.github.com/repos/${REPOSITORY}/releases/latest`);
});

test("no release yet is an answer too", async () => {
  const place = storage();
  const fetch = github(404);
  assert.deepEqual(await newest(REPOSITORY, { fetch, storage: place, now: 0 }), { state: "none" });
  assert.deepEqual(await newest(REPOSITORY, { fetch, storage: place, now: MINUTE }), { state: "none" });
  assert.equal(fetch.asked.length, 1);
  const empty = github({ ...release(REPOSITORY), assets: [] });
  assert.deepEqual(await newest(REPOSITORY, { fetch: empty, storage: storage(), now: 0 }), { state: "none" });
});

test("a failure is kept too, and an old release is better than none", async () => {
  for (const failure of [403, 500, new TypeError("no connection")]) {
    const place = storage();
    const fetch = github(failure);
    assert.deepEqual(await newest(REPOSITORY, { fetch, storage: place, now: 0 }), { state: "failed" });
    await newest(REPOSITORY, { fetch, storage: place, now: MINUTE });
    assert.equal(fetch.asked.length, 1);
  }
  const place = storage();
  const fetch = github(release(REPOSITORY), 403);
  await newest(REPOSITORY, { fetch, storage: place, now: 0 });
  assert.equal((await newest(REPOSITORY, { fetch, storage: place, now: 20 * MINUTE })).state, "found");
});

test("storage that is forbidden, damaged or about something else is no problem", async () => {
  const forbidden = {
    getItem() {
      throw new Error("forbidden");
    },
    setItem() {
      throw new Error("forbidden");
    },
  };
  for (const place of [forbidden, null]) {
    assert.equal((await newest(REPOSITORY, { fetch: github(release(REPOSITORY)), storage: place })).state, "found");
  }
  const place = storage();
  place.setItem("patchbay.release-2", "{");
  assert.equal((await newest(REPOSITORY, { fetch: github(404), storage: place, now: 5 })).state, "none");
  const other = github(release("a/b"));
  assert.equal((await newest("a/b", { fetch: other, storage: place, now: 6 })).state, "found");
  // A clock that was put back must not keep an answer for ever.
  const back = github(404);
  await newest("a/b", { fetch: back, storage: place, now: -5000 });
  assert.equal(back.asked.length, 1);
});
