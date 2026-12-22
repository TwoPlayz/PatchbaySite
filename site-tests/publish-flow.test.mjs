import assert from "node:assert/strict";
import { test } from "node:test";
import { allowance, Flow, LARGEST, refuseFile, station } from "../site/js/publish-flow.js";
import { arrive, refusal, Refusal, Server, signIn, signOut } from "../site/js/server.js";
import { error, MockServer } from "./mock.mjs";

const FILE = { name: "zoe.glow-1.0.0.patchbay", size: 14_214 };

/** The real client of the site against the mock server, with a clock that only the test moves. */
function setUp({ session = "mock-session", mock = new MockServer() } = {}) {
  const fetch = async (address, { method, headers }) => {
    const url = new URL(address);
    if (setup.isOffline) throw new TypeError("no connection");
    const { status, body } = mock.answer(method, url.pathname, { authorization: headers.Authorization }, null, url.searchParams);
    return Response.json(body, { status });
  };
  const server = new Server("https://server.example", session, fetch);
  // Files are sent with XMLHttpRequest, which only browsers have.
  server.send = async (file, proof, progress) => {
    setup.proofs.push(proof);
    progress(0.5);
    progress(1);
    const { status, body } = mock.answer("POST", "/api/uploads", { authorization: `Bearer ${session}`, "content-type": "application/octet-stream" });
    if (status !== 202) throw refusal(status, JSON.stringify(body));
    return body;
  };
  const stages = [];
  const setup = {
    mock,
    stages,
    proofs: [],
    waits: [],
    isOffline: false,
    timer: null,
    /** Lets the time go on until the page has nothing to wait for, or `times` times. */
    async tick(times = 50) {
      for (let i = 0; i < times && setup.timer; i++) {
        const run = setup.timer;
        setup.timer = null;
        run();
        await settle();
      }
    },
  };
  setup.flow = new Flow({
    server,
    changed: ({ stage }) => stages.at(-1) !== stage && stages.push(stage),
    later: (run, milliseconds) => {
      setup.waits.push(milliseconds);
      setup.timer = run;
      return () => {
        if (setup.timer === run) setup.timer = null;
      };
    },
  });
  return setup;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test("from the sign-in to the pull request", async () => {
  const { flow, stages, tick, proofs, waits } = setUp();
  await flow.open();
  assert.equal(flow.state.me.login, "zoe-on-github");
  assert.equal(flow.state.uploads.length, 1);
  await flow.send(FILE, "proof");
  assert.deepEqual(proofs, ["proof"]);
  await tick();
  assert.equal(flow.state.stage, "passed");
  assert.equal(flow.state.upload.result.mod.id, "zoe.glow");
  assert.equal(flow.state.upload.file_name, FILE.name);
  await flow.publish();
  assert.equal(flow.state.stage, "publishing");
  await tick();
  assert.equal(flow.state.stage, "waiting_for_review");
  assert.match(flow.state.upload.pull_request, /\/pull\/2$/);
  assert.deepEqual(stages, ["opening", "choose", "sending", "queued", "checking", "passed", "publishing", "waiting_for_review"]);
  assert.deepEqual(new Set(waits), new Set([3000]), "it asks every three seconds");
  await settle();
  assert.equal(flow.state.uploads[0].status, "waiting_for_review");
  assert.equal(flow.state.me.limits.left, 4);
});

test("every way a check can end", async () => {
  for (const [next, stage] of Object.entries({ needs_fix: "needs_fix", unreadable: "needs_fix", blocked: "blocked", failed: "failed" })) {
    const { flow, mock, tick } = setUp();
    mock.next = next;
    await flow.open();
    await flow.send(FILE);
    await tick();
    assert.equal(flow.state.stage, stage, next);
    assert.equal(flow.state.upload.result.mod?.id, next === "unreadable" || next === "failed" ? undefined : "zoe.glow");
    flow.restart();
    assert.deepEqual([flow.state.stage, flow.state.upload], ["choose", null]);
    await settle();
    assert.equal(flow.state.uploads.length, 2, "the upload stays in the list");
  }
});

test("a file can be refused at once, without a check", async () => {
  const { flow, mock, tick } = setUp();
  await flow.open();
  const answer = mock.answer.bind(mock);
  mock.answer = (method, path, ...others) => {
    const result = answer(method, path, ...others);
    if (method === "POST" && path === "/api/uploads") {
      mock.uploads[0].status = "blocked";
      result.body.status = "blocked";
    }
    return result;
  };
  await flow.send(FILE);
  assert.equal(flow.state.stage, "blocked");
  await tick();
  assert.equal(flow.state.stage, "blocked");
});

test("without a session, somebody has to sign in", () => {
  const flow = new Flow({ server: null, later: () => () => {} });
  assert.equal(flow.state.stage, "signed_out");
});

test("a page that is opened again goes on with what is not finished", async () => {
  for (const [status, stage] of [["checking", "checking"], ["publishing", "publishing"], ["passed", "passed"], ["needs_fix", "choose"], ["published", "choose"]]) {
    const { flow, mock } = setUp();
    mock.pace = 99;
    mock.uploads.unshift({ id: "now", status, asked: 0, end: "passed", created: new Date().toISOString() });
    await flow.open();
    assert.equal(flow.state.stage, stage, status);
  }
});

test("a session that is over leads back to the sign-in", async () => {
  const { flow, mock, tick } = setUp({ session: "old" });
  await flow.open();
  assert.equal(flow.state.stage, "signed_out");
  assert.equal(flow.state.problem, "Sign in first.");
  assert.equal(flow.state.me, null);
  await tick();

  const during = setUp({ mock });
  await during.flow.open();
  await during.flow.send(FILE);
  mock.refusal = { ...error(401, "signed_out", "Your sign-in is over."), once: false };
  await during.tick();
  assert.equal(during.flow.state.stage, "signed_out");
  assert.equal(during.timer, null, "nobody asks any more");
});

test("too many uploads: the page says when to try again, and the file can be sent again", async () => {
  const { flow, mock } = setUp();
  await flow.open();
  mock.refusal = error(429, "account_limit", "You have used all your uploads for now.", 1500);
  await flow.send(FILE);
  assert.equal(flow.state.stage, "choose");
  assert.equal(flow.state.problem, "You have used all your uploads for now. Try again in 25 minutes.");
  await settle();
  assert.equal(flow.state.problem, "You have used all your uploads for now. Try again in 25 minutes.", "the new list does not hide it");
  await flow.send(FILE);
  assert.equal(flow.state.stage, "queued");
});

test("a lost connection does not end the check, and the page asks less often", async () => {
  const setup = setUp();
  const { flow, tick, waits } = setup;
  await flow.open();
  await flow.send(FILE);
  setup.isOffline = true;
  await tick(1);
  assert.equal(flow.state.isOffline, false, "once is nothing to talk about");
  await tick(5);
  assert.deepEqual([flow.state.stage, flow.state.isOffline], ["queued", true]);
  assert.deepEqual(waits, [3000, 6000, 12_000, 24_000, 30_000, 30_000, 30_000]);
  setup.isOffline = false;
  await tick(1);
  assert.equal(flow.state.isOffline, false);
  assert.equal(waits.at(-1), 3000);
  await tick();
  assert.equal(flow.state.stage, "passed");
});

test("the page waits as long as the server says", async () => {
  const { flow, mock, tick, waits } = setUp();
  await flow.open();
  await flow.send(FILE);
  mock.refusal = error(429, "slow", "Slower, please.", 90);
  await tick(1);
  assert.equal(waits.at(-1), 90_000);
});

test("nothing can be reached at the start", async () => {
  const setup = setUp();
  setup.isOffline = true;
  await setup.flow.open();
  assert.equal(setup.flow.state.stage, "opening");
  assert.match(setup.flow.state.problem, /cannot be reached/);
  setup.isOffline = false;
  await setup.flow.open();
  assert.deepEqual([setup.flow.state.stage, setup.flow.state.problem], ["choose", null]);
});

test("an upload that was deleted meanwhile", async () => {
  const { flow, mock, tick } = setUp();
  await flow.open();
  await flow.send(FILE);
  mock.uploads = [];
  await tick();
  assert.equal(flow.state.stage, "choose");
  assert.match(flow.state.problem, /not there any more/);
  await flow.show("gone");
  assert.equal(flow.state.stage, "choose");
});

test("publishing can be refused, and what has passed stays", async () => {
  const { flow, mock, tick } = setUp();
  await flow.open();
  await flow.send(FILE);
  await tick();
  mock.refusal = error(409, "version_taken", "This version was submitted already.");
  await flow.publish();
  assert.deepEqual([flow.state.stage, flow.state.problem, flow.state.isBusy], ["passed", "This version was submitted already.", false]);
  await flow.publish();
  assert.deepEqual([flow.state.stage, flow.state.problem], ["publishing", null]);
});

test("a message of the server goes when the server does not say it any more", async () => {
  const { flow, mock, tick } = setUp();
  await flow.open();
  await flow.send(FILE);
  await tick();
  mock.uploads[0].message = "GitHub does not answer right now.";
  await flow.show(mock.uploads[0].id);
  assert.equal(flow.state.upload.message, "GitHub does not answer right now.");
  delete mock.uploads[0].message;
  await flow.publish();
  assert.equal(flow.state.upload.message, undefined);
  assert.equal(flow.state.upload.result.mod.id, "zoe.glow", "the result is only sent once");
});

test("uploads can be forgotten, the one on the page and others", async () => {
  const { flow, mock, tick } = setUp();
  await flow.open();
  await flow.send(FILE);
  mock.uploads.push({ id: "other", status: "failed", asked: 0 });
  await flow.forget("other");
  assert.equal(flow.state.stage, "queued");
  await tick();
  assert.equal(flow.state.stage, "passed", "the page still asks for its own upload");
  await flow.forget(flow.state.upload.id);
  assert.deepEqual([flow.state.stage, flow.state.upload, flow.state.uploads.length], ["choose", null, 1]);
});

test("late answers do not disturb what the page is about now", async () => {
  const { flow, mock, tick } = setUp();
  await flow.open();
  const shown = flow.show("old-1");
  flow.restart();
  await shown;
  assert.equal(flow.state.stage, "choose");
  const sent = flow.send(FILE);
  flow.stop();
  await sent;
  await tick();
  assert.deepEqual([flow.state.stage, flow.state.uploads.length], ["signed_out", 0]);
  assert.equal(mock.uploads.length, 2);
});

test("a status from a newer server is no reason to wait for ever", async () => {
  const { flow, mock, tick } = setUp();
  await flow.open();
  await flow.send(FILE);
  mock.uploads[0].status = "thinking";
  await tick(1);
  assert.equal(flow.state.stage, "choose");
  assert.match(flow.state.problem, /does not know/);
});

test("files that cannot be a mod are not even sent", () => {
  const zip = new Uint8Array([0x50, 0x4b]);
  assert.equal(refuseFile(FILE, zip), null);
  assert.equal(refuseFile({ name: "GLOW.PATCHBAY", size: LARGEST }, zip), null);
  assert.match(refuseFile({ name: "glow.zip", size: 5 }, zip), /no \.patchbay file/);
  assert.match(refuseFile({ name: "a.patchbay", size: 0 }, null), /empty/);
  assert.match(refuseFile({ name: "a.patchbay", size: LARGEST + 1e6 }, zip), /25\.0 MiB\. At most 24 MiB/);
  assert.match(refuseFile({ name: "a.patchbay", size: 5 }, new Uint8Array([0x4d, 0x5a])), /damaged/);
});

test("the cable reaches as far as the upload", () => {
  const stages = { signed_out: 0, opening: 0, choose: 1, sending: 1, queued: 2, checking: 2, needs_fix: 2, blocked: 2, failed: 2, passed: 3, publishing: 3, waiting_for_review: 3, published: 3 };
  for (const [stage, expected] of Object.entries(stages)) assert.equal(station(stage), expected, stage);
});

test("how many uploads are left", () => {
  assert.equal(allowance({ left: 1, resets_in: 5 }).text, "You can check 1 more file now.");
  assert.equal(allowance({ left: 3 }).isUsedUp, false);
  assert.equal(allowance({ left: 0, resets_in: 2400 }).text, "You have used all your uploads for now. The next one is possible in 40 minutes.");
  assert.equal(allowance({ left: 0, resets_in: 0 }).text, "This account cannot upload files at the moment.");
  for (const unknown of [undefined, null, {}, { left: "many" }, { left: -1 }]) assert.equal(allowance(unknown), null);
});

function storage() {
  const kept = new Map();
  return {
    kept,
    getItem: (name) => kept.get(name) ?? null,
    setItem: (name, value) => kept.set(name, value),
    removeItem: (name) => kept.delete(name),
  };
}

test("a session is only taken with the random word from here", () => {
  const place = storage();
  const address = new URL(signIn("https://server.example", place));
  assert.equal(address.origin + address.pathname, "https://server.example/auth/login");
  const nonce = address.searchParams.get("nonce");
  // The server wants 16 to 128 of these.
  assert.match(nonce, /^[0-9a-f]{32}$/);
  assert.deepEqual(arrive(`#session=a.b-c&nonce=${nonce}`, place), { session: "a.b-c", isAnswer: true });
  assert.equal(place.getItem("patchbay.session"), "a.b-c");
  assert.deepEqual(arrive("", place), { session: "a.b-c", isAnswer: false });
  // The same link a second time, or one from somebody else, changes nothing.
  assert.equal(arrive(`#session=evil&nonce=${nonce}`, place).session, "a.b-c");
  signOut(place);
  const other = arrive("#session=evil&nonce=x", place);
  assert.equal(other.session, null);
  assert.match(other.problem, /did not work/);
  assert.equal(place.kept.size, 0);
});

test("a sign-in that did not work is explained", () => {
  const problem = (error) => {
    const place = storage();
    const nonce = new URL(signIn("https://server.example", place)).searchParams.get("nonce");
    return arrive(`#error=${error}&nonce=${nonce}`, place).problem;
  };
  assert.match(problem("access_denied"), /have not signed in/);
  assert.match(problem("too_many_sign_ins"), /in an hour/);
  assert.match(problem("something_new"), /\(something_new\)/);
  assert.equal(problem("%3Cb%3E").includes("<"), false);
  assert.match(problem("constructor"), /did not work/);
});

test("errors are readable, whoever answers", () => {
  const said = refusal(429, JSON.stringify({ error: { code: "x", message: "Slow down.", retry_after: 120 } }));
  assert.ok(said instanceof Refusal);
  assert.deepEqual([said.message, said.code, said.retryAfter], ["Slow down. Try again in 2 minutes.", "x", 120]);
  assert.equal(refusal(429, JSON.stringify({ error: { message: "Try again in 2 minutes.", retry_after: 120 } })).message, "Try again in 2 minutes.");
  assert.match(refusal(502, "<html>Bad gateway</html>").message, /\(502\)/);
  assert.match(refusal(500, "null").message, /\(500\)/);
  assert.match(refusal(413, "").message, /too large/);
  assert.equal(refusal(500, JSON.stringify({ error: { message: { a: 1 } } })).message, "The server answered with an error (500). Try again later.");
});
