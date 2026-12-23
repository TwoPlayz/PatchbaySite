// Shows the site on this computer, below the same path as on GitHub Pages, with made-up data for
// everything it asks others for:
//
//     node site-tests/serve.mjs            the mock of docs/API.md, a mock list and a mock release
//     node site-tests/serve.mjs --live     the site as it is, with the real list and GitHub
//     node site-tests/serve.mjs --port 8080
//
// http://127.0.0.1:8321/ chooses what the mock does next. Any .patchbay file that begins with "PK" will do.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { config } from "../site/js/config.js";
import { error, list, MockServer, oldRelease, release, RESULTS } from "./mock.mjs";

const SITE = fileURLToPath(new URL("../site/", import.meta.url));
export const BASE = "/PatchbaySite/";

/** From the documentation of Cloudflare Turnstile, for tests: one that always says yes, and one that asks. */
const TEST_KEYS = { no: "", yes: "1x00000000000000000000AA", asks: "3x00000000000000000000FF" };

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

/** Settings that can be changed while it runs. `old` for `release` is the one with Patchbay.zip. */
export function mockSettings() {
  return { server: new MockServer(), api: true, turnstile: "no", list: "ok", release: "ok", isLive: false };
}

/** Puts the addresses of the mock into the two files that name the real ones. */
function rewrite(path, text, settings) {
  if (settings.isLive) return text;
  if (path === "js/config.js") {
    return text
      .replace(/list: "[^"]*"/, `list: "${BASE}mock-list/v1/"`)
      .replace(/api: "[^"]*"/, `api: "${settings.api ? `${BASE}mock-api` : ""}"`)
      .replace(/turnstileSiteKey: "[^"]*"/, `turnstileSiteKey: "${TEST_KEYS[settings.turnstile]}"`);
  }
  if (path === "js/releases.js") return text.replace("https://api.github.com", `${BASE}mock-github`);
  return text;
}

async function body(request) {
  const parts = [];
  for await (const part of request) parts.push(part);
  return Buffer.concat(parts);
}

function controls(settings) {
  const link = (name, value, isOn) => `<li><a href="/set?${name}=${value}">${value}</a>${isOn ? " (now)" : ""}</li>`;
  const { server } = settings;
  return `<!DOCTYPE html><meta charset="utf-8"><title>Mock</title><style>body{font:16px sans-serif;max-width:40rem;margin:2rem auto}</style>
    <h1>Mock</h1><p><a href="${BASE}index.html">Open the site</a>, <a href="${BASE}publish.html">publish a mod</a></p>
    <h2>The next upload ends with</h2><ul>${Object.keys(RESULTS).map((name) => link("next", name, server.next === name)).join("")}</ul>
    <h2>The next call to the server is refused</h2><ul>${["401", "429", "500"].map((code) => link("refuse", code, server.refusal?.status === Number(code))).join("")}</ul>
    <h2>Uploads that are left</h2><ul>${["5", "0"].map((number) => link("left", number, server.left === Number(number))).join("")}</ul>
    <h2>Uploading is open</h2><ul>${["yes", "no"].map((is) => link("api", is, settings.api === (is === "yes"))).join("")}</ul>
    <h2>Turnstile (loads the real script of Cloudflare with a test key)</h2><ul>${Object.keys(TEST_KEYS).map((is) => link("turnstile", is, settings.turnstile === is)).join("")}</ul>
    <h2>The list</h2><ul>${["ok", "empty", "failed"].map((is) => link("list", is, settings.list === is)).join("")}</ul>
    <h2>The release</h2><ul>${["ok", "old", "none", "failed"].map((is) => link("release", is, settings.release === is)).join("")}</ul>`;
}

export function set(settings, name, value) {
  const { server } = settings;
  if (name === "next" && Object.hasOwn(RESULTS, value)) server.next = value;
  if (name === "left") server.left = Number(value);
  if (name === "api") settings.api = value === "yes";
  if (["list", "release", "turnstile"].includes(name)) settings[name] = value;
  if (name === "refuse") {
    server.refusal = {
      401: error(401, "signed_out", "Your sign-in is over. Sign in again."),
      429: error(429, "too_many", "You have uploaded 5 files in the last hour.", 1500),
      500: error(500, "internal", "Something went wrong here."),
    }[value];
  }
}

/** The answer to one request: `{ status, type, body, redirect }`. */
async function answer(request, settings) {
  const url = new URL(request.url, "http://127.0.0.1");
  const path = decodeURIComponent(url.pathname);
  if (path === "/") return { type: TYPES[".html"], body: controls(settings) };
  if (path === "/set") {
    for (const [name, value] of url.searchParams) set(settings, name, value);
    return { redirect: "/" };
  }
  if (!path.startsWith(BASE)) return missing(settings);
  const inside = path.slice(BASE.length) || "index.html";
  const json = (data, status = 200) => ({ status, type: "application/json", body: JSON.stringify(data) });

  if (inside.startsWith("mock-api/")) {
    const data = request.method === "POST" ? await body(request) : null;
    const found = settings.server.answer(request.method, inside.slice("mock-api".length), request.headers, data, url.searchParams);
    if (!found) return json({ error: { code: "not_found", message: "There is nothing here." } }, 404);
    return found.redirect ? { redirect: BASE + found.redirect } : json(found.body, found.status);
  }
  if (inside.startsWith("mock-github/")) {
    if (settings.release === "ok") return json(release(config.releases));
    if (settings.release === "old") return json(oldRelease(config.releases));
    return json({ message: "no" }, settings.release === "none" ? 404 : 403);
  }
  if (inside.startsWith("mock-list/v1/")) {
    if (settings.list === "failed") return json({}, 503);
    const name = inside.slice("mock-list/v1/".length);
    if (settings.list === "empty" && name === "mods.json") return json({ format: 1, mods: [] });
    const found = list(name);
    if (found === undefined) return json({}, 404);
    if (Buffer.isBuffer(found)) return { type: "image/png", body: found };
    return typeof found === "string" ? { type: "text/markdown; charset=utf-8", body: found } : json(found);
  }

  const file = normalize(join(SITE, inside));
  if (!file.startsWith(SITE.endsWith(sep) ? SITE : SITE + sep)) return missing(settings);
  try {
    const content = await readFile(file);
    const type = TYPES[extname(file)] ?? "application/octet-stream";
    return { type, body: type.startsWith("text/javascript") ? rewrite(inside, content.toString(), settings) : content };
  } catch {
    return missing(settings);
  }
}

/** As on GitHub Pages: the page 404.html at the address that does not exist. */
async function missing() {
  return { status: 404, type: TYPES[".html"], body: await readFile(join(SITE, "404.html")) };
}

/** Starts it. `port` 0 takes any that is free. */
export async function start({ port = 8321, settings = mockSettings() } = {}) {
  const server = createServer(async (request, response) => {
    try {
      const { status = 200, type, body: content, redirect } = await answer(request, settings);
      if (redirect) return response.writeHead(302, { Location: redirect }).end();
      response.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }).end(content);
    } catch (problem) {
      response.writeHead(500).end(String(problem));
    }
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  return { server, settings, address: `http://127.0.0.1:${server.address().port}${BASE}` };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const settings = { ...mockSettings(), isLive: process.argv.includes("--live") };
  const at = process.argv.indexOf("--port");
  const { address, server } = await start({ port: at > 0 ? Number(process.argv[at + 1]) : 8321, settings });
  console.log(`${address} (process ${process.pid}, Ctrl+C stops it)`);
  if (!settings.isLive) console.log(`http://127.0.0.1:${server.address().port}/ chooses what the mock does next`);
}
