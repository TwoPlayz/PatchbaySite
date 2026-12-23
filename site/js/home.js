// The first page: the newest version of Patchbay, and three mods from the list.

import { config } from "./config.js";
import { make } from "./dom.js";
import { find, Registry } from "./registry.js";
import { newest } from "./releases.js";
import { day, size } from "./text.js";
import { button, modRow, placeholders } from "./widgets.js";

const ask = (...parts) => fetch(...parts);
const at = (id) => document.getElementById(id);

/** Storage can be forbidden. Then every page asks GitHub again. */
function kept() {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

async function showRelease() {
  const [link, text, note] = [at("download"), at("download-text"), at("release")];
  link.href = `https://github.com/${config.releases}/releases`;
  note.textContent = "Looking for the newest version";
  const answer = await newest(config.releases, { fetch: ask, storage: kept() });
  if (answer.state === "none") {
    text.textContent = "Releases on GitHub";
    note.textContent = "There is no release yet. The button opens the page where it will be.";
  } else if (answer.state === "failed") {
    note.textContent = "GitHub does not answer. The button opens the page with all versions.";
  } else {
    const { version, published, name, address, size: bytes, sha256, tools } = answer.release;
    link.href = address;
    text.textContent = "Download for Windows";
    const facts = [`Version ${version}`, published && day(new Date(published)), bytes && size(bytes), name === "Patchbay.zip" && "zip file"];
    note.textContent = facts.filter(Boolean).join(" \u00b7 ");
    at("hash-command").textContent = `Get-FileHash ${name}`;
    at("sha256").textContent = sha256 ?? "";
    at("hash").hidden = !sha256;
    if (tools) at("tools-link").href = tools;
    at("tools").hidden = !tools;
    // Only for Patchbay.zip: it has a first step of its own, and does not update itself.
    for (const part of document.querySelectorAll("[data-for]")) part.hidden = part.dataset.for !== name;
  }
}

async function showMods() {
  const place = at("mods");
  const registry = new Registry(config.list, ask);
  place.setAttribute("aria-busy", "true");
  place.replaceChildren(...placeholders(3));
  try {
    const mods = find(await registry.mods()).slice(0, 3);
    if (mods.length) place.replaceChildren(...mods.map((mod) => modRow(mod, registry)));
    else place.replaceChildren(make("li.quiet", "There is no mod on the list yet."));
  } catch {
    const again = button("Try again", { icon: "refresh", onclick: showMods });
    place.replaceChildren(make("li.notice.accent", make("p", "The list cannot be loaded at the moment."), make("p", again)));
  }
  place.removeAttribute("aria-busy");
}

showRelease();
showMods();
