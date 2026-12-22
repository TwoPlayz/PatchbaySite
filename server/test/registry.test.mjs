import assert from "node:assert/strict";
import { test } from "node:test";
import { block, parseAuthors, submissionToml, withAuthor } from "../src/registry.js";
import { isModId, isVersion } from "../src/result.js";
import { AUTHORS } from "./fakes.mjs";

test("authors.toml is read", () => {
  assert.deepEqual([...parseAuthors(AUTHORS)], [["patchbay", [47205311]], ["kim", [500, 501]], ["gone", []]]);
  assert.deepEqual([...parseAuthors("# only this\r\n\r\nzoe={a=1,b=2}\r\n")], [["zoe", [1, 2]]]);
  assert.deepEqual([...parseAuthors("")], []);
});

test("anything unusual in authors.toml is an error and not a guess", () => {
  for (const toml of [
    "[zoe]",
    "zoe = 5",
    "zoe = { a = 1 }\nzoe = { b = 2 }",
    "zoe = { a = 1 } }",
    "zoe = { a = 1, }",
    "zoe = { a = 01 }",
    "zoe = { a = -1 }",
    "zoe = { a = 1.5 }",
    "zoe = { a = 1 b = 2 }",
    "zoe = { a = { b = 1 } }",
    "zoe = {\n a = 1 }",
    'zoe = { a = 1 } "',
    'x = """\nzoe = { a = 1 }\n"""',
    "zoe = { a = 1 # }\n}",
  ]) {
    assert.throws(() => parseAuthors(toml), SyntaxError, toml);
  }
});

test("a new author gets a line of its own", () => {
  const zoe = { mod_author: "zoe", login: "Zoe-1", user_id: 9001 };
  for (const [before, after] of [
    [AUTHORS, `${AUTHORS}zoe = { Zoe-1 = 9001 }\n`],
    [AUTHORS.trimEnd(), `${AUTHORS}zoe = { Zoe-1 = 9001 }\n`],
    ["", "\nzoe = { Zoe-1 = 9001 }\n"],
    ["a = {}\n\n\n", "a = {}\nzoe = { Zoe-1 = 9001 }\n"],
  ]) {
    assert.equal(withAuthor(before, zoe), after);
  }
  for (const wrong of [{ mod_author: "zoe]" }, { mod_author: "Zoe" }, { login: 'a" = 1 }\nx = { b' }, { login: "" }, { user_id: "1 }\nx = {}" }, { user_id: 1.5 }]) {
    assert.throws(() => withAuthor(AUTHORS, { ...zoe, ...wrong }), TypeError);
  }
  assert.throws(() => withAuthor(`${AUTHORS}zoe = {}\n`, zoe), SyntaxError);
  assert.throws(() => withAuthor(`${AUTHORS}[more]\n`, zoe), SyntaxError);
});

test("the file of a version", () => {
  const env = { MODS_REPOSITORY: "TwoPlayz/patchbay-mods" };
  const upload = { mod_id: "zoe.glow", version: "1.0.0-beta.1", sha256: "ab".repeat(32) };
  assert.equal(
    submissionToml(env, upload, 1_766_440_536),
    `url = "https://github.com/TwoPlayz/patchbay-mods/releases/download/zoe.glow-1.0.0-beta.1/zoe.glow-1.0.0-beta.1.patchbay"
sha256 = "${"ab".repeat(32)}"
published = "2025-12-22T21:55:36Z"
`,
  );
  for (const wrong of [{ version: '1"\nyanked = true' }, { sha256: "\\" }, { mod_id: "a\nb" }]) {
    assert.throws(() => submissionToml(env, { ...upload, ...wrong }, 0), TypeError);
  }
});

test("ids and versions", () => {
  for (const id of ["zoe.glow", "a1.b_", "a".repeat(32) + "." + "b".repeat(32)]) assert.ok(isModId(id), id);
  for (const id of ["zoe", "z.glow", "Zoe.glow", "zoe.glow.x", "1oe.glow", "zoe.glow ", "zoe/glow", "zoe..glow", "a".repeat(33) + ".bb", null, 5]) assert.ok(!isModId(id), String(id));
  for (const version of ["0.0.0", "1.2.3", "1.2.3-a", "1.2.3-a.1.b-c", "1.2.3--", "1.2.3-0a"]) assert.ok(isVersion(version), version);
  for (const version of ["1", "1.2", "01.2.3", "1.2.3-", "1.2.3-a..b", "1.2.3-01", "1.2.3+b", "v1.2.3", "1.2.3 ", "1.2.3\n", `1.2.3-${"a".repeat(60)}`]) assert.ok(!isVersion(version), version);
});

test("a block ends where we want", () => {
  assert.equal(block("a"), "```text\na\n```");
  assert.equal(block("a ``` b"), "````text\na ``` b\n````");
  assert.equal(block("`".repeat(500)), `${"`".repeat(11)}text\n${"`".repeat(10)}\n${"`".repeat(11)}`);
});
