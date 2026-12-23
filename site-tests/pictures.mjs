// Takes pictures of every page and of every state of the publishing:
//
//     node site-tests/pictures.mjs <folder> [part of a name] [--live] [--widths=1280,390]
//
// It also tells what a picture does not show: errors in the console, things that the policy of a page
// forbids, pages that are wider than the screen, and links that something else lies on.

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openBrowser, pause } from "./browser.mjs";
import { mockSettings, set, start } from "./serve.mjs";

const args = process.argv.slice(2);
const [folder, only = ""] = args.filter((arg) => !arg.startsWith("--"));
const isLive = args.includes("--live");
const widths = (args.find((arg) => arg.startsWith("--widths="))?.slice(9) ?? "1280,390").split(",").map(Number);
if (!folder) throw new Error("name the folder for the pictures");
await mkdir(folder, { recursive: true });

const settings = { ...mockSettings(), isLive };
const { server, address } = await start({ port: 0, settings });
const own = await mkdtemp(join(tmpdir(), "patchbay-mod-"));
const mod = join(own, "zoe.glow-1.0.0.patchbay");
await writeFile(mod, Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(14_210)]));
const { tab, close } = await openBrowser();

/** One state at every width. `make` brings the page there. `expected` are errors that belong to it. */
async function show(name, page, make = async () => {}, change = {}, expected = []) {
  if (!name.includes(only)) return;
  for (const width of widths) {
    Object.assign(settings, { ...mockSettings(), isLive });
    settings.server.pace = 0;
    for (const [key, value] of Object.entries(change)) set(settings, key, value);
    await tab.size(width);
    await tab.go(address);
    await tab.run("sessionStorage.clear(); localStorage.clear()");
    tab.problems.length = 0;
    await tab.go(address + page);
    await make();
    await pause(450);
    await writeFile(resolve(folder, `${name}-${width}.png`), await tab.picture());
    // One icon of the mock is missing on purpose.
    const known = isLive ? expected : [...expected, "/icons/"];
    const problems = tab.problems.filter((problem) => !known.some((text) => problem.includes(text)));
    const wide = await tab.run(`document.documentElement.scrollWidth > innerWidth && [...document.querySelectorAll("body *")]
      .filter((one) => one.getBoundingClientRect().right > innerWidth + 1 && !one.closest(".wide, svg, .unseen"))
      .slice(0, 3).map((one) => one.tagName + "." + one.className).join(" ")`);
    if (wide !== false) problems.push(`wider than the screen: ${wide}`);
    const covered = await tab.run(`[...document.querySelectorAll("a[href]:not(.skip), button, summary")]
      .filter((one) => one.checkVisibility({ visibilityProperty: true }))
      .map((one) => {
        one.scrollIntoView({ block: "center", behavior: "instant" });
        const { left, top, width, height } = one.getClientRects()[0];
        const hit = document.elementFromPoint(left + width / 2, top + height / 2);
        return !hit || one.contains(hit) || hit.contains(one) ? "" : one.textContent.trim() + " below " + hit.outerHTML.slice(0, 40);
      }).filter(Boolean).join(", ")`);
    if (covered) problems.push(`cannot be clicked: ${covered}`);
    if (problems.length) process.exitCode = 1;
    console.log(`${problems.length ? "BAD" : "ok "} ${name}-${width}${problems.map((problem) => `\n      ${problem}`).join("")}`);
  }
}

const listed = () => tab.until(`!document.querySelector(".pending")`, "the list");
const write = (text) => async () => {
  await listed();
  await tab.run(`{ const field = document.querySelector("#search"); field.value = ${JSON.stringify(text)}; field.dispatchEvent(new Event("input")); }`);
};
/** The first page once the newest release is known. The hash, the first step and the tools have to fit its file. */
const offers = (file, step, hasTools) => async () => {
  await listed();
  await tab.until(`document.querySelector("#download").href.endsWith("/${file}")`, file);
  const shown = await tab.run(`[
    document.querySelector("#hash-command").textContent,
    [...document.querySelectorAll(".steps > li")].find((one) => !one.hidden).querySelector("h3").textContent,
    !document.querySelector("#tools").hidden,
  ].join(", ")`);
  const expected = [`Get-FileHash ${file}`, step, hasTools].join(", ");
  if (shown !== expected) tab.problems.push(`shows "${shown}" instead of "${expected}"`);
};
const said = (text) => tab.until(`document.querySelector("#stage h2")?.textContent === ${JSON.stringify(text)}`, text);

async function signIn() {
  await said("Sign in to start");
  await tab.press("Sign in");
  await said("Choose the file");
}
async function choose() {
  await signIn();
  await tab.choose("#stage input[type=file]", mod);
  await said("Check this file?");
}
async function send() {
  await choose();
  await tab.press("Check this file");
}
const ends = (text) => async () => {
  await send();
  await said(text);
};
const passes = ends("The check found nothing wrong");
async function publish() {
  await passes();
  await tab.press("Publish");
  await said("Now it waits for a maintainer");
}

try {
  const answered = async () => {
    await listed();
    await tab.until(`!/The button opens/.test(document.querySelector("#release").textContent)`, "the release");
  };
  await show("index", "index.html", isLive ? answered : offers("Patchbay.exe", "Download Patchbay", true), {}, isLive ? ["404"] : []);
  await show("mods", "mods.html", listed);
  const live = ["patchbay.highway_colors", "patchbay.hello_stage", "patchbay.loading_tips"];
  const made = ["ann.neon_frets", "otto.stream_overlay", "ravi.double_notes", "long_tail.everything", "bo.easy_streaks"];
  for (const id of isLive ? live : made) {
    await show(`mod-${id.split(".")[1]}`, `mods.html#${id}`, () => tab.until(`document.querySelector("#mod .readme, #mod .detail > div > .quiet:only-child")`, id));
  }
  await show("mod-missing", "mods.html#no.body_here", () => tab.until(`document.querySelector("#mod .empty")`), {}, ["404"]);
  await show("help", "help.html");
  await show("404", "no/such/page", undefined, {}, ["404"]);

  if (!isLive) {
    await show("index-old-release", "index.html", offers("Patchbay.zip", "Unpack the zip file", false), { release: "old" });
    await show("index-no-release", "index.html", listed, { release: "none", list: "empty" }, ["404"]);
    await show("index-failed", "index.html", listed, { release: "failed", list: "failed" }, ["403", "503"]);
    await show("mods-search", "mods.html", write("chat"));
    await show("mods-nothing", "mods.html", write("piano"));
    await show("mods-empty", "mods.html", listed, { list: "empty" });
    await show("mods-failed", "mods.html", listed, { list: "failed" }, ["503"]);
    await show("publish-closed", "publish.html", undefined, { api: "no" });
    await show("publish-1-signed-out", "publish.html", () => said("Sign in to start"));
    await show("publish-2-choose", "publish.html", signIn);
    await show("publish-2-used-up", "publish.html", signIn, { left: "0" });
    await show("publish-2-chosen", "publish.html", choose);
    await show("publish-2-refused", "publish.html", async () => {
      await choose();
      set(settings, "refuse", "429");
      await tab.press("Check this file");
      await tab.until(`/last hour/.test(document.querySelector("#stage").textContent)`, "the refusal");
    }, {}, ["429"]);
    await show("publish-3-checking", "publish.html", async () => {
      settings.server.pace = 99;
      await ends("The check starts soon")();
      settings.server.uploads[0].status = "checking";
      await said("Your mod is being checked");
    });
    await show("publish-4-passed", "publish.html", passes);
    await show("publish-4-needs-fix", "publish.html", ends("Your mod needs a fix"), { next: "needs_fix" });
    await show("publish-4-unreadable", "publish.html", ends("Your mod needs a fix"), { next: "unreadable" });
    await show("publish-4-blocked", "publish.html", ends("This file is refused"), { next: "blocked" });
    await show("publish-4-failed", "publish.html", ends("The check did not work"), { next: "failed" });
    await show("publish-5-waiting", "publish.html", publish);
    await show("publish-6-published", "publish.html", async () => {
      await signIn();
      await tab.press("Show");
      await said("Your mod is on the list");
    });
  }
} finally {
  await close();
  server.closeAllConnections();
  server.close();
  await rm(own, { recursive: true });
}
