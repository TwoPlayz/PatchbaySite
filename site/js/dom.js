// Makes elements. Text always goes in as text, never as HTML.

const SVG = "http://www.w3.org/2000/svg";

/**
 * `make("a.button", { href, onclick }, "Text", other)`. Properties that start with "on" are listeners,
 * the others attributes. `null` and `false` are left out.
 */
export function make(selector, ...parts) {
  const [tag, ...classes] = selector.split(".");
  const element = document.createElement(tag || "div");
  if (classes.length) element.className = classes.join(" ");
  const isProperties = parts[0] && Object.getPrototypeOf(parts[0]) === Object.prototype;
  if (isProperties) {
    for (const [name, value] of Object.entries(parts.shift())) {
      if (value === null || value === undefined || value === false) continue;
      if (name.startsWith("on")) element.addEventListener(name.slice(2), value);
      else element.setAttribute(name, value === true ? "" : value);
    }
  }
  element.append(...parts.flat().filter((part) => part !== null && part !== undefined && part !== false));
  return element;
}

// The line icons of the launcher, on a grid of 24. A dot is a line without length.
const ICONS = {
  download: "M12 3.5V15M7 10l5 5 5-5M4 16v4h16v-4",
  upload: "M12 15V3.5M7 8.5l5-5 5 5M4 16v4h16v-4",
  mods: "M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v3.5",
  info: "M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0M12 11v5.5M12 7.8v.01",
  check: "M4.5 12.5L10 18l9.5-11.5",
  person: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M5 20.5a7 7 0 0 1 14 0",
  people:
    "M12 8.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M2.5 20a6 6 0 0 1 12 0M19.7 9.5a2.7 2.7 0 1 1-5.4 0 2.7 2.7 0 0 1 5.4 0M13.5 16.7A4.8 4.8 0 0 1 21.8 20",
  globe:
    "M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0M3.5 12h17M12 3.5C9 6.5 7.8 9 7.8 12s1.2 5.5 4.2 8.5M12 3.5c3 3 4.2 5.5 4.2 8.5s-1.2 5.5-4.2 8.5",
  warning: "M12 3.5L21.5 20h-19zM12 9.5V14M12 17v.01",
  search: "M16.5 10.5a6 6 0 1 1-12 0 6 6 0 0 1 12 0M15 15l5 5",
  back: "M20 12H4.5M11 5.5L4.5 12l6.5 6.5",
  external: "M13 4h7v7M20 4l-9 9M9 5H4v15h15v-5",
  cross: "M6 6l12 12M18 6L6 18",
  refresh: "M19.5 12A7.5 7.5 0 1 1 14.3 4.9M12.3 1.6l2 3.3-3.5 1.5",
  file: "M6 3.5h8l4.5 4.5v12.5H6zM14 3.5V8h4.5",
  trash: "M4 6.5h16M9 6.5v-3h6v3M6 6.5l1 14h10l1-14",
};

export function icon(name) {
  const image = document.createElementNS(SVG, "svg");
  image.setAttribute("viewBox", "0 0 24 24");
  image.setAttribute("class", "icon");
  image.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", ICONS[name]);
  image.append(path);
  return image;
}

/** Text with `code` in backticks, as the messages of the checker have it. */
export function prose(text) {
  return text.split("`").map((part, index) => (index % 2 ? make("code", part) : part));
}
