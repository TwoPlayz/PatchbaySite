// The list of mods, and the page of one mod at mods.html#<id>.

import { config } from "./config.js";
import { icon, make } from "./dom.js";
import { find, isId, Missing, Registry } from "./registry.js";
import { count } from "./text.js";
import { button, empty, modRow, placeholders } from "./widgets.js";
import { modPage } from "./mod-page.js";

const registry = new Registry(config.list, (...parts) => fetch(...parts));
const at = (id) => document.getElementById(id);
const [listPage, modPlace] = [at("list"), at("mod")];
const NAME = document.title;

/** Asked for once. After a failure, the next one who needs it asks again. */
let loading = null;
const loadMods = () =>
  (loading ??= registry.mods().catch((error) => {
    loading = null;
    throw error;
  }));

const chosen = { search: "", tags: [], order: "updated" };
let scrolled = 0;
/** Counts the pages, so that a late answer does not show up on another one. */
let turn = 0;

function showFound(mods) {
  const found = find(mods, chosen);
  at("mods").replaceChildren(...found.map((mod) => modRow(mod, registry)));
  at("found").textContent = found.length ? count(found.length, "mod", "mods") : "No mod fits";
  const all = button("Show all mods", {
    onclick: () => {
      Object.assign(chosen, { search: "", tags: [] });
      at("search").value = "";
      showTags(mods);
      showFound(mods);
      at("search").focus();
    },
  });
  const nothing = mods.length
    ? empty("search", "No mod fits", "Try fewer words, or remove a filter.", make("div.buttons", all))
    : empty("mods", "No mods yet", "The list is empty at the moment.");
  at("nothing").replaceChildren(...(found.length ? [] : [nothing]));
}

function showTags(mods) {
  const names = [...new Set(mods.flatMap((mod) => mod.tags))].sort();
  const chip = (name) =>
    make(
      "button.chip",
      {
        type: "button",
        "aria-pressed": String(chosen.tags.includes(name)),
        onclick: ({ currentTarget }) => {
          const isOn = !chosen.tags.includes(name);
          chosen.tags = isOn ? [...chosen.tags, name] : chosen.tags.filter((tag) => tag !== name);
          currentTarget.setAttribute("aria-pressed", String(isOn));
          showFound(mods);
        },
      },
      name,
    );
  at("tags").replaceChildren(...names.map(chip));
}

async function fillList() {
  const place = at("mods");
  at("nothing").replaceChildren();
  place.setAttribute("aria-busy", "true");
  place.replaceChildren(...placeholders(5));
  try {
    const mods = await loadMods();
    at("filters").hidden = mods.length === 0;
    at("search").oninput = ({ target }) => {
      chosen.search = target.value;
      showFound(mods);
    };
    at("order").onchange = ({ target }) => {
      chosen.order = target.value;
      showFound(mods);
    };
    showTags(mods);
    showFound(mods);
  } catch {
    place.replaceChildren();
    const again = button("Try again", { icon: "refresh", onclick: fillList });
    const text = "The list does not load at the moment. Your installed mods work without it.";
    at("nothing").replaceChildren(empty("warning", "No connection to the list", text, make("div.buttons", again)));
  }
  place.removeAttribute("aria-busy");
}

const back = () => make("p.title.back", make("a.button.plain", { href: "#" }, icon("back"), "All mods"));

async function showMod(id) {
  const now = ++turn;
  modPlace.replaceChildren(back(), make("p.quiet", { role: "status" }, "Loading the page"));
  try {
    // The names of other mods are nice to have, but nothing to wait long for or to fail with.
    const [mod, mods] = await Promise.all([registry.mod(id), loadMods().catch(() => [])]);
    if (now !== turn) return;
    document.title = `${mod.current.name} - Patchbay`;
    const page = modPage(mod, mods, registry);
    modPlace.replaceChildren(back(), page);
    page.querySelector("h1").focus({ preventScroll: true });
  } catch (error) {
    if (now !== turn) return;
    const isMissing = error instanceof Missing;
    const again = button("Try again", { icon: "refresh", onclick: () => showMod(id) });
    modPlace.replaceChildren(
      back(),
      isMissing
        ? empty("search", "This mod is not on the list", "Its address may be wrong, or it was taken off the list.")
        : empty("warning", "This page does not load", "Check your connection and try again.", make("div.buttons", again)),
    );
  }
}

let isOpen = false;

function open() {
  const id = location.hash.slice(1);
  // A place on this page, such as that of "Skip to the contents".
  const isPlace = Boolean(id && at(id));
  if (isPlace && isOpen) return;
  isOpen = true;
  const isMod = id !== "" && !isPlace;
  if (isMod && !listPage.hidden) scrolled = scrollY;
  const wasMod = !modPlace.hidden;
  listPage.hidden = isMod;
  modPlace.hidden = !isMod;
  if (isMod) {
    scrollTo(0, 0);
    showMod(isId(id) ? id : "");
  } else {
    turn++;
    document.title = NAME;
    modPlace.replaceChildren();
    if (!at("mods").children.length) fillList();
    if (wasMod) {
      scrollTo(0, scrolled);
      at("main").focus({ preventScroll: true });
    }
  }
}

addEventListener("hashchange", open);
open();
