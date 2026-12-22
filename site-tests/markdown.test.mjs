import assert from "node:assert/strict";
import { test } from "node:test";
import { address, parse, render, words } from "../site/js/markdown.js";

/** As much of a page as `render` needs. It writes itself as HTML, to compare it. */
class Fake {
  constructor(tag) {
    Object.assign(this, { tag, attributes: {}, children: [] });
  }
  append(...children) {
    this.children.push(...children);
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  set textContent(text) {
    this.children = [escape(text)];
  }
  toString() {
    const attributes = Object.entries(this.attributes).map(([name, value]) => ` ${name}="${escape(value)}"`);
    return `<${this.tag}${attributes.join("")}>${this.children.join("")}</${this.tag}>`;
  }
}
const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const page = { createElement: (tag) => new Fake(tag), createTextNode: escape };
const html = (text) => render(parse(text), page).join("");
/** Without what every link has. */
const short = (text) => html(text).replace(/ title="[^"]*" rel="[^"]*"/g, "");

/** The same outline as in the test of the launcher (crates/launcher/src/markdown.rs). */
function outline(blocks, depth = 0) {
  return blocks.flatMap((block) => {
    if (block.type === "list") {
      return block.items.flatMap((item, index) => {
        const mark = block.isOrdered ? `${block.start + index}.` : "\u2022";
        const [first, ...others] = item;
        return [`${depth}${mark} ${words(first.spans)}`, ...outline(others, depth + 1)];
      });
    }
    if (block.type === "heading") return `h${block.level} ${words(block.spans)}`;
    if (block.type === "paragraph") return `p ${words(block.spans)}`;
    if (block.type === "quote") return `q ${outline(block.blocks).join()}`;
    if (block.type === "code") return `code ${block.text}`;
    if (block.type === "table") return `table ${block.rows.length + 1}x${block.head.length}`;
    return block.type;
  });
}

test("the usual parts of a readme are understood", () => {
  const text =
    "# Title\n\nSome *soft*\nand **loud** text.\n\n- one\n- two\n  1. deep\n\n    more\n\n> quoted\n\n```toml\na = 1\n```\n\n---\n\n| a | b |\n|---|---|\n| 1 | 2 |\n";
  assert.deepEqual(outline(parse(text)), [
    "h1 Title",
    "p Some soft and loud text.",
    "0\u2022 one",
    "0\u2022 two",
    "11. deep",
    // The launcher shows this as part of the item above; so does the browser.
    "p more",
    "q p quoted",
    "code a = 1",
    "rule",
    "table 2x2",
  ]);
});

test("HTML is left out and never becomes an element", () => {
  assert.equal(html("<script>alert(1)</script>\n\nHello <b onclick=\"x\">you</b>"), "<p>Hello you</p>");
  assert.equal(html("<img src=x onerror=alert(1)>\n\n<!-- hidden -->\n\nText"), "<p>Text</p>");
  assert.equal(html("a <img src=x onerror=alert(1)> b"), "<p>a  b</p>");
  assert.equal(html("1 < 2 & 3 &lt;b&gt;"), "<p>1 &lt; 2 &amp; 3 &lt;b></p>");
  assert.equal(html("`<b>`"), "<p><code>&lt;b></code></p>");
  assert.equal(html("```\n<script>\n```").includes("<script>"), false);
  assert.equal(html("<style>\nx\n\n# y\n</style>\nz"), "<p>z</p>");
});

test("pictures are not loaded", () => {
  assert.equal(html("![a cat](https://tracker.example/x.png)"), "<p>[image: a cat]</p>");
  assert.equal(short("[![a cat](https://a.example/x.png)](https://b.example/)"), '<p><a href="https://b.example/">[image: a cat]</a></p>');
});

test("only web addresses become links", () => {
  assert.equal(
    html("[x](https://a.example/b)"),
    '<p><a href="https://a.example/b" title="https://a.example/b" rel="noopener noreferrer nofollow ugc">x</a></p>',
  );
  assert.equal(short("<https://a.example/b>"), '<p><a href="https://a.example/b">https://a.example/b</a></p>');
  assert.equal(short("[x][1] and [y]\n\n[1]: https://a.example/ \"t\"\n[Y]: <https://b.example/>"), '<p><a href="https://a.example/">x</a> and <a href="https://b.example/">y</a></p>');
  const refused = [
    "file:///C:/x.exe",
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "java\u200bscript:alert(1)",
    "&#106;avascript:alert(1)",
    "data:text/html,x",
    "patchbay://install?id=a.b",
    "vbscript:x",
    "//a.example",
    "x.md",
    "https:/\\a.example",
    "https://github.com@evil.example/",
  ];
  for (const bad of refused) assert.equal(html(`[x](${bad})`).includes("<a"), false, bad);
  assert.equal(address(" https://a.example/x y "), "https://a.example/x%20y");
  // No link inside of a link.
  assert.equal(short("[a [b](https://b.example/) c](https://c.example/)").match(/<a/g).length, 1);
});

test("an address cannot break out of its place", () => {
  const result = html('[x](https://a.example/"onmouseover="alert(1))');
  assert.equal(result.includes('" onmouseover'), false);
  assert.match(result, /href="https:\/\/a\.example\/%22onmouseover=%22alert\(1\)"/);
});

test("text cannot turn around or hide", () => {
  assert.deepEqual(outline(parse("safe\u202eexe.gpj\u200b")), ["p safeexe.gpj"]);
  assert.deepEqual(outline(parse("safe&#8238;exe.gpj")), ["p safeexe.gpj"]);
});

test("emphasis follows the usual rules", () => {
  assert.equal(html("*a* _b_ **c** __d__ ~~e~~"), "<p><em>a</em> <em>b</em> <strong>c</strong> <strong>d</strong> <del>e</del></p>");
  assert.equal(html("***a***"), "<p><em><strong>a</strong></em></p>");
  assert.equal(html("**a *b* c**"), "<p><strong>a <em>b</em> c</strong></p>");
  assert.equal(html("snake_case_name 2 * 3 * 4 ~5"), "<p>snake_case_name 2 * 3 * 4 ~5</p>");
  assert.equal(html("**open *x*"), "<p>**open <em>x</em></p>");
  assert.equal(html("\\*a\\* `*b*`"), "<p>*a* <code>*b*</code></p>");
});

test("lines, breaks and entities", () => {
  assert.equal(html("a\nb  \nc\\\nd"), "<p>a b<br></br>c<br></br>d</p>");
  assert.equal(html("&copy; &#65; &nope; &constructor;"), "<p>\u00a9 A &amp;nope; &amp;constructor;</p>");
  assert.equal(html("Title\n===\nOther\n---\n"), "<h2>Title</h2><h3>Other</h3>");
});

test("lists keep their numbers and what belongs to them", () => {
  assert.equal(html("3. a\n4. b"), '<ol start="3"><li>a</li><li>b</li></ol>');
  assert.equal(html("- a\n\n- b\n\nc"), "<ul><li>a</li><li>b</li></ul><p>c</p>");
  assert.equal(html("- a\n  ```\n  x\n    y\n  ```\n- b").includes("<code>x\n  y</code>"), true);
  assert.equal(html("* a\n- b"), "<ul><li>a</li></ul><ul><li>b</li></ul>");
  assert.equal(html("a\n2. b"), "<p>a 2. b</p>", "a number in a sentence is no list");
  assert.equal(html("- a\ngoes on"), "<ul><li>a goes on</li></ul>");
});

test("tables take escaped lines and missing cells", () => {
  const result = html("| a | b |\n|:--|--:|\n| `x\\|y` |\n| 1 | 2 | 3 |\n\nend");
  assert.match(result, /<tbody><tr><td><code>x\|y<\/code><\/td><td><\/td><\/tr><tr><td>1<\/td><td>2<\/td><\/tr><\/tbody>/);
  assert.match(result, /<p>end<\/p>$/);
  assert.equal(html("a | b\nc"), "<p>a | b c</p>");
});

test("the headings stay below the one of the page", () => {
  const found = render(parse("# a\n\n###### b"), page, 3);
  assert.deepEqual(found.map(({ tag }) => tag), ["h4", "h6"]);
});

test("nothing written on purpose keeps the browser busy", () => {
  const long = 100_000;
  const texts = {
    stars: "*".repeat(long),
    pairs: "*a* ".repeat(long / 4),
    mixed: "*a **b ".repeat(long / 7),
    brackets: "[".repeat(long),
    links: "[a](".repeat(long / 4),
    pictures: "![[](".repeat(long / 5),
    ticks: Array.from({ length: 440 }, (_, i) => "`".repeat(i + 1)).join(" "),
    tags: "<a ".repeat(long / 3),
    comments: "<!--".repeat(long / 4),
    quotes: ">".repeat(long),
    lists: "- ".repeat(long / 2),
    steps: Array.from({ length: 400 }, (_, i) => `${" ".repeat(i)}- x`).join("\n"),
    rows: `a|b\n-|-\n${"|".repeat(long)}`,
    rule: `${"- ".repeat(long / 2)}x`,
    columns: `a|b\n${"-|".repeat(long / 2)}x`,
    entities: "&#".repeat(long / 2),
    definitions: "[a]: ".repeat(long / 5),
    spaces: `a${" ".repeat(long)}b`,
  };
  for (const [name, text] of Object.entries(texts)) {
    const start = performance.now();
    render(parse(text), page);
    const time = performance.now() - start;
    assert.ok(time < 1500, `${name}: ${Math.round(time)} ms`);
  }
});

test("nothing, and things that are no text, are no problem", () => {
  for (const nothing of ["", "\n\n", undefined, null]) assert.deepEqual(parse(nothing), []);
  assert.deepEqual(outline(parse(42)), ["p 42"]);
});
