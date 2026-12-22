// Shows the readme of a mod. Strangers wrote it, so it follows the rules of the launcher: HTML is left
// out, pictures are not loaded, and only web addresses become links. `parse` makes plain objects of
// the text, `render` makes elements of them. No text ever becomes HTML.

import { visible } from "./text.js";

const LONGEST = 200_000;
const DEEPEST = 8;

const ITEM = /^( {0,3})([-+*]|\d{1,9}[.)])( +|$)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`]*)$/;
const RULE = /^ {0,3}(?:(?:\* *){3,}|(?:- *){3,}|(?:_ *){3,})$/;
const HEADING = /^ {0,3}(#{1,6})(?: +(.*))?$/;
const QUOTE = /^ {0,3}> ?/;
const COLUMNS = /^ {0,3}\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/;
const DEFINITION = /^ {0,3}\[([^\][]{1,200})\]: *<?(\S+?)>?(?: +(?:"[^"]*"|'[^']*'|\([^)]*\)))? *$/;
const RAW = /^ {0,3}<(script|pre|style|textarea)\b/i;
const TAG = /^ {0,3}<\/?(?:address|article|aside|blockquote|body|br|center|details|dialog|div|dl|dt|dd|fieldset|figcaption|figure|footer|form|h[1-6]|head|header|hr|html|iframe|img|input|li|link|main|nav|ol|p|picture|section|source|summary|table|tbody|td|tfoot|th|thead|title|tr|ul|video)(?=[\s/>]|$)/i;
const LONE_TAG = /^ {0,3}<\/?[a-z][a-z0-9-]*(?=[\s/>])[^<>]*> *$/i;

const isBlank = (text) => text.trim() === "";

/** An http or https address, else `null`. */
export function address(text) {
  const clean = visible(text).trim();
  if (!/^https?:\/\//i.test(clean) || !URL.canParse(clean)) return null;
  const url = new URL(clean);
  // `https://github.com@evil.example` looks like another site.
  return url.username || url.password ? null : url.href;
}

/** The blocks of a text. */
export function parse(text) {
  const lines = visible(String(text ?? "").slice(0, LONGEST).replace(/\r\n?/g, "\n"))
    .split("\n")
    .map((line) => line.replace(/^[ \t]+/, (start) => start.replaceAll("\t", "    ")));
  const links = new Map();
  return blocks(lines, 0, links).map((block) => fill(block, links));
}

/** Whether a line ends the paragraph above it. */
function interrupts(line) {
  const item = ITEM.exec(line);
  const isItem = item && item[3] && (!/\d/.test(item[2]) || /^1[.)]$/.test(item[2]));
  return isItem || HEADING.test(line) || FENCE.test(line) || QUOTE.test(line) || RULE.test(line) || TAG.test(line);
}

function blocks(lines, depth, links) {
  const found = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at];
    if (isBlank(line)) {
      at++;
    } else if (/^ {4}/.test(line)) {
      const start = at;
      while (at < lines.length && (/^ {4}/.test(lines[at]) || isBlank(lines[at]))) at++;
      found.push({ type: "code", text: lines.slice(start, at).map((part) => part.slice(4)).join("\n").trimEnd() });
    } else if (FENCE.test(line)) {
      at = fence(lines, at, found);
    } else if (HEADING.test(line)) {
      const [, marks, text = ""] = HEADING.exec(line);
      found.push({ type: "heading", level: marks.length, text: text.replace(/(?:^| )#+ *$/, "").trim() });
      at++;
    } else if (RULE.test(line)) {
      found.push({ type: "rule" });
      at++;
    } else if (QUOTE.test(line)) {
      const start = at;
      while (at < lines.length && !isBlank(lines[at]) && (QUOTE.test(lines[at]) || !interrupts(lines[at]))) at++;
      const inner = lines.slice(start, at).map((part) => part.replace(QUOTE, ""));
      found.push({ type: "quote", blocks: deeper(inner, depth, links) });
    } else if (ITEM.test(line)) {
      at = list(lines, at, depth, links, found);
    } else if (/^ {0,3}<!--/.test(line)) {
      while (at < lines.length && !lines[at].includes("-->")) at++;
      at++;
    } else if (RAW.test(line)) {
      const end = `</${RAW.exec(line)[1].toLowerCase()}>`;
      while (at < lines.length && !lines[at].toLowerCase().includes(end)) at++;
      at++;
    } else if (TAG.test(line) || LONE_TAG.test(line)) {
      while (at < lines.length && !isBlank(lines[at])) at++;
    } else if (DEFINITION.test(line)) {
      const [, name, target] = DEFINITION.exec(line);
      if (!links.has(key(name))) links.set(key(name), target);
      at++;
    } else if (line.includes("|") && at + 1 < lines.length && isTable(line, lines[at + 1])) {
      at = table(lines, at, found);
    } else {
      at = paragraph(lines, at, found);
    }
  }
  return found;
}

function deeper(lines, depth, links) {
  if (depth < DEEPEST) return blocks(lines, depth + 1, links);
  return [{ type: "paragraph", text: lines.join("\n").trim() }];
}

function paragraph(lines, start, found) {
  let at = start + 1;
  while (at < lines.length && !isBlank(lines[at])) {
    const title = /^ {0,3}(=+|-+) *$/.exec(lines[at]);
    if (title) {
      const text = lines.slice(start, at).join("\n").trim();
      found.push({ type: "heading", level: title[1][0] === "=" ? 1 : 2, text });
      return at + 1;
    }
    if (interrupts(lines[at])) break;
    at++;
  }
  const text = lines.slice(start, at).map((line) => line.trimStart()).join("\n").trimEnd();
  found.push({ type: "paragraph", text });
  return at;
}

function fence(lines, start, found) {
  const mark = FENCE.exec(lines[start])[1];
  const isEnd = (line) => new RegExp(`^ {0,3}\\${mark[0]}{${mark.length},} *$`).test(line);
  let at = start + 1;
  while (at < lines.length && !isEnd(lines[at])) at++;
  const indent = lines[start].search(/\S/);
  const text = lines.slice(start + 1, at).map((line) => line.slice(Math.min(indent, line.search(/\S|$/))));
  found.push({ type: "code", text: text.join("\n").trimEnd() });
  return at + 1;
}

function list(lines, start, depth, links, found) {
  const kind = (mark) => (/\d/.test(mark) ? mark.at(-1) : mark);
  const first = ITEM.exec(lines[start])[2];
  const result = { type: "list", isOrdered: /\d/.test(first), start: Number.parseInt(first, 10) || 0, items: [] };
  let at = start;
  while (at < lines.length) {
    const item = ITEM.exec(lines[at]);
    if (!item || kind(item[2]) !== kind(first) || RULE.test(lines[at])) break;
    // Text begins one to four spaces after the mark. More than that is code.
    const gap = item[3].length >= 1 && item[3].length <= 4 ? item[3].length : 1;
    const indent = item[1].length + item[2].length + gap;
    const inner = [lines[at].slice(indent)];
    at++;
    while (at < lines.length) {
      const line = lines[at];
      const isInside = line.search(/\S/) >= indent;
      const goesOn = !isBlank(lines[at - 1]) && !interrupts(line) && !ITEM.test(line);
      if (!isBlank(line) && !isInside && !goesOn) break;
      inner.push(isInside ? line.slice(indent) : line.trimStart());
      at++;
    }
    result.items.push(deeper(inner, depth, links));
    // Blank lines at the end belong to nobody, and only another item goes on after them.
  }
  found.push(result);
  return at;
}

function cells(line) {
  const text = line.trim().replace(/^\|/, "").replace(/\\\|/g, "\u0000").replace(/\|$/, "");
  return text.split("|").map((cell) => cell.replaceAll("\u0000", "|").trim());
}

function isTable(head, columns) {
  return COLUMNS.test(columns) && columns.includes("-") && cells(head).length === cells(columns).length;
}

function table(lines, start, found) {
  const head = cells(lines[start]);
  const rows = [];
  let at = start + 2;
  while (at < lines.length && !isBlank(lines[at]) && !interrupts(lines[at])) {
    const row = cells(lines[at]);
    rows.push(head.map((_, index) => row[index] ?? ""));
    at++;
  }
  found.push({ type: "table", head, rows });
  return at;
}

/** Reads the text inside of blocks. That comes last, because addresses may be written below. */
function fill(block, links) {
  const spans = (text) => inline(text, links);
  switch (block.type) {
    case "heading":
    case "paragraph":
      return { ...block, text: undefined, spans: spans(block.text) };
    case "quote":
      return { ...block, blocks: block.blocks.map((inner) => fill(inner, links)) };
    case "list":
      return { ...block, items: block.items.map((item) => item.map((inner) => fill(inner, links))) };
    case "table":
      return { ...block, head: block.head.map(spans), rows: block.rows.map((row) => row.map(spans)) };
    default:
      return block;
  }
}

const key = (name) => name.trim().replace(/\s+/g, " ").toLowerCase();

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "\u00a9", hellip: "\u2026", ndash: "\u2013", mdash: "\u2014" };

function entity(text) {
  const found = /^&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/i.exec(text);
  if (!found) return null;
  const [all, decimal, hex, name] = found;
  if (name) return Object.hasOwn(NAMED, name) ? { all, text: NAMED[name] } : null;
  const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
  const isValid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
  return { all, text: isValid ? visible(String.fromCodePoint(code)) : "\ufffd" };
}

/** Reads code, links, emphasis and so on. */
export function inline(text, links = new Map(), depth = 0) {
  const nodes = [];
  // Marks for emphasis whose meaning is only clear when the end of the text is known.
  const marks = [];
  let plain = "";
  let at = 0;
  const flush = () => {
    if (plain) nodes.push({ type: "text", text: plain });
    plain = "";
  };
  const push = (node, length) => {
    flush();
    if (node) nodes.push(node);
    at += length;
  };
  // Asked for often in a text of brackets, which would take long.
  let brackets = 200;
  // Without this, many different runs of backticks would each search through the rest of the text.
  const openTicks = new Set();
  while (at < text.length) {
    const char = text[at];
    const rest = () => text.slice(at, at + 3000);
    if (char === "\\" && /[!-/:-@[-`{-~]/.test(text[at + 1] ?? "")) {
      plain += text[at + 1];
      at += 2;
      continue;
    }
    if (char === "\n" || (char === "\\" && text[at + 1] === "\n")) {
      const isHard = char === "\\" || plain.endsWith("  ");
      plain = plain.trimEnd();
      if (isHard) push({ type: "break" }, char === "\\" ? 2 : 1);
      else {
        plain += " ";
        at++;
      }
      continue;
    }
    if (char === "`") {
      const ticks = /^`+/.exec(text.slice(at, at + 100))[0];
      const end = openTicks.has(ticks.length) ? -1 : closing(text, at + ticks.length, ticks.length);
      if (end < 0) {
        openTicks.add(ticks.length);
        plain += ticks;
        at += ticks.length;
        continue;
      }
      let code = text.slice(at + ticks.length, end).replaceAll("\n", " ");
      if (/^ .*[^ ].* $/.test(code)) code = code.slice(1, -1);
      push({ type: "code", text: code }, end + ticks.length - at);
      continue;
    }
    if (char === "<") {
      const auto = /^<(https?:\/\/[^\s<>]*)>/i.exec(rest());
      const tag = /^<(?:\/?[a-z][^<>]*|!--.*?--)>/is.exec(rest());
      if (auto) {
        const href = address(auto[1]);
        push(href ? { type: "link", href, nodes: [{ type: "text", text: auto[1] }] } : { type: "text", text: auto[1] }, auto[0].length);
        continue;
      }
      if (tag) {
        at += tag[0].length;
        continue;
      }
    }
    if (char === "&") {
      const found = entity(text.slice(at, at + 12));
      if (found) {
        plain += found.text;
        at += found.all.length;
        continue;
      }
    }
    if ((char === "[" || (char === "!" && text[at + 1] === "[")) && brackets > 0 && depth < DEEPEST) {
      brackets--;
      const isPicture = char === "!";
      const link = bracket(text, at + Number(isPicture), links);
      if (link) {
        const inner = inline(link.label, links, depth + 1);
        if (isPicture) push({ type: "text", text: `[image: ${flat(inner)}]` }, link.length + 1);
        else {
          const href = address(link.target);
          flush();
          if (href) nodes.push({ type: "link", href, nodes: withoutLinks(inner) });
          else nodes.push(...inner);
          at += link.length;
        }
        continue;
      }
    }
    // Nobody writes so many in one paragraph, unless to keep the browser busy.
    if (marks.length < 1000 && (char === "*" || char === "_" || (char === "~" && text[at + 1] === "~"))) {
      const run = new RegExp(`^\\${char}+`).exec(rest())[0];
      flush();
      const mark = emphasis(char, run.length, text[at - 1], text[at + run.length]);
      mark.node = { type: "text", text: run };
      nodes.push(mark.node);
      marks.push(mark);
      at += run.length;
      continue;
    }
    plain += char;
    at++;
  }
  flush();
  return emphasize(nodes, marks);
}

function closing(text, from, length) {
  let at = from;
  while ((at = text.indexOf("`", at)) >= 0) {
    let end = at;
    while (text[end] === "`") end++;
    if (end - at === length) return at;
    at = end;
  }
  return -1;
}

/** `[label](target)`, `[label][name]` or `[name]`, starting at a `[`. */
function bracket(text, start, links) {
  let depth = 0;
  let end = start;
  for (; end < text.length && end - start < 2000; end++) {
    if (text[end] === "\\") end++;
    else if (text[end] === "[") depth++;
    else if (text[end] === "]" && --depth === 0) break;
  }
  if (depth !== 0 || text[end] !== "]") return null;
  const label = text.slice(start + 1, end);
  const after = text.slice(end + 1, end + 2500);
  const direct = /^\(\s*(?:<([^<>\n]*)>|((?:[^\s()\\]|\\.|\([^\s()]*\))*))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/.exec(after);
  if (direct) return { label, target: direct[1] ?? direct[2], length: end + 1 - start + direct[0].length };
  const named = /^\[([^\][]{0,200})\]/.exec(after);
  const target = links.get(key(named?.[1] || label));
  if (target === undefined) return null;
  return { label, target, length: end + 1 - start + (named ? named[0].length : 0) };
}

function flat(nodes) {
  return nodes.map((node) => node.text ?? (node.nodes ? flat(node.nodes) : " ")).join("");
}

/** The words of a heading or paragraph, without anything else. */
export const words = flat;

function withoutLinks(nodes) {
  return nodes.flatMap((node) => {
    if (node.type === "link") return withoutLinks(node.nodes);
    return node.nodes ? [{ ...node, nodes: withoutLinks(node.nodes) }] : [node];
  });
}

/** Whether marks can begin or end emphasis, by what is on both sides of them. */
function emphasis(char, length, before = " ", after = " ") {
  const isSpace = (c) => /\s/.test(c);
  const isSign = (c) => /[\p{P}\p{S}]/u.test(c);
  const isLeft = !isSpace(after) && (!isSign(after) || isSpace(before) || isSign(before));
  const isRight = !isSpace(before) && (!isSign(before) || isSpace(after) || isSign(after));
  const isWord = char === "_";
  return {
    char,
    length,
    opens: isLeft && (!isWord || !isRight || isSign(before)),
    closes: isRight && (!isWord || !isLeft || isSign(after)),
  };
}

/** Puts what is between fitting marks into an element. */
function emphasize(nodes, marks) {
  // Where to stop looking for a beginning, so that a text full of marks does not take long.
  const bottom = {};
  for (let end = 0; end < marks.length; end++) {
    const close = marks[end];
    if (!close.closes) continue;
    while (close.length > 0) {
      let begin = end - 1;
      const stop = bottom[close.char] ?? -1;
      while (begin > stop && !(marks[begin].char === close.char && marks[begin].opens && marks[begin].length > 0)) begin--;
      const open = begin > stop ? marks[begin] : null;
      const needed = close.char === "~" ? 2 : 1;
      if (!open || open.length < needed || close.length < needed) {
        if (!open && !close.opens) bottom[close.char] = end - 1;
        break;
      }
      const used = open.length >= 2 && close.length >= 2 ? 2 : 1;
      const from = nodes.indexOf(open.node);
      const to = nodes.indexOf(close.node, from);
      const type = close.char === "~" ? "struck" : used === 2 ? "strong" : "soft";
      nodes.splice(from + 1, to - from - 1, { type, nodes: nodes.slice(from + 1, to) });
      open.length -= used;
      close.length -= used;
      open.node.text = open.node.text.slice(used);
      close.node.text = close.node.text.slice(used);
      // Marks in between have found no partner and stay text.
      for (let i = begin + 1; i < end; i++) marks[i].length = 0;
    }
  }
  return nodes.filter((node) => node.type !== "text" || node.text);
}

const TAGS = { strong: "strong", soft: "em", struck: "del" };

function renderInline(nodes, page) {
  return nodes.map((node) => {
    if (node.type === "text") return page.createTextNode(node.text);
    if (node.type === "break") return page.createElement("br");
    if (node.type === "code") {
      const code = page.createElement("code");
      code.textContent = node.text;
      return code;
    }
    const element = page.createElement(node.type === "link" ? "a" : TAGS[node.type]);
    if (node.type === "link") {
      element.setAttribute("href", node.href);
      // Shows where it leads, whatever its text says.
      element.setAttribute("title", node.href);
      element.setAttribute("rel", "noopener noreferrer nofollow ugc");
    }
    element.append(...renderInline(node.nodes, page));
    return element;
  });
}

/** Elements for the blocks. `below` is the level of the heading that the text belongs to. */
export function render(found, page = document, below = 1) {
  const make = (tag, children = []) => {
    const element = page.createElement(tag);
    element.append(...children);
    return element;
  };
  // A box of its own that scrolls sideways, also with the keyboard.
  const wide = (child, name) => {
    const box = make("div", [child]);
    box.setAttribute("class", "wide");
    box.setAttribute("tabindex", "0");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", name);
    return box;
  };
  return found.map((block) => {
    switch (block.type) {
      case "heading":
        return make(`h${Math.min(6, block.level + below)}`, renderInline(block.spans, page));
      case "paragraph":
        return make("p", renderInline(block.spans, page));
      case "quote":
        return make("blockquote", render(block.blocks, page, below));
      case "code": {
        const code = page.createElement("code");
        code.textContent = block.text;
        return wide(make("pre", [code]), "Code");
      }
      case "rule":
        return page.createElement("hr");
      case "list": {
        const items = block.items.map((item) => {
          const [first, ...others] = item;
          if (first?.type !== "paragraph") return make("li", render(item, page, below));
          return make("li", [...renderInline(first.spans, page), ...render(others, page, below)]);
        });
        const element = make(block.isOrdered ? "ol" : "ul", items);
        if (block.isOrdered && block.start !== 1) element.setAttribute("start", String(block.start));
        return element;
      }
      default: {
        const row = (tag) => (parts) => make("tr", parts.map((spans) => make(tag, renderInline(spans, page))));
        const head = make("thead", [row("th")(block.head)]);
        return wide(make("table", [head, make("tbody", block.rows.map(row("td")))]), "Table");
      }
    }
  });
}
