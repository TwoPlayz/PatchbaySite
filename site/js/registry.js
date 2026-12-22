// The list of mods. Strangers wrote what is in it, so everything is checked before it is used.

import { line } from "./text.js";
import { compare, isPrerelease, matches, parse } from "./versions.js";

const ID = /^[a-z][a-z0-9_]{1,31}\.[a-z][a-z0-9_]{1,31}$/;
const HASH = /^[0-9a-f]{64}$/;
const HOST = /^[a-z0-9.-]{1,253}$/;

export const isId = (text) => ID.test(text);

const texts = (value) => (Array.isArray(value) ? value.map(line).filter(Boolean) : []);
const date = (text) => new Date(Number.isNaN(Date.parse(text)) ? 0 : text);
const isTrust = (text) => text === "checked" || text === "reviewed";
const isSide = (text) => text === "client" || text === "lobby";
const keys = (value) => Object.keys(value ?? {}).filter(isId);

export function hosts(value) {
  return (Array.isArray(value) ? value : []).filter((host) => typeof host === "string" && HOST.test(host));
}

/** A web address, or `null`. */
export function web(address) {
  if (typeof address !== "string" || !/^https?:\/\//.test(address)) return null;
  return URL.canParse(address) ? new URL(address).href : null;
}

function summary(entry) {
  const { id, name, latest, side, trust, icon } = entry ?? {};
  if (!isId(id) || !line(name) || !parse(latest) || !isTrust(trust) || !isSide(side)) return null;
  return {
    id,
    name: line(name),
    description: line(entry.description),
    authors: texts(entry.authors),
    tags: texts(entry.tags),
    side,
    trust,
    latest,
    icon: HASH.test(icon) ? icon : null,
    updated: date(entry.updated),
  };
}

/** `mods.json` */
export function readMods(answer) {
  if (!Array.isArray(answer?.mods)) throw new Error("this is no list of mods");
  return answer.mods.map(summary).filter(Boolean);
}

function readVersion(entry) {
  const { manifest, trust } = entry ?? {};
  if (!parse(manifest?.version) || !line(manifest.name) || !isTrust(trust) || !isSide(manifest.side)) return null;
  return {
    version: manifest.version,
    name: line(manifest.name),
    description: line(manifest.description),
    authors: texts(manifest.authors),
    tags: texts(manifest.tags),
    license: line(manifest.license),
    website: web(manifest.website),
    side: manifest.side,
    hasCode: Boolean(manifest.code),
    hosts: hosts(manifest.internet?.hosts),
    needs: keys(manifest.dependencies),
    optional: keys(manifest.optional),
    conflicts: keys(manifest.conflicts).map((id) => ({ id, reason: line(manifest.conflicts[id]?.reason) })),
    size: Number.isFinite(entry.size) ? entry.size : null,
    published: date(entry.published),
    trust,
    icon: HASH.test(entry.icon) ? entry.icon : null,
    readme: HASH.test(entry.readme) ? entry.readme : null,
    isYanked: Boolean(entry.yanked),
  };
}

const DANGER = ["moderate", "high", "critical"];

/** Why a version was withdrawn, or `null`. A line that cannot be read counts, to be on the safe side. */
export function withdrawn(advisories, id, version) {
  const all = Array.isArray(advisories?.advisories) ? advisories.advisories : [];
  const found = all
    .filter((advisory) => advisory?.id === id && matches(advisory.versions, version) !== false)
    .sort((a, b) => DANGER.indexOf(b.severity) - DANGER.indexOf(a.severity));
  return found.length ? line(found[0].reason) || "No reason was given." : null;
}

/**
 * `mods/<id>.json` with all versions, newest first. `current` is the one that new players get, as in
 * the launcher: a pre-release only if there is nothing else.
 */
export function readMod(answer, id, advisories) {
  if (answer?.id !== id || !Array.isArray(answer.versions)) throw new Error("this is no mod");
  const versions = answer.versions
    .map(readVersion)
    .filter(Boolean)
    .map((entry) => ({ ...entry, withdrawn: withdrawn(advisories, id, entry.version) }))
    .sort((a, b) => compare(b.version, a.version));
  if (!versions.length) throw new Error("this mod has no version");
  const offered = versions.filter((entry) => !entry.isYanked && !entry.withdrawn);
  const current = offered.find((entry) => !isPrerelease(entry.version)) ?? offered[0] ?? versions[0];
  return { id, versions, current, isOffered: offered.length > 0 };
}

/** Every word has to appear somewhere. Matches in the name come first, then the chosen order. */
export function find(mods, { search = "", tags = [], order = "updated" } = {}) {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const name = (mod) => mod.name.toLowerCase();
  const found = mods
    .filter((mod) => tags.every((tag) => mod.tags.includes(tag)))
    .filter((mod) => {
      const all = [mod.name, mod.id, mod.description, ...mod.authors, ...mod.tags].join(" ").toLowerCase();
      return words.every((word) => all.includes(word));
    });
  if (order === "name") found.sort((a, b) => name(a).localeCompare(name(b), "en"));
  else found.sort((a, b) => b.updated - a.updated);
  const isNamed = (mod) => words.every((word) => name(mod).includes(word));
  return found.sort((a, b) => isNamed(b) - isNamed(a));
}

export class Missing extends Error {}

/** Reads the files of a list. */
export class Registry {
  #address;
  #fetch;

  constructor(address, fetch) {
    this.#address = address;
    this.#fetch = fetch;
  }

  icon(hash) {
    return `${this.#address}icons/${hash}.png`;
  }

  async mods() {
    return readMods(await this.#json("mods.json"));
  }

  async mod(id) {
    if (!isId(id)) throw new Missing(id);
    const [answer, advisories] = await Promise.all([
      this.#json(`mods/${id}.json`),
      this.#json("advisories.json").catch(() => null),
    ]);
    // Without the second one nobody can say here whether a version was withdrawn.
    return { ...readMod(answer, id, advisories), isUnsure: !Array.isArray(advisories?.advisories) };
  }

  async readme(hash) {
    const response = await this.#get(`readmes/${hash}.md`);
    return response.text();
  }

  async #json(path) {
    const response = await this.#get(path);
    return response.json();
  }

  async #get(path) {
    const response = await this.#fetch(this.#address + path, { signal: AbortSignal.timeout(15_000) });
    if (response.status === 404) throw new Missing(path);
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return response;
  }
}
