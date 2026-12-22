import assert from "node:assert/strict";
import { test } from "node:test";
import { find, hosts, isId, Missing, readMod, readMods, Registry, web, withdrawn } from "../site/js/registry.js";
import { ago, cable, duration, list as names, sentence, size } from "../site/js/text.js";
import { list } from "./mock.mjs";

const json = (value) => JSON.parse(JSON.stringify(value));
const mods = () => readMods(json(list("mods.json")));
const mod = (id, advisories = list("advisories.json")) => readMod(json(list(`mods/${id}.json`)), id, json(advisories));

function registry(answer = (path) => list(path)) {
  const fetch = async (address) => {
    const found = answer(address.replace("https://list.example/v1/", ""));
    if (found === undefined) return new Response("", { status: 404 });
    return typeof found === "string" ? new Response(found) : Response.json(found);
  };
  return new Registry("https://list.example/v1/", fetch);
}

test("entries that are damaged or strange are left out", () => {
  const [good] = json(list("mods.json")).mods;
  const bad = [
    null,
    { ...good, id: "../../evil" },
    { ...good, id: "Otto.Overlay" },
    { ...good, name: " \u200b" },
    { ...good, latest: "1.0" },
    { ...good, trust: "perfectly safe" },
    { ...good, side: undefined },
  ];
  assert.deepEqual(readMods({ mods: [...bad, good] }).map(({ id }) => id), [good.id]);
  assert.throws(() => readMods({ mods: "x" }));
  assert.throws(() => readMods(null));
});

test("strange values do not get into addresses or texts", () => {
  const [good] = json(list("mods.json")).mods;
  const [read] = readMods({ mods: [{ ...good, icon: "../x", name: "Safe\u202e  Mod\n", authors: "me", tags: null, updated: "never" }] });
  assert.deepEqual([read.icon, read.name, read.authors, read.tags, read.updated.getTime()], [null, "Safe Mod", [], [], 0]);
  assert.deepEqual(hosts(["api.example.org", "a b", "<b>", 5, "https://x.org"]), ["api.example.org"]);
  assert.equal(hosts("x").length, 0);
  assert.equal(web("javascript:alert(1)"), null);
  assert.equal(web("https://example.org/a b"), "https://example.org/a%20b");
  assert.equal(isId("zoe.fancy_glow"), true);
  assert.equal(isId("a.b"), false, "both parts have two characters at least");
});

test("versions come newest first, and a pre-release is only for those without others", () => {
  assert.deepEqual(mod("otto.stream_overlay").versions.map(({ version }) => version), ["1.4.0", "1.3.0", "1.0.0"]);
  const answer = json(list("mods/otto.stream_overlay.json"));
  answer.versions.push({ ...answer.versions[0], manifest: { ...answer.versions[0].manifest, version: "2.0.0-beta.1" } });
  assert.equal(readMod(answer, "otto.stream_overlay", null).current.version, "1.4.0");
  assert.equal(mod("long_tail.everything").current.version, "3.0.0-beta.2");
});

test("withdrawn versions are named and not offered", () => {
  const overlay = mod("otto.stream_overlay");
  assert.equal(overlay.versions[2].withdrawn, "It could show messages of others as yours.");
  assert.equal(overlay.current.withdrawn, null);
  const streaks = mod("bo.easy_streaks");
  assert.equal(streaks.isOffered, false);
  assert.equal(streaks.current.withdrawn, "It deletes the scores of the game.");
  const answer = json(list("mods/ann.neon_frets.json"));
  answer.versions[0].yanked = true;
  assert.equal(readMod(answer, "ann.neon_frets", null).isOffered, false);
});

test("the worst reason is told, and a line that cannot be read counts", () => {
  const advisories = [
    { id: "a.a", versions: "<2", reason: "small", severity: "moderate" },
    { id: "zoe.glow", versions: "<2", reason: "small", severity: "moderate" },
    { id: "zoe.glow", versions: "=1.0.0", reason: "large", severity: "critical" },
    { id: "zoe.glow", versions: "all of them", reason: "", severity: "high" },
  ];
  assert.equal(withdrawn({ advisories }, "zoe.glow", "1.0.0"), "large");
  assert.equal(withdrawn({ advisories }, "zoe.glow", "3.0.0"), "No reason was given.");
  assert.equal(withdrawn({ advisories: "x" }, "zoe.glow", "1.0.0"), null);
});

test("search finds every word, names first", () => {
  const ids = (chosen) => find(mods(), chosen).map(({ id }) => id);
  assert.deepEqual(ids(), ["ann.neon_frets", "long_tail.everything", "otto.stream_overlay", "ravi.double_notes"]);
  assert.deepEqual(ids({ order: "name" }), ["ravi.double_notes", "long_tail.everything", "ann.neon_frets", "otto.stream_overlay"]);
  assert.deepEqual(ids({ search: "  NOTES " }), ["ravi.double_notes", "ann.neon_frets"], "the name counts more than the description");
  assert.deepEqual(ids({ search: "otto chat" }), ["otto.stream_overlay"]);
  assert.deepEqual(ids({ search: "nothing like this" }), []);
  assert.deepEqual(ids({ tags: ["ui", "stage"] }), ["long_tail.everything", "otto.stream_overlay"]);
});

test("the list is asked for the right files", async () => {
  const asked = [];
  const from = registry((path) => (asked.push(path), list(path)));
  const found = await from.mod("otto.stream_overlay");
  assert.deepEqual(asked.sort(), ["advisories.json", "mods/otto.stream_overlay.json"]);
  assert.match(await from.readme(found.current.readme), /^# Stream Overlay/);
  assert.equal((await from.mods()).length, 4);
  assert.equal(from.icon("ab"), "https://list.example/v1/icons/ab.png");
});

test("a missing mod is something else than a broken list", async () => {
  await assert.rejects(registry().mod("nobody.nothing"), Missing);
  await assert.rejects(registry().mod("../mods"), Missing);
  await assert.rejects(registry(() => ({ id: "other.mod", versions: [] })).mod("nobody.nothing"), (error) => !(error instanceof Missing));
});

test("without the list of withdrawn versions the page says that it does not know", async () => {
  const from = registry((path) => (path === "advisories.json" ? undefined : list(path)));
  assert.equal((await from.mod("otto.stream_overlay")).isUnsure, true);
  assert.equal((await registry().mod("otto.stream_overlay")).isUnsure, false);
});

test("texts read as in the launcher", () => {
  const now = new Date("2026-12-22T12:00:00Z");
  const before = (days) => new Date(now - days * 86_400_000 - 10_000);
  const ages = [[0, "today"], [1, "yesterday"], [30, "30 days ago"], [31, "1 month ago"], [90, "3 months ago"], [400, "1 year ago"]];
  for (const [days, expected] of ages) assert.equal(ago(before(days), now), expected);
  assert.equal(ago(new Date(+now + 99_000), now), "today", "the clock of the list may be ahead");
  assert.deepEqual([size(14_214), size(1_481_000), size(2.5e9)], ["15 KB", "1.5 MB", "2.50 GB"]);
  assert.deepEqual([names(["a"]), names(["a", "b"]), names(["a", "b", "c"])], ["a", "a and b", "a, b and c"]);
  assert.deepEqual([duration(0), duration(59), duration(61), duration(3600), duration(5000)], ["1 second", "59 seconds", "2 minutes", "1 hour", "2 hours"]);
  assert.equal(sentence("the game is running already"), "The game is running already.");
  assert.equal(sentence("`x` is not a tag"), "`x` is not a tag.");
  assert.equal(sentence("patchbay.toml is missing!"), "patchbay.toml is missing!");
});

test("a mod has the colour that it has in the launcher", () => {
  // 7 * 31 + 'a' = 314, and 314 % 6 = 2.
  assert.equal(cable("a"), "bad");
  // Long ids pass the end of a 64-bit number, as in Rust.
  let sum = 7n;
  for (const byte of Buffer.from("patchbay.highway_colors")) sum = (sum * 31n + BigInt(byte)) % 2n ** 64n;
  assert.equal(cable("patchbay.highway_colors"), ["accent", "good", "bad", "info", "violet", "lime"][Number(sum % 6n)]);
});
