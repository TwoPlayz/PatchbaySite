// The parts that several pages show. Labels look and read like those of the launcher.

import { icon, make, prose } from "./dom.js";
import { ago, cable, line, list, sentence, visible } from "./text.js";

const TRUST = {
  reviewed: {
    icon: "person",
    tone: "good",
    text: "Reviewed",
    about: "A person has read the code of this version. That finds a lot, but it is no guarantee.",
  },
  checked: {
    icon: "check",
    tone: "info",
    text: "Checked",
    about:
      "Only automatic checks looked at this version, no person. They keep it inside the game, but cannot say whether it is any good.",
  },
};

const SIDES = {
  client: {
    icon: "person",
    tone: "muted",
    text: "Only you need it",
    about: "It changes only what you see and hear. It works in every party, whoever else is there.",
  },
  lobby: {
    icon: "people",
    tone: "accent",
    text: "Everyone in the party needs it",
    about: "It changes what is played. In a party it is switched off unless everybody has the same version.",
  },
};

export const SANDBOX =
  "Mods run in a sandbox. They can change the game, but they cannot open your files, start programs or reach anything else on your PC. A mod can only use the internet for the sites it lists.";

export const trust = (name) => TRUST[name];
export const side = (name) => SIDES[name];

/** A small label with a meaning. The mouse shows the explanation, and pages write it out too. */
export function badge({ icon: name, tone, text, about }) {
  return make(`span.badge.${tone}`, { title: about }, icon(name), text);
}

/** The label for who needs a mod, where there is no room for the words. */
export function sideMark(name) {
  const { icon: image, tone, text } = SIDES[name];
  return make(`span.mark.${tone}`, { title: text }, icon(image), make("span.unseen", text));
}

/** Which sites a mod uses. `null` if it uses none. */
export function sites(names) {
  if (!names.length) return null;
  return make("p.sites", icon("globe"), make("span", `It connects to ${list(names)}.`));
}

/** The picture of a mod, or its first letter in its cable colour, also if the picture does not load. */
export function modIcon(id, address, size) {
  const letter = () =>
    make(`span.mod-icon.${cable(id)}`, { "aria-hidden": "true", "data-size": size }, id.split(".").at(-1)[0]?.toUpperCase());
  if (!address) return letter();
  const image = make("img.mod-icon", { src: address, alt: "", width: size, height: size, loading: "lazy", "data-size": size });
  image.addEventListener("error", () => image.replaceWith(letter()), { once: true });
  return image;
}

/** One mod in a list. All of it leads to the page of the mod. */
export function modRow(mod, registry) {
  return make(
    "li.mod",
    modIcon(mod.id, mod.icon && registry.icon(mod.icon), 60),
    make(
      "div.mod-text",
      make("h3", make("a", { href: `mods.html#${mod.id}` }, mod.name), " ", make("span.by", `by ${mod.authors.join(", ")}`)),
      make("p", mod.description),
      make("div.labels", sideMark(mod.side), badge(TRUST[mod.trust]), make("span.small", `${mod.latest} \u00b7 ${ago(mod.updated)}`)),
    ),
  );
}

/** Rows without contents, while the list is on its way. */
export function placeholders(number) {
  return Array.from({ length: number }, () =>
    make("li.mod.pending", { "aria-hidden": "true" }, make("span.mod-icon", { "data-size": 60 }), make("div.mod-text", make("span"), make("span"), make("span"))),
  );
}

/** What a place without contents shows instead of nothing. */
export function empty(name, title, text, ...others) {
  return make("div.empty", make("span.jack", icon(name)), make("h2", title), make("p", text), ...others);
}

export function button(text, { icon: name, kind = "", ...properties } = {}) {
  return make(`button.button${kind && `.${kind}`}`, { type: "button", ...properties }, name && icon(name), text);
}

const SEVERITY = { __proto__: null, error: ["bad", "warning", "Error"], warning: ["accent", "warning", "Warning"], note: ["info", "info", "Note"] };

/** One problem that the checker found: what is wrong, what to do, and the code to search for. */
export function problemCard(problem) {
  const [tone, image, word] = SEVERITY[problem?.severity] ?? SEVERITY.error;
  const texts = (value) => (Array.isArray(value) ? value : []).map(sentence).filter((text) => text !== ".");
  const [code, title] = [line(problem?.code), line(problem?.title)];
  return make(
    `li.problem.${tone}`,
    icon(image),
    make(
      "div",
      make("p.what", make("span.unseen", `${word}: `), prose(sentence(problem?.message || title))),
      texts(problem?.help).map((text) => make("p.help", prose(text))),
      texts(problem?.notes).map((text) => make("p.note", ...prose(visible(text)))),
      (code || title) && make("p.code", [code, title].filter(Boolean).join(": ")),
    ),
  );
}
