// Everything about one mod. The preview before publishing uses the same parts.

import { icon, make, prose } from "./dom.js";
import { parse, render, words } from "./markdown.js";
import { ago, count, day, line, size } from "./text.js";
import { badge, modIcon, SANDBOX, side, sites, trust } from "./widgets.js";

// Older ones are rarely needed and would make the page long.
const VERSIONS_SHOWN = 8;

/** What was withdrawn was found to be bad after the check, so the label of the check would be wrong. */
const label = (mod) => (mod.withdrawn ? { icon: "warning", tone: "bad", text: "Withdrawn", about: mod.withdrawn } : trust(mod.trust));

/** Icon, name, authors, description and labels. */
export function head(mod, picture, level = "h1") {
  return make(
    "div.detail-head",
    modIcon(mod.id, picture, 96),
    make(
      "div",
      make(level, { tabindex: "-1" }, mod.name),
      make("p.quiet", `by ${mod.authors.join(", ")}`),
      make("p", mod.description),
      make("div.labels", badge(label(mod)), badge(side(mod.side))),
    ),
  );
}

/** The readme of a mod below its name, which it need not say again. */
export function readme(text, name, below = 1) {
  const found = parse(text);
  const [first] = found;
  if (first?.type === "heading" && line(words(first.spans)).toLowerCase() === name.toLowerCase()) found.shift();
  if (!found.length) return make("p.quiet", "The author has not written a description.");
  return make("div.readme", ...render(found, document, below));
}

function safety(entry) {
  const shown = label(entry);
  return make(
    "section.card",
    make("h2", "How safe is it?"),
    make("div.labels", badge(shown)),
    make("p", shown.about),
    make("p", entry.hasCode ? SANDBOX : "It contains no code, only content."),
    sites(entry.hosts),
  );
}

function party(entry) {
  const shown = side(entry.side);
  return make("section.card", make("h2", "In a party"), make("div.labels", badge(shown)), make("p", shown.about));
}

function relations(entry, mods) {
  const link = (id) => make("li", make("a", { href: `#${id}`, title: id }, mods.find((mod) => mod.id === id)?.name ?? id));
  const part = (title, ids, ...others) => ids.length > 0 && [make("h2", title), make("ul", ids.map(link)), ...others];
  const reasons = entry.conflicts.filter(({ reason }) => reason).map(({ reason }) => make("p", ...prose(reason)));
  const parts = [
    part("Needs", entry.needs),
    part("Works together with", entry.optional),
    part("Does not work with", entry.conflicts.map(({ id }) => id), ...reasons),
  ].filter(Boolean);
  return parts.length > 0 && make("section.card", ...parts);
}

function versions(mod) {
  const shown = mod.versions.slice(0, VERSIONS_SHOWN);
  const older = mod.versions.length - shown.length;
  const row = (entry) => {
    const note = entry.withdrawn
      ? make("span.small.gone", "withdrawn")
      : make("span.small", entry.isYanked ? "no longer offered" : size(entry.size ?? 0));
    return make(
      "li",
      make("span.strong", entry.version),
      make("span.small", { title: day(entry.published) }, ago(entry.published), " \u00b7 ", note),
    );
  };
  return make(
    "section.card",
    make("h2", "Versions"),
    make("ul.versions", shown.map(row)),
    older > 0 && make("p", `and ${count(older, "older one", "older ones")}`),
  );
}

function about(mod, entry) {
  const fact = (name, value) => value && [make("dt", name), make("dd", value)];
  const website = entry.website && make("a", { href: entry.website, title: entry.website, rel: "noopener noreferrer nofollow ugc" }, "Website of the author");
  return make(
    "section.card",
    make("h2", "About"),
    make("dl", fact("Id", mod.id), fact("Licence", entry.license), fact("Tags", entry.tags.join(", "))),
    website && make("p", website),
  );
}

function install(mod, entry) {
  if (!mod.isOffered) return null;
  return make(
    "section.install",
    make("h2", "Install it"),
    make(
      "p",
      "Open Patchbay, click ",
      make("strong", "Manage mods"),
      ", then ",
      make("strong", "Add mods"),
      `, and search for \u201c${entry.name}\u201d. No Patchbay yet? `,
      make("a", { href: "index.html" }, "Get it here"),
    ),
  );
}

function notice(mod, entry) {
  if (entry.withdrawn) {
    return make(
      "div.notice.bad",
      make("h2", `Version ${entry.version} was withdrawn`),
      make("p", entry.withdrawn),
      make("p.quiet", "Patchbay does not start the game with it."),
    );
  }
  if (!mod.isOffered) return make("div.notice.accent", make("h2", "This mod is no longer offered"), make("p", "Whoever has it keeps it."));
  if (mod.isUnsure) return make("p.notice.accent", "At the moment nobody can say here whether a version of this mod was withdrawn. Patchbay itself checks that.");
  return null;
}

export function modPage(mod, mods, registry) {
  const entry = { ...mod.current, id: mod.id };
  const text = make("div", make("p.quiet", "Loading the text of the author"));
  const loadReadme = async () => {
    try {
      text.replaceChildren(readme(entry.readme ? await registry.readme(entry.readme) : "", entry.name));
    } catch {
      const again = make("button.button", { type: "button", onclick: loadReadme }, icon("refresh"), "Try again");
      text.replaceChildren(make("p.quiet", "The text of the author does not load."), make("p", again));
    }
  };
  loadReadme();
  return make(
    "article",
    head(entry, entry.icon && registry.icon(entry.icon)),
    notice(mod, entry),
    install(mod, entry),
    make(
      "div.detail",
      text,
      make("div.aside", safety(entry), party(entry), relations(entry, mods), versions(mod), about(mod, entry)),
    ),
  );
}
