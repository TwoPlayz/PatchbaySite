// Stand-ins for D1, KV, GitHub and Turnstile. GitHub is the important one: it keeps real state, checks
// what each token may do, and can fail before or after it did what it was asked.

import { createHash, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { mock } from "node:test";
import { setImmediate as pause } from "node:timers/promises";
import { forgetKeys } from "../src/actions.js";
import { forgetTokens } from "../src/github.js";
import worker from "../src/index.js";

export const SITE = "https://twoplayz.github.io";
export const SERVER = "https://uploads.test";
export const MODS = "TwoPlayz/patchbay-mods";
const PAGES = "TwoPlayz/PatchbaySite";
const START = Date.parse("2026-12-22T12:00:00Z");

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
/** What GitHub signs the identities of runs with. */
const actionsKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const OWNER = "47205311";

// Parts of the runtime that Node does not have.
globalThis.FixedLengthStream = class extends TransformStream {
  constructor(size) {
    let seen = 0;
    super({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > size) throw new TypeError("more bytes than expected");
        controller.enqueue(chunk);
      },
      flush() {
        if (seen < size) throw new TypeError("fewer bytes than expected");
      },
    });
    this.readable.knownLength = size;
  }
};
crypto.DigestStream = class extends WritableStream {
  constructor() {
    const hash = createHash("sha256");
    let done;
    const digest = new Promise((resolve) => (done = resolve));
    super({ write: (chunk) => void hash.update(chunk), close: () => done(new Uint8Array(hash.digest()).buffer) });
    this.digest = digest;
  }
};

async function bytesOf(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/** The interface of D1. Statements wait a little, so that parallel requests really get mixed up. */
export function fakeD1() {
  const database = new DatabaseSync(":memory:");
  database.exec(readFileSync(new URL("../migrations/0001_start.sql", import.meta.url), "utf8"));
  const run = (sql, values) => {
    if (values.some((value) => value === undefined)) throw new TypeError("D1 does not take undefined");
    return database.prepare(sql).all(...values).map((row) => ({ ...row }));
  };
  const statement = (sql, values = []) => ({
    bind: (...bound) => statement(sql, bound),
    sql,
    values,
    async all() {
      await pause();
      const results = run(sql, values);
      await pause();
      return { results };
    },
    async first() {
      return (await this.all()).results[0] ?? null;
    },
    async run() {
      return this.all();
    },
  });
  return {
    prepare: (sql) => statement(sql),
    async batch(statements) {
      await pause();
      database.exec("BEGIN");
      try {
        const results = statements.map(({ sql, values }) => ({ results: run(sql, values) }));
        database.exec("COMMIT");
        return results;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
    /** For looking and preparing in tests. */
    rows: (sql, ...values) => run(sql, values),
  };
}

export function fakeKv() {
  const files = new Map();
  return {
    files,
    isBroken: false,
    async put(key, stream, { expirationTtl }) {
      const bytes = await bytesOf(stream);
      if (this.isBroken) throw new Error("KV PUT failed: 507");
      files.set(key, { bytes, expirationTtl });
    },
    async get(key) {
      const file = files.get(key);
      if (!file) return null;
      // In pieces, as from the network.
      return new ReadableStream({
        start(controller) {
          for (let at = 0; at < file.bytes.length; at += 65536) controller.enqueue(new Uint8Array(file.bytes.subarray(at, at + 65536)));
          controller.close();
        },
      });
    },
    async delete(key) {
      files.delete(key);
    },
  };
}

const answer = (status, data) =>
  new Response(data === undefined || status === 204 ? null : typeof data === "string" ? data : JSON.stringify(data), { status });

export class FakeGitHub {
  people = new Map();
  requests = [];
  dispatched = [];
  revoked = [];
  /** `(what, number) => "before" | "after" | "cut" | "lost" | undefined`, only for calls in a repository. */
  fail = () => undefined;
  /** What Turnstile says, by the answer of the visitor. */
  turnstile = (proof) => ({ success: proof === "human", hostname: "twoplayz.github.io", action: "upload" });
  #codes = new Map();
  #tokens = new Map();
  #count = 0;
  #objects = new Map();
  refs = new Map();
  releases = [];
  pulls = [];
  runs = [];
  mayMerge = true;
  actionsKey = "key-1";
  askedForKeys = 0;
  /** Changes the bytes of an uploaded file on their way. */
  damage = (bytes) => bytes;

  constructor(files) {
    this.refs.set("heads/main", this.commit(new Map(Object.entries(files)), [], "start"));
  }

  #id() {
    return ++this.#count;
  }

  #store(object) {
    const sha = sha256(`${this.#id()}`).slice(0, 40);
    this.#objects.set(sha, object);
    return sha;
  }

  commit(files, parents, message) {
    return this.#store({ kind: "commit", tree: this.#store({ kind: "tree", files }), parents, message });
  }

  /** The files on a branch. */
  files(ref = "heads/main") {
    const commit = this.#objects.get(this.refs.get(ref));
    return commit && this.#objects.get(commit.tree).files;
  }

  /** Changes `main`, as if a maintainer had merged something. */
  push(changes) {
    const head = this.refs.get("heads/main");
    this.refs.set("heads/main", this.commit(new Map([...this.files(), ...Object.entries(changes)]), [head], "push"));
  }

  /** What GitHub does when somebody agrees on its page. Returns where the browser goes next. */
  agree(address, person) {
    const asked = new URL(address);
    if (`${asked.origin}${asked.pathname}` !== "https://github.com/login/oauth/authorize") throw new Error(address);
    const query = asked.searchParams;
    if (query.has("scope")) throw new Error("it asks for permissions");
    const code = randomBytes(8).toString("hex");
    this.#codes.set(code, { person, challenge: query.get("code_challenge"), redirect: query.get("redirect_uri") });
    return `${query.get("redirect_uri")}?${new URLSearchParams({ code, state: query.get("state") })}`;
  }

  /** What a run gets when it asks GitHub who it is. `change` makes it another one. */
  identity(run, change = {}, { audience = SERVER, header = {}, key = actionsKeys.privateKey } = {}) {
    const time = Math.floor(Date.now() / 1000);
    const claims = {
      iss: "https://token.actions.githubusercontent.com",
      aud: audience,
      sub: `repo:${PAGES}:ref:refs/heads/main`,
      repository: PAGES,
      repository_owner_id: OWNER,
      workflow_ref: `${PAGES}/.github/workflows/check-upload.yml@refs/heads/main`,
      ref: "refs/heads/main",
      event_name: "workflow_dispatch",
      runner_environment: "github-hosted",
      run_id: String(run),
      iat: time,
      nbf: time - 600,
      exp: time + 300,
      ...change,
    };
    const part = (data) => Buffer.from(JSON.stringify(data)).toString("base64url");
    const body = `${part({ alg: "RS256", typ: "JWT", kid: this.actionsKey, ...header })}.${part(claims)}`;
    return `${body}.${sign("RSA-SHA256", Buffer.from(body), key).toString("base64url")}`;
  }

  /** The run that was started for an upload. */
  runOf(upload) {
    return this.dispatched.find(({ inputs }) => inputs.upload === upload).run;
  }

  fetch = async (address, options = {}) => {
    const url = new URL(address);
    const method = options.method ?? "GET";
    const headers = new Headers(options.headers);
    // Not in the order of the code: everything here takes its time.
    await pause();
    if (url.hostname === "challenges.cloudflare.com") {
      const { secret, response } = JSON.parse(options.body);
      if (secret !== "turnstile-secret") return answer(200, { success: false });
      const says = this.turnstile(response);
      if (says === "down") throw new TypeError("fetch failed");
      return answer(200, says);
    }
    if (url.href === "https://token.actions.githubusercontent.com/.well-known/jwks") {
      this.askedForKeys++;
      if (this.fail("keys")) return answer(500, {});
      const key = actionsKeys.publicKey.export({ format: "jwk" });
      return answer(200, { keys: [{ ...key, kid: this.actionsKey, use: "sig", alg: "RS256" }] });
    }
    if (url.hostname === "raw.githubusercontent.com") return answer(200, this.files().get("authors.toml"));
    if (url.hostname === "github.com") return this.#exchange(JSON.parse(options.body));
    if (url.pathname === "/user") {
      const person = this.#tokens.get(headers.get("authorization")?.slice(7))?.person;
      return person ? answer(200, person) : answer(401, {});
    }
    if (url.pathname.startsWith("/applications/")) {
      this.revoked.push(JSON.parse(options.body).access_token);
      return answer(204);
    }
    return this.#asApp(url, method, headers, options);
  };

  #exchange({ client_id, client_secret, code, code_verifier, redirect_uri }) {
    const known = this.#codes.get(code);
    this.#codes.delete(code);
    const challenge = createHash("sha256").update(code_verifier ?? "").digest("base64url");
    const isRight = client_id === "client-id" && client_secret === "client-secret";
    if (!known || !isRight || known.challenge !== challenge || known.redirect !== redirect_uri) {
      return answer(200, { error: "bad_verification_code" });
    }
    const token = `ghu_${randomBytes(12).toString("hex")}`;
    this.#tokens.set(token, { person: known.person });
    return answer(200, { access_token: token });
  }

  #isApp(headers) {
    const [head, body, signature] = (headers.get("authorization") ?? "").slice(7).split(".");
    const { iss, iat, exp } = JSON.parse(Buffer.from(body, "base64url"));
    const time = Date.now() / 1000;
    const isSigned = verify("RSA-SHA256", Buffer.from(`${head}.${body}`), keys.publicKey, Buffer.from(signature, "base64url"));
    return isSigned && iss === "1234" && iat <= time && exp > time && exp - iat <= 600;
  }

  async #asApp(url, method, headers, options) {
    const path = url.pathname.slice(1);
    if (path.endsWith("/installation")) return this.#isApp(headers) ? answer(200, { id: 77 }) : answer(401, {});
    if (path === "app/installations/77/access_tokens") {
      if (!this.#isApp(headers)) return answer(401, {});
      const { repositories, permissions } = JSON.parse(options.body);
      const token = `ghs_${randomBytes(12).toString("hex")}`;
      this.#tokens.set(token, { repositories, permissions });
      return answer(201, { token });
    }
    const [, repository, rest] = /^repos\/([^/]+\/[^/]+)\/(.*)$/.exec(path);
    const token = this.#tokens.get(headers.get("authorization")?.slice(7));
    const may = (permission, level) =>
      token?.repositories?.length === 1 &&
      token.repositories[0] === repository.split("/")[1] &&
      (token.permissions[permission] === level || token.permissions[permission] === "write");
    if (repository === PAGES) {
      if (!may("actions", "write") || rest !== "actions/workflows/check-upload.yml/dispatches") return answer(403, {});
      if (this.fail("dispatch") === "before") return answer(500, {});
      const started = { ...JSON.parse(options.body), run: 20_000_000_000 + this.#id() };
      this.dispatched.push(started);
      return started.return_run_details ? answer(200, { workflow_run_id: started.run }) : answer(204);
    }
    if (repository !== MODS) return answer(404, {});

    const what = `${method} ${rest}`;
    this.requests.push(what);
    const failure = this.fail(what, this.requests.length);
    if (failure === "before") return answer(502, {});
    if (failure === "cut") throw new TypeError("fetch failed");
    const needed = rest.startsWith("pulls") && !rest.endsWith("/merge") ? "pull_requests" : rest.startsWith("actions") ? "actions" : "contents";
    if (!may(needed, method === "GET" ? "read" : "write")) return answer(403, {});
    const body = url.hostname === "uploads.github.com" ? options.body : options.body && JSON.parse(options.body);
    const result = await this.#inMods(method, rest, url.searchParams, body, headers);
    if (failure === "after") return answer(502, {});
    if (failure === "lost") throw new TypeError("fetch failed");
    return answer(...result);
  }

  #release(release) {
    const { id, tag_name, body, draft, assets } = release;
    return { id, tag_name, body, draft, assets: assets.map((asset) => this.#asset(asset)) };
  }

  #asset = ({ id, name, state, bytes }) => ({ id, name, state, size: bytes.length, digest: `sha256:${sha256(bytes)}` });

  #pull = (pull) => ({
    number: pull.number,
    state: pull.state,
    merged_at: pull.merged_at,
    mergeable: pull.mergeable ?? true,
    head: { sha: this.refs.get(`heads/${pull.head}`) },
  });

  async #inMods(method, path, query, body) {
    const [, kind, key] = /^([^/]+)\/?(.*)$/.exec(path);
    const by = (list, id) => list.find((item) => item.id === Number(id));
    const missing = [404, {}];
    if (kind === "git") {
      const [, type, name] = /^(refs?|commits|trees)\/?(.*)$/.exec(key);
      if (type === "ref") return this.refs.has(name) ? [200, { object: { sha: this.refs.get(name) } }] : missing;
      if (type === "commits" && method === "GET") return [200, { tree: { sha: this.#objects.get(name).tree } }];
      if (type === "commits") return [201, { sha: this.#store({ kind: "commit", ...body }) }];
      if (type === "trees" && method === "POST") {
        const files = new Map(this.#objects.get(body.base_tree).files);
        for (const { path: file, content } of body.tree) files.set(file, content);
        return [201, { sha: this.#store({ kind: "tree", files }) }];
      }
      if (type === "trees") return [200, this.#list(name)];
      if (method === "POST") {
        const ref = body.ref.replace("refs/", "");
        if (this.refs.has(ref)) return [422, {}];
        this.refs.set(ref, body.sha);
        return [201, {}];
      }
      if (!this.refs.has(name)) return [422, {}];
      if (method === "PATCH") this.refs.set(name, body.sha);
      if (method === "DELETE") {
        this.refs.delete(name);
        for (const pull of this.pulls) if (`heads/${pull.head}` === name && pull.state === "open") pull.state = "closed";
      }
      return [method === "DELETE" ? 204 : 200, {}];
    }
    if (kind === "contents") {
      const { files } = this.#objects.get(this.#objects.get(query.get("ref")).tree);
      if (files.has(key)) return [200, files.get(key)];
      const inside = [...files.keys()].filter((file) => file.startsWith(`${key}/`)).map((file) => ({ name: file.slice(key.length + 1) }));
      return inside.length ? [200, inside] : missing;
    }
    if (kind === "releases") {
      const [first, second] = key.split("/");
      if (first === "assets") {
        const release = this.releases.find(({ assets }) => by(assets, second));
        if (!release) return missing;
        if (method === "GET") return [200, this.#asset(by(release.assets, second))];
        release.assets = release.assets.filter((asset) => asset.id !== Number(second));
        return [204];
      }
      if (!key && method === "GET") return [200, this.releases.map((release) => this.#release(release)).reverse()];
      if (!key) {
        if (!body.draft) this.refs.set(`tags/${body.tag_name}`, this.refs.get("heads/main"));
        this.releases.push({ id: this.#id(), assets: [], ...body });
        return [201, this.#release(this.releases.at(-1))];
      }
      const release = by(this.releases, first);
      if (!release) return missing;
      if (second === "assets") {
        const name = query.get("name");
        if (body.knownLength === undefined) return [400, {}];
        if (release.assets.some((asset) => asset.name === name)) return [422, {}];
        release.assets.push({ id: this.#id(), name, state: "uploaded", bytes: this.damage(await bytesOf(body)) });
        return [201, this.#asset(release.assets.at(-1))];
      }
      if (method === "DELETE") this.releases = this.releases.filter((other) => other !== release);
      if (method === "PATCH") {
        if (release.draft && body.draft === false) this.refs.set(`tags/${release.tag_name}`, this.refs.get("heads/main"));
        Object.assign(release, body);
      }
      return method === "DELETE" ? [204] : [200, this.#release(release)];
    }
    if (kind === "pulls") {
      if (!key && method === "GET") {
        const head = query.get("head").split(":")[1];
        return [200, this.pulls.filter((pull) => pull.head === head).map(this.#pull)];
      }
      if (!key) {
        if (!this.refs.has(`heads/${body.head}`) || body.body.length > 65536) return [422, {}];
        if (this.pulls.some((pull) => pull.head === body.head && pull.state === "open")) return [422, {}];
        this.pulls.push({ number: this.#id(), state: "open", merged_at: null, ...body });
        return [201, this.#pull(this.pulls.at(-1))];
      }
      const pull = this.pulls.find(({ number }) => number === Number(key.split("/")[0]));
      if (!pull) return missing;
      if (method === "GET") return [200, this.#pull(pull)];
      if (!this.mayMerge || body.sha !== this.refs.get(`heads/${pull.head}`)) return [405, {}];
      this.merge(pull);
      return [200, { merged: true }];
    }
    if (kind === "actions") return [200, { workflow_runs: this.runs.filter(({ head_sha }) => head_sha === query.get("head_sha")) }];
    throw new Error(`nobody thought of ${method} ${path}`);
  }

  #list(sha) {
    const object = this.#objects.get(sha);
    const files = object.kind === "commit" ? this.#objects.get(object.tree).files : object.files;
    const tree = new Map();
    for (const [path, content] of files) {
      const [first, ...rest] = path.split("/");
      if (!rest.length) tree.set(first, { path: first, type: "blob" });
      else {
        const inside = tree.get(first)?.files ?? new Map();
        inside.set(rest.join("/"), content);
        tree.set(first, { path: first, type: "tree", files: inside });
      }
    }
    return {
      truncated: false,
      tree: [...tree.values()].map(({ path, type, files: inside }) => ({ path, type, sha: inside && this.#store({ kind: "tree", files: inside }) })),
    };
  }

  merge(pull) {
    this.push(Object.fromEntries(this.files(`heads/${pull.head}`)));
    Object.assign(pull, { state: "closed", merged_at: "2026-12-22T13:00:00Z" });
  }

  /** Lets the checks of patchbay-mods end for a pull request. */
  finishChecks(pull, conclusions = ["success", "success"]) {
    const head_sha = this.refs.get(`heads/${pull.head}`);
    ["check.yml", "files.yml"].forEach((file, index) => {
      const conclusion = conclusions[index];
      if (conclusion === undefined) return;
      this.runs.push({ id: this.#id(), path: `.github/workflows/${file}`, head_sha, status: conclusion ? "completed" : "in_progress", conclusion });
    });
  }
}

export const AUTHORS = `# Who may submit mods.

patchbay = { TwoPlayz = 47205311 }
kim = { kim = 500, "kims-friend" = 501 } # two people
gone = {}
`;

/** Everything a test needs. The clock stands still until `wait` moves it. */
export function world({ files = {}, settings = {} } = {}) {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: START });
  forgetTokens();
  forgetKeys();
  const github = new FakeGitHub({
    "authors.toml": AUTHORS,
    "registry.toml": "",
    "mods/patchbay.hello_stage/1.0.0.toml": "",
    "mods/left.over/1.0.0.toml": "",
    "mods/kim.lights/1.0.0-RC.1.toml": "",
    ...files,
  });
  mock.method(globalThis, "fetch", github.fetch);
  const logs = [];
  mock.method(console, "log", (line) => logs.push(line));
  const env = {
    DB: fakeD1(),
    FILES: fakeKv(),
    SITE_ORIGIN: SITE,
    SITE_PATH: "/PatchbaySite/",
    MODS_REPOSITORY: MODS,
    SITE_REPOSITORY: PAGES,
    OWNER_ID: OWNER,
    TURNSTILE_ACTION: "upload",
    AUTO_MERGE: "off",
    SIGNING_KEY: "a key for tests",
    TURNSTILE_SECRET: "turnstile-secret",
    GITHUB_APP_ID: "1234",
    GITHUB_APP_KEY: keys.privateKey.export({ type: "pkcs8", format: "pem" }),
    GITHUB_CLIENT_ID: "client-id",
    GITHUB_CLIENT_SECRET: "client-secret",
    ...settings,
  };
  const late = [];
  const ctx = { waitUntil: (promise) => late.push(promise) };

  const world = {
    env,
    github,
    logs,
    wait: (seconds) => mock.timers.tick(seconds * 1000),
    /** Until everything is done that goes on after an answer. */
    async rest() {
      while (late.length) await late.shift();
    },
    fetch: (path, { headers = {}, ...options } = {}) =>
      worker.fetch(new Request(SERVER + path, { redirect: "manual", duplex: "half", ...options, headers }), env, ctx),
    /** A call of the site. */
    async call(who, method, path, { headers = {}, body } = {}) {
      const response = await world.fetch(path, {
        method,
        body,
        headers: { origin: SITE, "cf-connecting-ip": who?.address ?? "192.0.2.1", ...(who && { authorization: `Bearer ${who.session}` }), ...headers },
      });
      const text = await response.text();
      return { status: response.status, headers: response.headers, data: text && JSON.parse(text) };
    },
    round: () => worker.scheduled({}, env, ctx),

    /** Goes through the whole sign-in with a browser that keeps its cookie. */
    async signIn(login, { id = login.length * 1000 + login.charCodeAt(0), since = "2020-01-01T00:00:00Z", address = `198.51.100.${id % 250}` } = {}) {
      const nonce = "0123456789abcdef0123456789abcdef";
      const from = { "cf-connecting-ip": address };
      const start = await world.fetch(`/auth/login?nonce=${nonce}`, { headers: from });
      const cookie = start.headers.get("set-cookie").split(";")[0];
      const next = new URL(github.agree(start.headers.get("location"), { id, login, created_at: since }));
      const end = await world.fetch(next.pathname + next.search, { headers: { ...from, cookie } });
      const answer = new URLSearchParams(new URL(end.headers.get("location")).hash.slice(1));
      return { login, id, address, session: answer.get("session"), answer, start, end, cookie, callback: next };
    },
    send(who, bytes = randomBytes(1000), headers = {}) {
      return world.call(who, "POST", "/api/uploads", {
        body: bytes,
        headers: { "content-type": "application/octet-stream", "content-length": String(bytes.length), "x-turnstile": "human", ...headers },
      });
    },
    /** A call of the check. `token` is the identity of its run, if it is not another one. */
    runner: (id, what, { token = github.identity(github.runOf(id)), ...options } = {}) =>
      world.fetch(`/runner/uploads/${id}/${what}`, { ...options, headers: { authorization: `Bearer ${token}` } }),
    /** What the check does. `change` is merged into a good result. */
    async check(id, change = {}, bytes = env.FILES.files.get(`file:${id}`)?.bytes) {
      return world.runner(id, "result", { method: "POST", body: JSON.stringify(goodResult(bytes, change)) });
    },
    async passed(who, mod = {}, change = {}) {
      const { data } = await world.send(who);
      const answered = await world.check(data.id, { ...change, mod: { ...goodMod, ...mod } });
      if (answered.status !== 200) throw new Error(await answered.text());
      return data.id;
    },
    async publish(who, id) {
      const answered = await world.call(who, "POST", `/api/uploads/${id}/publish`);
      await world.rest();
      return answered;
    },
    /** Asks like the site does, until the status is none in which one waits. */
    async watch(who, id, times = 60) {
      for (let time = 0; time < times; time++) {
        const { data } = await world.call(who, "GET", `/api/uploads/${id}`);
        await world.rest();
        if (!["queued", "checking", "publishing"].includes(data.status)) return data;
        world.wait(3);
      }
      return (await world.call(who, "GET", `/api/uploads/${id}`)).data;
    },
    row: (id) => env.DB.rows("SELECT * FROM uploads WHERE id = ?", id)[0],
  };
  return world;
}

export const goodMod = {
  id: "zoe.glow",
  name: "Glow",
  version: "1.0.0",
  description: "Makes the stage glow.",
  authors: ["Zoe"],
  side: "client",
  tags: ["visual"],
  hosts: [],
  website: null,
  readme: "# Glow\n\nIt glows.",
  icon: null,
};

export const goodResult = (bytes, change = {}) => ({
  format: 1,
  verdict: "passed",
  sha256: sha256(bytes),
  size: bytes.length,
  mod: goodMod,
  new_author: true,
  attention: [],
  problems: [],
  ...change,
});
