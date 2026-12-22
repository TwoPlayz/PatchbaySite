// What setup.mjs does. `tools` is the way to everything outside, so that the tests can try all of it.
// Each step first looks whether it was done already, so stopping half-way does no harm.

import { createPrivateKey, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { appProof } from "./src/crypto.js";
import { now } from "./src/settings.js";

const FILES = "patchbay-uploads-files";
const WIDGET = "Patchbay uploads";
const CONFIG = "server/wrangler.json";
const WORKFLOW = ".github/workflows/check-upload.yml";
const SITE_CONFIG = "site/js/config.js";
/** Nothing secret: the account at Cloudflare, the key of Turnstile that everybody may see, the App's name. */
const NOTES = "server/.wrangler/setup.json";
const APP_SECRETS = ["GITHUB_APP_ID", "GITHUB_APP_KEY", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"];

/** For people. Everything else that is thrown is a mistake in here. */
export class Stop extends Error {}

export async function setUp(tools) {
  const { say } = tools;
  const settings = JSON.parse(tools.read(CONFIG));
  const notes = JSON.parse(tools.read(NOTES) ?? "{}");
  const remember = (more) => tools.write(NOTES, `${JSON.stringify(Object.assign(notes, more), null, 2)}\n`);

  say("1 of 6  Looking for the two repositories at GitHub");
  await findRepositories(tools, settings.vars);

  say("2 of 6  Signing in to Cloudflare");
  remember({ account: await signIn(tools, notes.account) });

  say("3 of 6  Making the database and the place for files");
  await makeStorage(tools, settings.d1_databases[0].database_name);

  say("4 of 6  Putting the server online");
  const address = await deploy(tools);
  say(`        ${address}`);

  say("5 of 6  Turnstile, which keeps bots out");
  const known = JSON.parse(run(tools, ["secret", "list"], "Looking for the secrets")).map(({ name }) => name);
  const siteKey = await makeTurnstile(tools, settings.vars, known, notes.siteKey);
  remember({ siteKey });
  if (!known.includes("SIGNING_KEY")) await putSecrets(tools, { SIGNING_KEY: randomBytes(32).toString("base64url") });

  say("6 of 6  The GitHub App, which starts checks and makes pull requests");
  if (!APP_SECRETS.every((name) => known.includes(name))) {
    const app = await makeApp(tools, settings.vars, address);
    remember({ app: app.slug, isInstalled: false });
    await putSecrets(tools, app.secrets, app.slug);
    await install(tools, settings.vars, app);
    remember({ isInstalled: true });
  } else if (!notes.isInstalled) {
    // Its key is only at Cloudflare now, so we cannot look ourselves.
    if (notes.app) tools.open(installPage(notes.app));
    await tools.ask(`Install the App for ${names(settings.vars)}, if you did not yet. Then press Enter. `);
    remember({ isInstalled: true });
  }

  tools.write(WORKFLOW, withServer(tools.read(WORKFLOW), address));
  await tryServer(tools, settings.vars, address);
  // Last: with this the site opens the uploads.
  tools.write(SITE_CONFIG, withUploads(tools.read(SITE_CONFIG), address, siteKey));
  say(`
Done. One thing is left: commit and push ${SITE_CONFIG}, ${CONFIG} and
${WORKFLOW}. There are no secrets in them.
After that people can upload mods.`);
}

/** Lets an account upload again that was blocked twice. */
export async function allow(tools, account) {
  if (!/^[1-9][0-9]{0,15}$/.test(account ?? "")) {
    throw new Stop("Give the number of the GitHub account: node setup.mjs allow 12345678\nhttps://api.github.com/users/<name> shows it as \"id\".");
  }
  const notes = JSON.parse(tools.read(NOTES) ?? "{}");
  await signIn(tools, notes.account);
  const { database_name } = JSON.parse(tools.read(CONFIG)).d1_databases[0];
  const command = `UPDATE blocked SET forgiven = 1 WHERE user_id = ${account} AND forgiven = 0 RETURNING upload`;
  const [{ results }] = JSON.parse(run(tools, ["d1", "execute", database_name, "--remote", "--json", "--command", command], "Changing the database"));
  tools.say(results.length ? `The account ${account} can upload again.` : `The account ${account} was not blocked.`);
}

/** The output of wrangler. Shows what it said if it did not work, except where that could be a secret. */
function run(tools, args, what, { isSecret = false, ...options } = {}) {
  const { isOk, output, error } = tools.wrangler(args, options);
  if (!isOk) throw new Stop(`${what} did not work.${isSecret ? "" : `\n${error}${output}`}\nRun this again to go on from here.`);
  return output;
}

const repositories = ({ MODS_REPOSITORY, SITE_REPOSITORY }) => [MODS_REPOSITORY, SITE_REPOSITORY];
const names = (vars) => repositories(vars).map((name) => name.split("/")[1]).join(" and ");
const installPage = (slug) => `https://github.com/apps/${slug}/installations/new`;

async function askGitHub(tools, path, options = {}) {
  const headers = { accept: "application/vnd.github+json", "user-agent": "patchbay-setup", "x-github-api-version": "2022-11-28", ...options.headers };
  return tools.fetch(`https://api.github.com/${path}`, { ...options, headers });
}

async function findRepositories(tools, vars) {
  for (const name of repositories(vars)) {
    const response = await askGitHub(tools, `repos/${name}`);
    if (response.status === 404) throw new Stop(`${name} is not at GitHub yet, or not public. Publish it first.`);
    if (!response.ok) throw new Stop(`GitHub does not answer right now (${response.status}). Try it again later.`);
    const { owner } = await response.json();
    if (String(owner.id) !== vars.OWNER_ID) throw new Stop(`${name} belongs to another account than OWNER_ID in ${CONFIG} says.`);
  }
  const workflow = await askGitHub(tools, `repos/${vars.SITE_REPOSITORY}/contents/${WORKFLOW}?ref=main`);
  if (!workflow.ok) throw new Stop(`${WORKFLOW} is not on main of ${vars.SITE_REPOSITORY} yet. Push it first.`);
}

async function signIn(tools, known) {
  const look = () => {
    const { isOk, output } = tools.wrangler(["whoami", "--json"]);
    return isOk ? JSON.parse(output).accounts : null;
  };
  let accounts = look();
  if (!accounts) {
    tools.say("        Your browser opens. Sign in, or make an account: the free plan is enough. Then allow wrangler.");
    tools.wrangler(["login"], { isShown: true });
    accounts = look();
  }
  if (!accounts?.length) throw new Stop("You are not signed in to Cloudflare. Run this again.");
  let account = accounts.find(({ id }) => id === known) ?? (accounts.length === 1 ? accounts[0] : null);
  while (!account) {
    accounts.forEach(({ name }, index) => tools.say(`        ${index + 1}  ${name}`));
    account = accounts[Number(await tools.ask("Which account? Its number: ")) - 1];
  }
  tools.useAccount(account.id);
  return account.id;
}

async function makeStorage(tools, database) {
  const find = (list, isIt, key) => () => JSON.parse(run(tools, list, "Asking Cloudflare")).find(isIt)?.[key];
  const make = (look, args) => {
    const known = look();
    if (known) return known;
    // Wrangler would write it into wrangler.json in its own way.
    run(tools, [...args, "--update-config=false"], "Making it");
    const made = look();
    if (!made) throw new Stop("Cloudflare does not show it yet. Run this again in a minute.");
    return made;
  };
  const databaseId = make(find(["d1", "list", "--json"], ({ name }) => name === database, "uuid"), ["d1", "create", database]);
  const filesId = make(find(["kv", "namespace", "list"], ({ title }) => title === FILES, "id"), ["kv", "namespace", "create", FILES]);
  tools.write(CONFIG, withIds(tools.read(CONFIG), databaseId, filesId));
  run(tools, ["d1", "migrations", "apply", database, "--remote", "--force"], "Preparing the database");
}

/** Replaces only the two texts, so that the rest of the file stays as somebody wrote it. */
export function withIds(text, databaseId, filesId) {
  const changed = text
    .replace(/("database_id": )"[^"]*"/, (_, name) => name + JSON.stringify(databaseId))
    .replace(/("binding": "FILES",\s*"id": )"[^"]*"/, (_, name) => name + JSON.stringify(filesId));
  const { d1_databases, kv_namespaces } = JSON.parse(changed);
  if (d1_databases[0].database_id !== databaseId || kv_namespaces[0].id !== filesId) throw new Stop(`${CONFIG} does not look as expected.`);
  return changed;
}

export function withServer(text, address) {
  const line = /^ {2}UPLOAD_SERVER: ".*"(?=\r?$)/m;
  if (!line.test(text)) throw new Stop(`${WORKFLOW} does not look as expected.`);
  return text.replace(line, () => `  UPLOAD_SERVER: "${address}"`);
}

export function withUploads(text, address, siteKey) {
  const lines = { api: address, turnstileSiteKey: siteKey };
  return Object.entries(lines).reduce((changed, [name, value]) => {
    const line = new RegExp(`^ {2}${name}: ".*",(?=\\r?$)`, "m");
    if (!line.test(changed)) throw new Stop(`${SITE_CONFIG} does not look as expected.`);
    return changed.replace(line, () => `  ${name}: ${JSON.stringify(value)},`);
  }, text);
}

async function deploy(tools) {
  tools.say(`        If Cloudflare asks for a workers.dev subdomain: everybody will see it. Better take something like
        "twoplayz" than your real name.`);
  const address = tools.deploy().find((target) => /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(target));
  if (!address) throw new Stop("The server is not online. Read above what wrangler says, then run this again.");
  return address;
}

async function makeTurnstile(tools, vars, known, noted) {
  const args = ["turnstile", "widget"];
  let widget;
  try {
    const widgets = JSON.parse(run(tools, [...args, "list", "--json"], "Asking for Turnstile"));
    const domain = new URL(vars.SITE_ORIGIN).hostname;
    widget = widgets.find(({ name }) => name === WIDGET);
    if (widget && known.includes("TURNSTILE_SECRET")) return widget.sitekey;
    const how = widget ? ["get", widget.sitekey] : ["create", WIDGET, "--domain", domain, "--mode", "managed"];
    widget = JSON.parse(run(tools, [...args, ...how, "--json"], "Making the Turnstile widget", { isSecret: true }));
    if (!widget.sitekey || !widget.secret) throw new Stop("Cloudflare did not give the keys.");
  } catch (error) {
    if (noted && known.includes("TURNSTILE_SECRET")) return noted;
    tools.say(`        This has to be done by hand. ${error instanceof Stop ? error.message.split("\n")[0] : "Cloudflare's answer was strange."}
        Open https://dash.cloudflare.com/?to=/:account/turnstile and add a widget:
        name "${WIDGET}", hostname "${new URL(vars.SITE_ORIGIN).hostname}", mode "Managed".`);
    let siteKey;
    do siteKey = (await tools.ask("Its site key: ")).trim();
    while (!/^[A-Za-z0-9_-]{10,100}$/.test(siteKey));
    // Wrangler asks for it itself and does not show it.
    tools.say("        Now its secret key:");
    run(tools, ["secret", "put", "TURNSTILE_SECRET"], "Keeping the secret key", { isShown: true });
    return siteKey;
  }
  await putSecrets(tools, { TURNSTILE_SECRET: widget.secret });
  return widget.sitekey;
}

/** They go straight to Cloudflare: not onto the screen, and into no file. */
async function putSecrets(tools, secrets, app) {
  for (let time = 1; time <= 5; time++) {
    if (tools.wrangler(["secret", "bulk"], { input: JSON.stringify(secrets) }).isOk) return;
    if (time < 5) await tools.ask("Cloudflare did not take the secrets. Press Enter to try it again. ");
  }
  const rest = app ? `\nThe App is of no use without them: delete it at https://github.com/settings/apps/${app} first.` : "";
  throw new Stop(`Cloudflare does not take the secrets. Run this again later.${rest}`);
}

export const manifestOf = (vars, address, redirect) => ({
  name: "Patchbay Uploads",
  url: `${vars.SITE_ORIGIN}${vars.SITE_PATH}`,
  description: "Signs people in who upload mods for Patchbay, and submits their mods. It cannot do anything in your account.",
  // People can only sign in with an App that is public.
  public: true,
  redirect_url: redirect,
  callback_urls: [`${address}/auth/callback`],
  hook_attributes: { url: address, active: false },
  default_events: [],
  default_permissions: { contents: "write", pull_requests: "write", actions: "write" },
});

async function makeApp(tools, vars, address) {
  tools.say(`        Your browser opens. Sign in to GitHub as ${vars.SITE_REPOSITORY.split("/")[0]} and press "Create GitHub App".`);
  const code = await waitForCode(tools, (redirect) => manifestOf(vars, address, redirect));
  const response = await askGitHub(tools, `app-manifests/${code}/conversions`, { method: "POST" });
  const app = response.ok ? await response.json() : {};
  const byHand = "Delete the new App at https://github.com/settings/apps, then run this again.";
  if (!app.pem || !app.client_secret || !/^[a-z0-9-]+$/.test(app.slug)) throw new Stop(`GitHub did not give the keys of the App. ${byHand}`);
  if (String(app.owner?.id) !== vars.OWNER_ID) throw new Stop(`The App was made with another account. ${byHand}`);
  return {
    slug: app.slug,
    secrets: {
      GITHUB_APP_ID: String(app.id),
      // The Worker can only read this form of a key.
      GITHUB_APP_KEY: createPrivateKey(app.pem).export({ type: "pkcs8", format: "pem" }),
      GITHUB_CLIENT_ID: app.client_id,
      GITHUB_CLIENT_SECRET: app.client_secret,
    },
  };
}

/** A page on this computer that brings the browser to GitHub, and to which GitHub sends it back. */
function waitForCode(tools, manifest) {
  const state = randomBytes(24).toString("hex");
  const nonce = randomBytes(16).toString("base64");
  const escaped = (text) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  return new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const own = `127.0.0.1:${server.address().port}`;
      const answer = (status, body) => {
        response.writeHead(status, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; form-action https://github.com; frame-ancestors 'none'`,
        });
        response.end(`<!doctype html><title>Patchbay</title>${body}`);
      };
      // A website could give this computer a name of its own to look at the page.
      if (request.method !== "GET" || request.headers.host !== own) return answer(400, "Wrong address.");
      const { pathname, searchParams } = new URL(request.url, `http://${own}`);
      if (pathname === "/") {
        const text = escaped(JSON.stringify(manifest(`http://${own}/done`)));
        const form = `<form method="post" action="https://github.com/settings/apps/new?state=${state}"><input type="hidden" name="manifest" value="${text}"><button>Go to GitHub</button></form>`;
        return answer(200, `${form}<script nonce="${nonce}">document.forms[0].submit()</script>`);
      }
      const code = searchParams.get("code") ?? "";
      if (pathname !== "/done" || searchParams.get("state") !== state || !/^[A-Za-z0-9_-]{8,200}$/.test(code)) return answer(404, "There is nothing here.");
      answer(200, "<p>The App is there. Go back to the other window.");
      resolve(code);
      // At once, the browser would sometimes only show that the connection broke.
      setTimeout(() => server.close(() => {}).closeAllConnections(), 1000);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const page = `http://127.0.0.1:${server.address().port}/`;
      tools.say(`        If it does not: ${page}`);
      tools.open(page);
    });
  });
}

async function install(tools, vars, { slug, secrets }) {
  tools.say(`        Now install it. Choose "Only select repositories", and there ${names(vars)}.
        If the browser does not open: ${installPage(slug)}`);
  tools.open(installPage(slug));
  for (let time = 0; time < 200; time++) {
    const headers = { authorization: `Bearer ${await appProof(secrets.GITHUB_APP_ID, secrets.GITHUB_APP_KEY, now())}` };
    const found = await Promise.all(repositories(vars).map((name) => askGitHub(tools, `repos/${name}/installation`, { headers }).catch(() => ({}))));
    if (found.every(({ ok }) => ok)) {
      const { repository_selection } = await found[0].json();
      if (repository_selection === "all") tools.say("        It can reach all your repositories now. It only needs the two: you can change that at GitHub.");
      return;
    }
    await tools.wait(3000);
  }
  throw new Stop(`The App is not installed for ${names(vars)} yet. Run this again to go on from here.`);
}

/** Not signed in is the right answer. Before all secrets are there, it is another one. */
async function tryServer(tools, vars, address) {
  for (let time = 0; time < 20; time++) {
    const response = await tools.fetch(`${address}/api/me`, { headers: { origin: vars.SITE_ORIGIN } }).catch(() => null);
    if (response?.status === 401) return;
    await tools.wait(3000);
  }
  throw new Stop(`The server at ${address} does not answer as it should. New addresses can need some minutes: run this again then.`);
}
