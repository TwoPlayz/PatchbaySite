// What has to be true for every page. There is no build step that could take care of it.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { config } from "../site/js/config.js";

const SITE = fileURLToPath(new URL("../site/", import.meta.url));
const read = (name) => readFileSync(join(SITE, name), "utf8").replaceAll("\r\n", "\n");
const files = (folder = "") =>
  readdirSync(join(SITE, folder), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(`${folder}${entry.name}/`) : `${folder}${entry.name}`,
  );
const pages = files().filter((name) => name.endsWith(".html"));
const policy = (page) => /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(read(page))[1];
const allowed = (page, name) => new RegExp(`(?:^|; )${name} ([^;]*)`).exec(policy(page))?.[1].split(" ") ?? [];

test("all pages are here", () => {
  assert.deepEqual(pages.sort(), ["404.html", "help.html", "index.html", "mods.html", "publish.html"]);
});

test("nothing runs or looks different because of code inside of a page", () => {
  for (const page of pages) {
    const text = read(page);
    assert.equal(policy(page).includes("unsafe"), false, page);
    assert.match(policy(page), /^default-src 'none'; /);
    for (const directive of ["base-uri", "form-action"]) assert.equal(allowed(page, directive).length, 1, `${page}: ${directive}`);
    assert.doesNotMatch(text, /\s(?:style|on[a-z]+)="/, `${page} has a style or a listener in an element`);
    assert.doesNotMatch(text, /<style/, page);
    for (const [, code] of text.matchAll(/<script>([^]*?)<\/script>/g)) {
      const hash = `'sha256-${createHash("sha256").update(code).digest("base64")}'`;
      assert.ok(allowed(page, "script-src").includes(hash), `${page} needs ${hash} in script-src`);
    }
  }
  for (const name of files().filter((name) => name.endsWith(".js"))) {
    assert.doesNotMatch(read(name), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/, name);
  }
});

test("the pages may reach what the settings name, and nobody else", () => {
  const list = new URL(config.list).origin;
  for (const page of ["index.html", "mods.html"]) {
    assert.ok(allowed(page, "connect-src").includes(list), `${page} may not load the list`);
    assert.ok(allowed(page, "img-src").includes(list), `${page} may not show icons`);
  }
  assert.deepEqual(allowed("index.html", "connect-src"), ["'self'", list, "https://api.github.com"]);
  assert.deepEqual(allowed("mods.html", "connect-src"), ["'self'", list]);
  assert.deepEqual(allowed("help.html", "connect-src"), []);
  // The only foreign script is the one that keeps bots out.
  for (const page of pages) {
    const foreign = allowed(page, "script-src").filter((source) => source.startsWith("http"));
    assert.deepEqual(foreign, page === "publish.html" ? ["https://challenges.cloudflare.com"] : [], page);
    assert.doesNotMatch(read(page), /<script[^>]* src="https?:/, page);
  }
  assert.equal(/\/$/.test(config.api), false, "api has a slash at the end");
  assert.match(config.list, /\/$/);
});

test("every address on a page is relative or on GitHub, and leads to something", () => {
  const ids = (page) => new Set([...read(page).matchAll(/ id="([^"]+)"/g)].map(([, id]) => id));
  const known = [`https://github.com/${config.releases}`, `https://github.com/${config.mods}`];
  for (const page of pages) {
    const text = read(page);
    for (const [, address] of text.matchAll(/ (?:href|src)="([^"]*)"/g)) {
      if (address === "/PatchbaySite/" && page === "404.html") continue;
      if (/^https?:/.test(address)) {
        assert.ok(known.some((start) => address === start || address.startsWith(`${start}/`) || address.startsWith(`${start}#`)), `${page}: ${address}`);
        continue;
      }
      assert.doesNotMatch(address, /^\//, `${page}: ${address} does not work below a path`);
      const [file, id] = address.split("#");
      const target = file || page;
      assert.ok(existsSync(join(SITE, target)), `${page}: ${address}`);
      if (id) assert.ok(ids(target).has(id), `${page}: ${address}`);
    }
    assert.equal(ids(page).size, [...text.matchAll(/ id="/g)].length, `${page} has an id twice`);
    for (const [, id] of text.matchAll(/ aria-(?:labelledby|describedby)="([^"]+)"/g)) assert.ok(ids(page).has(id), `${page}: ${id}`);
  }
});

test("modules only load what is there", () => {
  for (const name of files().filter((name) => name.endsWith(".js"))) {
    for (const [, address] of read(name).matchAll(/from "([^"]+)"/g)) {
      assert.match(address, /^\.\//, name);
      assert.ok(existsSync(join(SITE, "js", address)), `${name}: ${address}`);
    }
  }
});

test("the first page has everything that its script fills in", () => {
  const text = read("index.html");
  for (const [, id] of read("js/home.js").matchAll(/\bat\("([^"]+)"\)/g)) assert.ok(text.includes(` id="${id}"`), id);
  // Before GitHub has answered, and without JavaScript, it is about the newer kind of release.
  const parts = [...text.matchAll(/ data-for="([^"]+)"( hidden)?>/g)].map(([, name, hidden]) => [name, Boolean(hidden)]);
  assert.deepEqual(parts, [["Patchbay.exe", false], ["Patchbay.zip", true], ["Patchbay.exe", false]]);
  assert.match(text, / id="tools" hidden>/);
});

test("the top and the bottom are the same everywhere, and one tab is the current one", () => {
  const part = (page, tag, name) => new RegExp(`<${tag} class="${name}">[^]*?</${tag}>`).exec(read(page))[0];
  const top = (page) => part(page, "header", "bar").replace(' aria-current="page"', "");
  for (const page of pages) {
    assert.equal(top(page), top("index.html"), page);
    assert.equal(part(page, "footer", "bottom"), part("index.html", "footer", "bottom"), page);
    const current = [...part(page, "header", "bar").matchAll(/href="([^"]+)" aria-current="page"/g)].map(([, address]) => address);
    assert.deepEqual(current, page === "404.html" ? [] : [page]);
  }
});

test("every page introduces itself", () => {
  const titles = new Set();
  for (const page of pages) {
    const text = read(page);
    const title = /<title>([^<]+)<\/title>/.exec(text)[1];
    titles.add(title);
    assert.match(title, /Patchbay/);
    assert.match(text, /<html lang="en">/);
    assert.match(text, /<meta name="description" content="[^"]{20,170}">/, page);
    assert.match(text, /rel="icon"/);
    assert.equal([...text.matchAll(/<h1/g)].length, 1, page);
    if (page === "404.html") continue;
    const image = /property="og:image" content="https:\/\/twoplayz\.github\.io\/PatchbaySite\/([^"]+)"/.exec(text)[1];
    assert.ok(existsSync(join(SITE, image)), image);
    assert.match(text, /property="og:title" content="[^"]+"/);
  }
  assert.equal(titles.size, pages.length);
});

test("pictures have a text and their real size", () => {
  for (const page of pages) {
    for (const [tag] of read(page).matchAll(/<img [^>]*>/g)) {
      const [, name] = /src="([^"]+)"/.exec(tag);
      const image = readFileSync(join(SITE, name));
      assert.match(tag, /alt="[^"]+"/, name);
      assert.match(tag, new RegExp(`width="${image.readUInt32BE(16)}" height="${image.readUInt32BE(20)}"`), name);
    }
  }
  for (const name of files()) assert.ok(statSync(join(SITE, name)).size < 400_000, `${name} is large`);
});

test("nothing personal is in a file", () => {
  // Who works on the site has a folder like this. A picture of the launcher could show it.
  for (const name of files()) assert.doesNotMatch(readFileSync(join(SITE, name), "latin1"), /[A-Z]:[\\/]Users[\\/]/i, name);
});

/** Contrast as WCAG defines it. */
function contrast(a, b) {
  const light = (colour) => {
    const parts = [1, 3, 5].map((at) => Number.parseInt(colour.slice(at, at + 2), 16) / 255);
    const [r, g, b] = parts.map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
  };
  const [x, y] = [light(a), light(b)];
  return Math.max(x, y) / Math.min(x, y);
}

test("everything can be read", () => {
  const colours = Object.fromEntries([...read("css/site.css").matchAll(/--([a-z-]+): (#[0-9a-f]{6});/g)].map(([, name, value]) => [name, value]));
  const mix = (a, b, share) =>
    `#${[1, 3, 5].map((at) => Math.round(Number.parseInt(a.slice(at, at + 2), 16) * share + Number.parseInt(b.slice(at, at + 2), 16) * (1 - share)).toString(16).padStart(2, "0")).join("")}`;
  const cables = ["accent", "good", "bad", "info", "violet", "lime"];
  for (const behind of ["background", "panel", "raised", "well"]) {
    for (const text of ["text", "muted", ...cables]) assert.ok(contrast(colours[text], colours[behind]) >= 4.5, `${text} on ${behind}`);
  }
  for (const cable of [...cables, "muted"]) {
    assert.ok(contrast(colours["on-accent"], colours[cable]) >= 4.5, cable);
    assert.ok(contrast(colours[cable], mix(colours[cable], colours.background, 0.13)) >= 4.5, `label ${cable}`);
  }
  assert.ok(contrast(colours.edge, colours.panel) >= 3);
});
