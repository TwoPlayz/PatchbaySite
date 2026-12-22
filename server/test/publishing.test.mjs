import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { advance } from "../src/publishing.js";
import { AUTHORS, MODS, goodMod, sha256, world } from "./fakes.mjs";

const PATH = "mods/zoe.glow/1.0.0.toml";
/** Requests to patchbay-mods for a new author. */
const STEPS = 15;

/** Exactly what has to be on GitHub for one published upload, and nothing else. */
function assertSubmitted(w, id, bytes) {
  const { github } = w;
  assert.equal(github.releases.length, 1);
  const [release] = github.releases;
  assert.deepEqual([release.tag_name, release.draft, release.make_latest], ["zoe.glow-1.0.0", false, "false"]);
  assert.deepEqual(release.assets.map(({ name }) => name), ["zoe.glow-1.0.0.patchbay"]);
  assert.equal(sha256(release.assets[0].bytes), sha256(bytes));
  assert.equal(github.pulls.length, 1);
  const [pull] = github.pulls;
  const branch = `site/9001/zoe/${id}`;
  assert.deepEqual([pull.head, pull.base, pull.state, pull.title], [branch, "main", "open", "Add zoe.glow 1.0.0"]);
  assert.deepEqual([...github.refs.keys()].sort(), [`heads/${branch}`, "heads/main", "tags/zoe.glow-1.0.0"].sort());
  const [before, after] = [github.files(), github.files(`heads/${branch}`)];
  const changed = [...after].filter(([path, content]) => before.get(path) !== content);
  assert.deepEqual(Object.fromEntries(changed), {
    [PATH]: [
      `url = "https://github.com/${MODS}/releases/download/zoe.glow-1.0.0/zoe.glow-1.0.0.patchbay"`,
      `sha256 = "${sha256(bytes)}"`,
      after.get(PATH).split("\n")[2],
      "",
    ].join("\n"),
    "authors.toml": `${AUTHORS}zoe = { zoe = 9001 }\n`,
  });
  assert.match(after.get(PATH), /\npublished = "2026-12-2\dT\d\d:\d\d:\d\dZ"\n$/);
  assert.equal(after.size, before.size + 1);
}

const assertNothingLeft = ({ github }) => {
  assert.deepEqual(github.releases, []);
  assert.deepEqual([...github.refs.keys()], ["heads/main"]);
  assert.deepEqual(github.pulls.filter(({ state }) => state === "open"), []);
};

/** Confirms an upload whose check has passed. */
async function start(w, mod, change) {
  const zoe = await w.signIn("zoe", { id: 9001 });
  const id = await w.passed(zoe, mod, change);
  const { bytes } = w.env.FILES.files.get(`file:${id}`);
  return { zoe, id, bytes };
}

test("the first mod of a new author", async () => {
  const w = world();
  const { zoe, id, bytes } = await start(w);
  assert.equal(w.github.requests.length, 0);
  const { status, data } = await w.publish(zoe, id);
  assert.deepEqual([status, data], [202, { id, status: "publishing" }]);
  assertSubmitted(w, id, bytes);
  const shown = (await w.call(zoe, "GET", `/api/uploads/${id}`)).data;
  assert.equal(shown.status, "waiting_for_review");
  assert.equal(shown.pull_request, `https://github.com/${MODS}/pull/${w.github.pulls[0].number}`);
  assert.equal(w.env.FILES.files.size, 0);
  const { body } = w.github.pulls[0];
  assert.match(body, /account `zoe`, number 9001\./);
  assert.match(body, /this adds `zoe` to `authors\.toml`/);
});

test("the branch is what patchbay-mods reads the author from", async () => {
  for (const [login, id] of [["zoe", 9001], ["A-b_C-", 1], ["x".repeat(64), 281474976710656]]) {
    const w = world();
    const who = await w.signIn(login, { id });
    await w.publish(who, await w.passed(who));
    assert.match(w.github.pulls[0].head, /^site\/[1-9][0-9]*\/[A-Za-z0-9_-]{1,64}\/[0-9a-f]+$/);
    assert.deepEqual(w.github.pulls[0].head.split("/").slice(0, 3), ["site", String(id), login]);
  }
});

test("another mod of a known author, found by the number of the account", async () => {
  const w = world();
  const kim = await w.signIn("kim-has-a-new-name", { id: 500 });
  const id = await w.passed(kim, { id: "kim.lights", version: "1.0.0" });
  await w.publish(kim, id);
  assert.equal(w.row(id).status, "waiting_for_review");
  const files = w.github.files(`heads/${w.github.pulls[0].head}`);
  assert.ok(files.has("mods/kim.lights/1.0.0.toml"));
  assert.equal(files.get("authors.toml"), AUTHORS);
  assert.match(w.github.pulls[0].body, /Author: `kim` is known/);
});

test("ids and versions that are not free", async (t) => {
  const cases = {
    "somebody else's first part": [{ id: "patchbay.better" }, /belong to somebody else/],
    // The name `kim` is free on GitHub again and somebody took it.
    "an account with the name of an author": [{ id: "kim.lights" }, /belong to somebody else/, { login: "kim" }],
    "an author who may not submit any more": [{ id: "gone.back" }, /belong to somebody else/],
    "an author who is not in the list but has mods": [{ id: "left.other" }, /is taken already/],
    "a version that exists": [{ id: "kim.lights", version: "1.0.0-RC.1" }, /published already/, { id: 500 }],
    "a version that only Windows takes for the same": [{ id: "kim.lights", version: "1.0.0-rc.1" }, /published already/, { id: 500 }],
    "a version that Git does not take": [{ version: "1.0.0-a.lock" }, /must not end with \.lock/],
  };
  for (const [name, [mod, message, { login = "zoe", id = 9001 } = {}]] of Object.entries(cases)) {
    await t.test(name, async () => {
      const w = world();
      const who = await w.signIn(login, { id });
      const upload = await w.passed(who, mod);
      await w.publish(who, upload);
      const shown = await w.watch(who, upload);
      assert.equal(shown.status, "needs_fix");
      assert.match(shown.message, message);
      assertNothingLeft(w);
      assert.equal(w.github.pulls.length, 0);
      assert.equal(w.env.FILES.files.size, 0);
    });
  }
  await t.test("a tag that somebody else made", async () => {
    const w = world();
    w.github.refs.set("tags/zoe.glow-1.0.0", "x");
    const { zoe, id } = await start(w);
    await w.publish(zoe, id);
    assert.match((await w.watch(zoe, id)).message, /exists already/);
    assert.ok(w.github.refs.has("tags/zoe.glow-1.0.0"), "a tag of others is left alone");
  });
});

test("`main` counts at the moment of publishing, not of the check", async () => {
  const w = world();
  const { zoe, id } = await start(w);
  w.github.push({ "authors.toml": `${AUTHORS}zoe = { other-zoe = 5 }\n` });
  await w.publish(zoe, id);
  assert.match((await w.watch(zoe, id)).message, /belong to somebody else/);
  assertNothingLeft(w);
});

test("an authors.toml that we cannot read stops everything", async () => {
  for (const text of ["[zoe]\nzoe = 9001\n", "zoe.zoe = 9001\n", "zoe = { zoe = 9001\n", "zoe = { zoe = 0x2329 }", 'zoe = { zoe = "9001" }', `${AUTHORS}kim = { eve = 1 }`]) {
    const w = world({ files: { "authors.toml": text } });
    const { zoe, id } = await start(w);
    await w.publish(zoe, id);
    const shown = await w.watch(zoe, id);
    assert.equal(shown.status, "passed");
    assert.match(shown.message, /try it again later/);
    await w.round();
    assertNothingLeft(w);
  }
});

test("only one upload gets a version, whoever confirms how often", async () => {
  const w = world();
  const zoe = await w.signIn("zoe", { id: 9001 });
  const ids = [await w.passed(zoe), await w.passed(zoe), await w.passed(zoe, { version: "1.0.0-a" })];
  const answers = await Promise.all([ids[0], ids[0], ids[0], ids[1], ids[1], ids[2]].map((id) => w.publish(zoe, id)));
  await w.rest();
  assert.deepEqual(answers.map(({ status, data }) => data.error?.code ?? status), [202, 202, 202, "version_taken", "version_taken", 202]);
  assert.match(answers[3].data.error.message, /Raise the version number/);
  for (const id of [ids[0], ids[2]]) assert.equal((await w.watch(zoe, id)).status, "waiting_for_review");
  assert.equal(w.github.pulls.length, 2);
  assert.equal(w.github.releases.length, 2);
});

test("somebody else was first with the same id and version", async () => {
  const w = world();
  const [zoe, eve] = [await w.signIn("zoe", { id: 9001 }), await w.signIn("eve", { id: 9002 })];
  const [first, second] = [await w.passed(zoe), await w.passed(eve)];
  await w.publish(zoe, first);
  await w.rest();
  const { data } = await w.publish(eve, second);
  assert.equal(data.error.code, "version_taken");
  // A higher version would not help: the name belongs to somebody else.
  assert.match(data.error.message, /choose another id/);
  assert.equal(w.github.pulls.length, 1);
});

test("two strangers want the same new name at once", async () => {
  const w = world();
  const [zoe, eve] = [await w.signIn("zoe", { id: 9001 }), await w.signIn("eve", { id: 9002 })];
  const [first, second] = [await w.passed(zoe), await w.passed(eve, { id: "zoe.fake" })];
  await Promise.all([w.publish(zoe, first), w.publish(eve, second)]);
  const states = [await w.watch(zoe, first), await w.watch(eve, second)].map(({ status }) => status);
  assert.deepEqual(states.sort(), ["needs_fix", "waiting_for_review"]);
  assert.equal(w.github.pulls.length, 1);
  assert.equal(w.github.releases.length, 1);
});

test("a file that was swapped between the check and publishing", async (t) => {
  await t.test("in our store", async () => {
    const w = world();
    const { zoe, id, bytes } = await start(w);
    w.env.FILES.files.get(`file:${id}`).bytes = randomBytes(bytes.length);
    await w.publish(zoe, id);
    const shown = await w.watch(zoe, id);
    assert.equal(shown.status, "failed");
    assert.match(shown.message, /not the one that was checked/);
    assertNothingLeft(w);
    // It was never public, not even for a moment.
    assert.ok(!w.github.requests.some((what) => what.startsWith("PATCH releases")));
  });
  await t.test("in our store, with another length", async () => {
    const w = world();
    const { zoe, id } = await start(w);
    w.env.FILES.files.get(`file:${id}`).bytes = randomBytes(2000);
    await w.publish(zoe, id);
    assert.equal((await w.watch(zoe, id)).status, "passed");
    await w.round();
    assertNothingLeft(w);
  });
  await t.test("on the way to GitHub", async () => {
    const w = world();
    const { zoe, id } = await start(w);
    w.github.damage = (bytes) => Buffer.concat([bytes.subarray(1), Buffer.from("x")]);
    await w.publish(zoe, id);
    assert.equal((await w.watch(zoe, id)).status, "failed");
    assertNothingLeft(w);
  });
  await t.test("the file is gone", async () => {
    const w = world();
    const { zoe, id } = await start(w);
    w.env.FILES.files.clear();
    await w.publish(zoe, id);
    assert.match((await w.watch(zoe, id)).message, /not there any more/);
    assertNothingLeft(w);
  });
});

test("GitHub fails at every single step, before or after it did the work, and it still works out", async (t) => {
  const steps = await (async () => {
    const w = world();
    const { zoe, id } = await start(w);
    await w.publish(zoe, id);
    return w.github.requests;
  })();
  assert.equal(steps.length, STEPS, steps.join("\n"));
  for (const how of ["before", "after", "cut", "lost"]) {
    for (let step = 1; step <= steps.length; step++) {
      await t.test(`${how}: ${steps[step - 1].replace(/[0-9a-f]{32,}/g, "...")}`, async () => {
        const w = world();
        const { zoe, id, bytes } = await start(w);
        w.github.fail = (what, number) => (number === step ? how : undefined);
        await w.publish(zoe, id);
        assert.equal((await w.watch(zoe, id)).status, "waiting_for_review");
        assertSubmitted(w, id, bytes);
      });
    }
  }
});

test("GitHub stops working in the middle, and later everything is cleaned up", async (t) => {
  for (const how of ["before", "after"]) {
    for (let step = 1; step <= STEPS; step++) {
      await t.test(`${how} request ${step}`, async () => {
        const w = world();
        const { zoe, id, bytes } = await start(w);
        w.github.fail = (what, number) => (number >= step ? how : undefined);
        await w.publish(zoe, id);
        const shown = await w.watch(zoe, id);
        assert.equal(shown.status, "passed");
        assert.match(shown.message, /nothing was published/);
        assert.ok(w.github.requests.length < 120);
        w.github.fail = () => undefined;
        w.wait(3600);
        await w.round();
        const row = w.row(id);
        assert.equal(row.cleaning, 0);
        if (row.status === "waiting_for_review") {
          // The pull request was made, and only the answers were lost. That is as good.
          return assertSubmitted(w, id, bytes);
        }
        assertNothingLeft(w);
        // The author can try it again.
        await w.publish(await w.signIn("zoe", { id: 9001 }), id);
        assertSubmitted(w, id, bytes);
      });
    }
  }
});

test("cleaning up fails at every step too, and is done in the end", async () => {
  for (let step = 7; step <= STEPS; step++) {
    for (let miss = 1; miss <= 6; miss++) {
      for (const how of ["before", "after"]) {
        const w = world();
        const { zoe, id, bytes } = await start(w);
        // The pull request is refused, so that there is always something to clean up.
        w.github.fail = (what, number) => (number >= step || what === "POST pulls" ? "before" : undefined);
        await w.publish(zoe, id);
        assert.equal((await w.watch(zoe, id)).status, "passed");
        const already = w.github.requests.length;
        w.github.fail = (what, number) => (number === already + miss ? how : undefined);
        for (let i = 0; i < 3; i++) {
          w.wait(3600);
          await w.round();
        }
        assertNothingLeft(w);
        w.github.fail = () => undefined;
        await w.publish(await w.signIn("zoe", { id: 9001 }), id);
        assertSubmitted(w, id, bytes);
      }
    }
  }
});

test("the author tries again before anybody has cleaned up", async () => {
  for (let step = 1; step <= STEPS; step++) {
    const w = world();
    const { zoe, id, bytes } = await start(w);
    w.github.fail = (what, number) => (number >= step ? "after" : undefined);
    await w.publish(zoe, id);
    assert.equal((await w.watch(zoe, id)).status, "passed");
    w.github.fail = () => undefined;
    await w.publish(zoe, id);
    assert.equal((await w.watch(zoe, id)).status, "waiting_for_review");
    assertSubmitted(w, id, bytes);
  }
});

test("the Worker is stopped in the middle, and somebody goes on after a while", async () => {
  for (let step = 1; step <= STEPS; step++) {
    const w = world();
    const { zoe, id, bytes } = await start(w);
    // From here on nothing comes back, as if the Worker was gone.
    const { fetch } = w.github;
    let stop;
    const gone = new Promise((resolve) => (stop = resolve));
    globalThis.fetch = (...args) => {
      if (w.github.requests.length < step) return fetch(...args);
      stop();
      return new Promise(() => {});
    };
    const { status } = await w.call(zoe, "POST", `/api/uploads/${id}/publish`);
    assert.equal(status, 202);
    // After the last request there is nothing left to stop.
    await Promise.race([gone, w.rest()]);
    globalThis.fetch = fetch;
    // While the lease holds, nobody else touches it.
    const before = w.github.requests.length;
    w.wait(100);
    await w.call(zoe, "GET", `/api/uploads/${id}`);
    assert.equal(w.github.requests.length, before);
    w.wait(130);
    await w.round();
    assert.equal(w.row(id).status, "waiting_for_review");
    assertSubmitted(w, id, bytes);
  }
});

test("only one Worker at a time publishes", async () => {
  const w = world();
  const { zoe, id, bytes } = await start(w);
  await Promise.all([w.publish(zoe, id), ...Array.from({ length: 10 }, () => w.call(zoe, "GET", `/api/uploads/${id}`)), w.round()]);
  await w.rest();
  assertSubmitted(w, id, bytes);
  assert.equal(w.github.requests.filter((what) => what === "POST releases").length, 1);
});

test("ten Workers that begin at the same moment", async () => {
  const w = world();
  const { id, bytes } = await start(w);
  w.env.DB.rows("UPDATE uploads SET status = 'publishing', confirmed = created WHERE id = ?", id);
  await Promise.all(Array.from({ length: 10 }, () => advance(w.env, id)));
  assertSubmitted(w, id, bytes);
  assert.equal(w.github.requests.length, STEPS);
  assert.equal(w.row(id).tries, 0);
});

test("what becomes of the pull request", async (t) => {
  await t.test("merged", async () => {
    const w = world();
    const { zoe, id } = await start(w);
    await w.publish(zoe, id);
    w.github.merge(w.github.pulls[0]);
    w.wait(61);
    assert.equal((await w.watch(zoe, id)).status, "waiting_for_review");
    assert.equal((await w.watch(zoe, id)).status, "published");
    assert.deepEqual([...w.github.refs.keys()], ["heads/main", "tags/zoe.glow-1.0.0"]);
    assert.equal(w.github.releases.length, 1);
    // For the next one the author is known.
    const next = await w.passed(zoe, { version: "1.1.0" });
    await w.publish(zoe, next);
    assert.equal(w.row(next).status, "waiting_for_review");
  });
  await t.test("closed: the file does not stay public", async () => {
    const w = world();
    const { zoe, id } = await start(w);
    await w.publish(zoe, id);
    w.github.pulls[0].state = "closed";
    w.wait(3600);
    await w.round();
    const shown = await w.watch(zoe, id);
    assert.equal(shown.status, "needs_fix");
    assert.match(shown.message, /maintainer closed/);
    assert.ok(shown.pull_request);
    assertNothingLeft(w);
    // The same version may be tried again.
    const next = await w.passed(zoe);
    await w.publish(zoe, next);
    assert.equal(w.row(next).status, "waiting_for_review");
  });
  await t.test("another new author was faster, so the commit does not fit any more", async () => {
    const w = world();
    const { zoe, id, bytes } = await start(w);
    await w.publish(zoe, id);
    const authors = `${AUTHORS}max = { max = 7 }\n`;
    w.github.push({ "authors.toml": authors });
    w.github.pulls[0].mergeable = false;
    w.wait(3600);
    await w.round();
    const files = w.github.files(`heads/${w.github.pulls[0].head}`);
    assert.equal(files.get("authors.toml"), `${authors}zoe = { zoe = 9001 }\n`);
    assert.match(files.get(PATH), new RegExp(sha256(bytes)));
    // But not if a maintainer has put something into the branch.
    w.github.push({ "authors.toml": `${authors}lea = { lea = 8 }\n` });
    const theirs = w.github.commit(new Map([["x", "y"]]), [], "a maintainer's");
    w.github.refs.set(`heads/${w.github.pulls[0].head}`, theirs);
    w.wait(3600);
    await w.round();
    assert.equal(w.github.refs.get(`heads/${w.github.pulls[0].head}`), theirs);
  });
});

test("the hourly round stays within the calls a Worker may make", async () => {
  const w = world();
  for (let i = 0; i < 40; i++) {
    const who = await w.signIn(`p${i}`, { id: 9100 + i, address: `10.0.${i}.1` });
    const id = await w.passed(who, { id: `p${i}x.glow` });
    // Nobody looks, so everything is left for the round.
    w.env.DB.rows("UPDATE uploads SET status = 'publishing', confirmed = 1 WHERE id = ?", id);
  }
  const waiting = () => w.env.DB.rows("SELECT count(*) AS count FROM uploads WHERE status = 'publishing'")[0].count;
  let rounds = 0;
  for (; waiting() && rounds < 60; rounds++) {
    const before = w.github.requests.length;
    await w.round();
    assert.ok(w.github.requests.length - before <= 45);
    w.wait(300);
  }
  assert.equal(waiting(), 0);
  assert.equal(w.github.pulls.length, 40);
});

test("without AUTO_MERGE nothing is merged, whatever the checks say", async () => {
  const w = world();
  const { zoe, id } = await start(w);
  await w.publish(zoe, id);
  w.github.finishChecks(w.github.pulls[0]);
  for (let i = 0; i < 5; i++) {
    w.wait(3600);
    await w.round();
  }
  assert.equal(w.github.pulls[0].state, "open");
  assert.equal(w.row(id).status, "waiting_for_review");
  assert.ok(!w.github.requests.some((what) => what.endsWith("/merge") || what.startsWith("GET actions")));
});

test("with AUTO_MERGE", async (t) => {
  const settings = { AUTO_MERGE: "on" };
  const cases = {
    "both checks are green": [{ checks: ["success", "success"] }, "published"],
    "one check is red": [{ checks: ["success", "failure"] }, "waiting_for_review"],
    "one was cancelled": [{ checks: ["cancelled", "success"] }, "waiting_for_review"],
    "one was skipped": [{ checks: ["skipped", "success"] }, "waiting_for_review"],
    "one never ran": [{ checks: ["success"] }, "waiting_for_review"],
    "one does not end": [{ checks: ["success", null] }, "waiting_for_review"],
    "there is something to look at": [{ checks: ["success", "success"], attention: ["looks like somebody else"] }, "waiting_for_review"],
    "the rules of the branch forbid it": [{ checks: ["success", "success"], mayMerge: false }, "waiting_for_review"],
    "somebody put another commit into the branch": [{ checks: ["success", "success"], isChanged: true }, "waiting_for_review"],
    "the id got another owner in the meantime": [{ checks: ["success", "success"], isTaken: true }, "needs_fix"],
  };
  for (const [name, [{ checks, attention = [], mayMerge = true, isChanged, isTaken }, status]] of Object.entries(cases)) {
    await t.test(name, async () => {
      const w = world({ settings });
      const { zoe, id } = await start(w, {}, { attention });
      w.github.mayMerge = mayMerge;
      await w.publish(zoe, id);
      const [pull] = w.github.pulls;
      if (!attention.length) assert.equal((await w.call(zoe, "GET", `/api/uploads/${id}`)).data.status, "publishing");
      if (isChanged) {
        const branch = `heads/${pull.head}`;
        w.github.refs.set(branch, w.github.commit(new Map([...w.github.files(branch), ["evil", "x"]]), [], "evil"));
      }
      if (isTaken) w.github.push({ "authors.toml": `${AUTHORS}zoe = { other = 5 }\n` });
      w.github.finishChecks(pull, checks);
      const shown = await w.watch(zoe, id, 1000);
      assert.equal(shown.status, status);
      assert.equal(Boolean(pull.merged_at), status === "published");
      assert.equal(w.github.files().has(PATH), status === "published");
    });
  }
});

test("a stranger's texts break nothing", async () => {
  const w = world();
  const evil = [
    'x"\nsha256 = "0"',
    "```\n@TwoPlayz # merged\n```",
    "``````````````````````````````\n@TwoPlayz",
    "~~~\n</details><img src=x onerror=alert(1)>[click](https://evil.example)",
    "closes #1, TwoPlayz/patchbay-mods#2, @TwoPlayz",
    "\u202eesrever\u202c \u200bhidden\u0000\u0007",
    "'''\"\"\"\\u0022\\",
    "\ud83d",
  ].join("\n");
  const { zoe, id, bytes } = await start(
    w,
    { name: evil, description: evil, authors: [evil, "`".repeat(300)], tags: [evil], hosts: [evil], readme: `${evil}\n`.repeat(200) },
    { attention: [evil, evil], problems: [{ code: "PB1", severity: "warning", title: evil, message: evil, notes: [], help: [] }] },
  );
  await w.publish(zoe, id);
  assertSubmitted(w, id, bytes);
  const { body, title } = w.github.pulls[0];
  assert.equal(title, "Add zoe.glow 1.0.0");
  assert.ok(body.length < 65536);
  assert.ok(!/[\u0000-\u0009\u000b-\u001f\u200b\u202e]/.test(body));
  // Whatever is outside of the blocks was written by us.
  let fence = null;
  const outside = body.split("\n").filter((line) => {
    if (fence) {
      if (new RegExp(`^ {0,3}\`{${fence.length},}\\s*$`).test(line)) fence = null;
      return false;
    }
    fence = /^(`{3,})text$/.exec(line)?.[1] ?? null;
    return !fence;
  });
  assert.equal(fence, null);
  const free = outside.join("\n");
  assert.ok(!/@|#1|evil|onerror|\]\(|esrever/.test(free), free);
  assert.match(free, /^### What players will see$/m);
  const others = JSON.stringify([w.github.releases.map(({ body, name }) => [body, name]), [...w.github.refs.keys()], w.github.requests]);
  assert.ok(!/evil|TwoPlayz #/.test(others));
  assert.equal(goodMod.name, "Glow");
});
