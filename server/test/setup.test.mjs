// The whole setup against a Cloudflare, a GitHub and a browser that are made up. Nothing here goes online.

import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { get } from "node:http";
import { test } from "node:test";
import { Stop, allow, setUp, withIds, withServer, withUploads } from "../setup-steps.mjs";
import { isReady } from "../src/settings.js";

const real = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const ADDRESS = "https://patchbay-uploads.twoplayz.workers.dev";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
// GitHub gives the old form, which the Worker cannot read.
const pem = privateKey.export({ type: "pkcs1", format: "pem" });
const SECRETS = ["turnstile-secret-value", "client-secret-value", "webhook-secret-value", pem.split("\n")[5]];

const answer = (status, data) => new Response(JSON.stringify(data), { status });

function world() {
  const cloud = { accounts: [{ id: "acc1", name: "Someone" }], isSignedIn: false, databases: [], namespaces: [], widgets: [], secrets: {}, migrated: 0, deployed: 0, hasTurnstile: true };
  const hub = { exists: true, hasWorkflow: true, app: null, installed: [], owner: 47205311, selection: "selected" };
  const files = {
    "server/wrangler.json": real("server/wrangler.json"),
    ".github/workflows/check-upload.yml": real(".github/workflows/check-upload.yml"),
    "site/js/config.js": withUploads(real("site/js/config.js"), "", ""),
  };
  const w = { cloud, hub, files, said: [], opened: [], asked: [], commands: [], answers: [], stopAt: null };

  const ok = (output = "") => ({ isOk: true, output: typeof output === "string" ? output : JSON.stringify(output), error: "" });
  const no = (error) => ({ isOk: false, output: "", error });
  const wrangler = (args, { input } = {}) => {
    const command = args.join(" ");
    w.commands.push(command);
    if (w.stopAt && command.startsWith(w.stopAt)) return no("Cloudflare is down");
    const has = (...words) => words.every((word, index) => args[index] === word);
    if (has("whoami")) return cloud.isSignedIn ? ok({ loggedIn: true, email: "someone@example.com", accounts: cloud.accounts }) : no("");
    if (has("login")) return (cloud.isSignedIn = !w.refusesLogin), ok();
    if (!cloud.isSignedIn || !w.account) return no("not signed in");
    if (has("d1", "list")) return ok(cloud.databases);
    if (has("d1", "create")) return cloud.databases.push({ name: args[2], uuid: `uuid-of-${args[2]}` }), ok("noise");
    if (has("kv", "namespace", "list")) return ok(cloud.namespaces);
    if (has("kv", "namespace", "create")) return cloud.namespaces.push({ title: args[3], id: "f".repeat(32) }), ok("noise");
    if (has("d1", "migrations", "apply")) return cloud.migrated++, ok();
    if (has("d1", "execute")) return w.executed = args.at(-1), ok([{ results: w.blocked ?? [] }]);
    if (has("secret", "list")) return ok(Object.keys(cloud.secrets).map((name) => ({ name, type: "secret_text" })));
    if (has("secret", "bulk")) return Object.assign(cloud.secrets, JSON.parse(input)), ok();
    if (has("secret", "put")) return (cloud.secrets[args[2]] = "typed by hand"), ok();
    if (has("turnstile") && !cloud.hasTurnstile) return no("missing permission");
    if (has("turnstile", "widget", "list")) return ok(cloud.widgets.map(({ secret, ...rest }) => rest));
    if (has("turnstile", "widget", "get")) return ok(cloud.widgets.find(({ sitekey }) => sitekey === args[3]));
    if (has("turnstile", "widget", "create")) {
      cloud.widgets.push({ name: args[3], sitekey: "0x4AAAAAAAsitekey", secret: SECRETS[0], domains: [args[5]] });
      return ok(cloud.widgets.at(-1));
    }
    throw new Error(`nobody thought of ${command}`);
  };

  const hubFetch = async (address, { method = "GET", headers } = {}) => {
    const url = new URL(address);
    if (url.origin === ADDRESS) return answer(isReady(cloud.secrets) && headers.origin === "https://twoplayz.github.io" ? 401 : 503, {});
    assert.equal(url.origin, "https://api.github.com");
    const path = url.pathname.slice(1);
    if (path.startsWith("app-manifests/")) {
      assert.deepEqual([method, path], ["POST", "app-manifests/code-from-github/conversions"]);
      return answer(201, { id: 1234, slug: "patchbay-uploads", owner: { id: hub.owner }, pem, client_id: "Iv1.id", client_secret: SECRETS[1], webhook_secret: SECRETS[2] });
    }
    const [, name, rest] = /^repos\/([^/]+\/[^/]+)\/?(.*)$/.exec(path);
    if (rest === "installation") {
      const [head, body, signature] = headers.authorization.slice(7).split(".");
      assert.ok(verify("RSA-SHA256", Buffer.from(`${head}.${body}`), publicKey, Buffer.from(signature, "base64url")));
      return hub.installed.includes(name) ? answer(200, { id: 7, repository_selection: hub.selection }) : answer(404, {});
    }
    if (rest) return answer(hub.hasWorkflow ? 200 : 404, {});
    return answer(hub.exists ? 200 : 404, { owner: { id: 47205311 } });
  };

  /** Does what the owner does. */
  const open = async (address) => {
    w.opened.push(address);
    if (address.startsWith("https://github.com/apps/")) {
      if (!w.forgetsInstall) hub.installed = ["TwoPlayz/patchbay-mods", "TwoPlayz/PatchbaySite"];
      return;
    }
    const page = await (await fetch(address)).text();
    const [, action] = /action="([^"]+)"/.exec(page);
    const manifest = JSON.parse(/value="([^"]+)"/.exec(page)[1].replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&amp;", "&"));
    hub.app = { action, manifest };
    const state = new URL(action).searchParams.get("state");
    // Others who find the page cannot give us a code.
    for (const wrong of [`?code=code-from-somebody`, `?code=code-from-somebody&state=wrong`, `?code=../../x&state=${state}`, `?state=${state}`]) {
      assert.equal((await fetch(manifest.redirect_url + wrong)).status, 404);
    }
    const renamed = await new Promise((resolve) => get(address, { headers: { host: "evil.example" } }, (response) => resolve(response.resume().statusCode)));
    assert.equal(renamed, 400);
    assert.equal((await fetch(`${manifest.redirect_url}?code=code-from-github&state=${state}`)).status, 200);
  };

  w.tools = {
    wrangler,
    open,
    fetch: hubFetch,
    wait: async () => void (w.waited = (w.waited ?? 0) + 1),
    say: (text) => w.said.push(text),
    useAccount: (id) => (w.account = id),
    deploy: () => (w.stopAt === "deploy" ? [] : (cloud.deployed++, [ADDRESS, "schedule: 23 * * * *"])),
    ask: async (question) => (w.asked.push(question), w.answers.shift() ?? ""),
    read: (path) => files[path],
    write: (path, text) => void (files[path] = text),
  };
  w.run = () => setUp(w.tools);
  return w;
}

test("from nothing to a server that works", async () => {
  const w = world();
  await w.run();
  assert.ok(isReady(w.cloud.secrets));
  assert.equal(w.cloud.secrets.SIGNING_KEY.length, 43);
  assert.match(w.cloud.secrets.GITHUB_APP_KEY, /^-----BEGIN PRIVATE KEY-----/);
  assert.ok(createPublicKey(w.cloud.secrets.GITHUB_APP_KEY).equals(publicKey));
  assert.deepEqual([w.cloud.migrated, w.cloud.deployed, w.asked.length], [1, 1, 0]);
  assert.deepEqual(w.cloud.widgets[0].domains, ["twoplayz.github.io"]);

  const { action, manifest } = w.hub.app;
  assert.match(action, /^https:\/\/github\.com\/settings\/apps\/new\?state=[0-9a-f]{48}$/);
  assert.equal(manifest.public, true);
  assert.equal(manifest.hook_attributes.active, false);
  assert.deepEqual(manifest.callback_urls, [`${ADDRESS}/auth/callback`]);
  assert.deepEqual(manifest.default_permissions, { contents: "write", pull_requests: "write", actions: "write" });

  const config = JSON.parse(w.files["server/wrangler.json"]);
  assert.equal(config.d1_databases[0].database_id, "uuid-of-patchbay-uploads");
  assert.equal(config.kv_namespaces[0].id, "f".repeat(32));
  assert.equal(w.files[".github/workflows/check-upload.yml"], real(".github/workflows/check-upload.yml").replace(/UPLOAD_SERVER: ".*"/, `UPLOAD_SERVER: "${ADDRESS}"`));
  assert.match(w.files["site/js/config.js"], new RegExp(`\\n  api: "${ADDRESS}",\\n`));
  assert.match(w.files["site/js/config.js"], /\n {2}turnstileSiteKey: "0x4AAAAAAAsitekey",\n/);

  // The secrets are only at Cloudflare.
  const everything = JSON.stringify([w.said, w.files, w.commands, w.asked, w.opened]);
  for (const secret of [...SECRETS, w.cloud.secrets.SIGNING_KEY, "someone@example.com"]) assert.ok(!everything.includes(secret), secret);
});

test("once more changes nothing", async () => {
  const w = world();
  await w.run();
  const before = structuredClone([w.cloud, w.files]);
  w.opened = [];
  await w.run();
  before[0].migrated++;
  before[0].deployed++;
  assert.deepEqual([w.cloud, w.files], before);
  assert.deepEqual([w.opened, w.asked], [[], []]);
});

test("stopped at each step, and then run again", async () => {
  for (const step of [
    "login", "d1 list", "d1 create", "kv namespace list", "kv namespace create", "d1 migrations", "deploy",
    "secret list", "secret bulk",
  ]) {
    const w = world();
    w.refusesLogin = step === "login";
    w.stopAt = step;
    await assert.rejects(w.run(), Stop, step);
    assert.ok(!isReady(w.cloud.secrets));
    // Uploading is not open on the site before everything works.
    assert.match(w.files["site/js/config.js"], /\n {2}api: "",\n/, step);
    w.stopAt = null;
    w.refusesLogin = false;
    await w.run();
    assert.ok(isReady(w.cloud.secrets), step);
    assert.deepEqual([w.cloud.databases.length, w.cloud.namespaces.length, w.cloud.widgets.length], [1, 1, 1], step);
  }
});

test("the App is not installed at once, or in the end", async () => {
  const w = world();
  w.forgetsInstall = true;
  await assert.rejects(w.run(), /not installed for patchbay-mods and PatchbaySite yet/);
  assert.equal(w.waited, 200);
  // Its key is out of our hands, so this time the owner has to say it.
  await w.run();
  assert.equal(w.asked.length, 1);
  assert.equal(w.opened.at(-1), "https://github.com/apps/patchbay-uploads/installations/new");
  await w.run();
  assert.equal(w.asked.length, 1);

  const all = world();
  all.hub.selection = "all";
  await all.run();
  assert.ok(all.said.some((line) => line.includes("all your repositories")));
});

test("Cloudflare does not take the keys of the App", async () => {
  const w = world();
  let times = 0;
  const { wrangler } = w.tools;
  w.tools.wrangler = (args, options) => {
    if (options?.input?.includes("GITHUB_APP_KEY") && ++times <= 5) return { isOk: false, output: options.input, error: options.input };
    return wrangler(args, options);
  };
  const error = await w.run().then(() => null, (error) => error);
  assert.match(error.message, /delete it at https:\/\/github\.com\/settings\/apps\/patchbay-uploads first/);
  for (const secret of SECRETS) assert.ok(!error.message.includes(secret) && !JSON.stringify(w.said).includes(secret));
  await w.run();
  assert.ok(isReady(w.cloud.secrets));
});

test("Turnstile by hand", async () => {
  const w = world();
  w.cloud.hasTurnstile = false;
  w.answers = ["no key", "0x4BBBBBBBsitekey"];
  await w.run();
  assert.equal(w.cloud.secrets.TURNSTILE_SECRET, "typed by hand");
  assert.match(w.files["site/js/config.js"], /"0x4BBBBBBBsitekey"/);
  const asked = w.asked.length;
  await w.run();
  assert.equal(w.asked.length, asked);
  assert.match(w.files["site/js/config.js"], /"0x4BBBBBBBsitekey"/);
});

test("what has to be there before", async () => {
  for (const [change, message] of [
    [(w) => (w.hub.exists = false), /not at GitHub yet/],
    [(w) => (w.hub.hasWorkflow = false), /Push it first/],
    [(w) => (w.files["server/wrangler.json"] = w.files["server/wrangler.json"].replace("47205311", "5")), /another account/],
  ]) {
    const w = world();
    change(w);
    await assert.rejects(w.run(), message);
    assert.deepEqual(w.commands, []);
  }
  const w = world();
  w.hub.owner = 5;
  await assert.rejects(w.run(), /made with another account/);
  assert.equal(w.cloud.secrets.GITHUB_APP_KEY, undefined);
});

test("several accounts at Cloudflare", async () => {
  const w = world();
  w.cloud.accounts.push({ id: "acc2", name: "Club" });
  w.answers = ["7", "", "2"];
  await w.run();
  assert.equal(w.account, "acc2");
  w.account = null;
  await w.run();
  assert.equal(w.account, "acc2");
  assert.equal(w.asked.length, 3);
});

test("allowing an account again", async () => {
  const w = world();
  w.cloud.isSignedIn = true;
  for (const wrong of [undefined, "", "zoe", "5; DROP TABLE uploads", "05", "-1"]) await assert.rejects(allow(w.tools, wrong), /Give the number/);
  assert.deepEqual(w.commands, []);
  w.blocked = [{ upload: "x" }];
  await allow(w.tools, "9001");
  assert.equal(w.executed, "UPDATE blocked SET forgiven = 1 WHERE user_id = 9001 AND forgiven = 0 RETURNING upload");
  assert.match(w.said.at(-1), /can upload again/);
  w.blocked = [];
  await allow(w.tools, "9001");
  assert.match(w.said.at(-1), /was not blocked/);
});

test("the files are only changed where they should", () => {
  for (const end of ["\n", "\r\n"]) {
    const workflow = real(".github/workflows/check-upload.yml").replaceAll("\r\n", "\n").replaceAll("\n", end);
    const changed = withServer(workflow, ADDRESS);
    assert.equal(changed.split(end).filter((line, index) => line !== workflow.split(end)[index]).length, workflow.includes(ADDRESS) ? 0 : 1);
    const config = real("server/wrangler.json").replaceAll("\r\n", "\n").replaceAll("\n", end);
    assert.equal(withIds(withIds(config, "a", "b"), "c", "d"), withIds(config, "c", "d"));
    const site = real("site/js/config.js").replaceAll("\r\n", "\n").replaceAll("\n", end);
    const opened = withUploads(site, "https://a.b.workers.dev", "key");
    assert.equal(opened.split(end).length, site.split(end).length);
    assert.equal(withUploads(opened, "", ""), withUploads(site, "", ""));
  }
  assert.throws(() => withUploads("export const config = {};", ADDRESS, "key"), Stop);
  assert.throws(() => withServer("env: {}", ADDRESS), Stop);
  assert.throws(() => withIds('{"d1_databases":[{}],"kv_namespaces":[{}]}', "a", "b"), Stop);
});
