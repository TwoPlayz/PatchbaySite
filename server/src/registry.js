// The texts that end up in patchbay-mods, and reading who may submit what. Strangers wrote parts of them.

import { log } from "./http.js";

const LOGIN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * `authors.toml` as a map from the first part of a mod's id to the numbers of its accounts. It only knows
 * the way of writing that the file describes. Anything else is an error, because a wrong guess could give
 * somebody the mods of others.
 */
export function parseAuthors(toml) {
  const authors = new Map();
  for (const line of toml.split(/\r?\n/)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const [, author, inner] = /^\s*"?([A-Za-z0-9_-]+)"?\s*=\s*\{([^{}#]*)\}\s*(?:#.*)?$/.exec(line) ?? [];
    if (!author || authors.has(author)) throw new SyntaxError("authors.toml is written in a way we do not know");
    const accounts = inner.trim() === "" ? [] : inner.split(",");
    authors.set(
      author,
      accounts.map((account) => {
        const [, number] = /^\s*"?[A-Za-z0-9_-]+"?\s*=\s*([1-9][0-9]{0,15})\s*$/.exec(account) ?? [];
        if (!number) throw new SyntaxError("authors.toml is written in a way we do not know");
        return Number(number);
      }),
    );
  }
  return authors;
}

/** What the site shows. It may be a few minutes old, so publishing does not rely on it. */
export async function ownPrefixes(env, user) {
  try {
    const address = `https://raw.githubusercontent.com/${env.MODS_REPOSITORY}/main/authors.toml`;
    const response = await fetch(address, { cf: { cacheTtl: 300, cacheEverything: true }, signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new TypeError();
    const authors = parseAuthors(await response.text());
    return [...authors].filter(([, accounts]) => accounts.includes(user.id)).map(([author]) => author);
  } catch {
    log("authors_unreadable");
    return [];
  }
}

/** Nothing that needs escaping gets this far, and if it does, there will be no file. */
function quoted(value) {
  if (!/^[A-Za-z0-9 ._~:/?#@!$&()*+,;=%-]*$/.test(value)) throw new TypeError("not safe in TOML");
  return `"${value}"`;
}

export const fileName = ({ mod_id, version }) => `${mod_id}-${version}.patchbay`;
export const tagName = ({ mod_id, version }) => `${mod_id}-${version}`;
export const submissionPath = ({ mod_id, version }) => `mods/${mod_id}/${version}.toml`;
/** The number and name are in it for the checks of patchbay-mods, which only see the App as the author. */
export const branchName = ({ user_id, login, id }) => `site/${user_id}/${login}/${id}`;

const downloadAddress = (env, upload) =>
  `https://github.com/${env.MODS_REPOSITORY}/releases/download/${tagName(upload)}/${fileName(upload)}`;

export function submissionToml(env, upload, time) {
  const published = new Date(time * 1000).toISOString().replace(/\.\d+Z$/, "Z");
  return [
    `url = ${quoted(downloadAddress(env, upload))}`,
    `sha256 = ${quoted(upload.sha256)}`,
    `published = ${quoted(published)}`,
    "",
  ].join("\n");
}

/** The file with a line for a new author at the end. */
export function withAuthor(toml, { mod_author, login, user_id }) {
  if (!/^[a-z][a-z0-9_]{1,31}$/.test(mod_author) || !LOGIN.test(login) || !Number.isSafeInteger(user_id)) {
    throw new TypeError("not safe in TOML");
  }
  const added = `${toml.replace(/\n*$/, "\n")}${mod_author} = { ${login} = ${user_id} }\n`;
  // Whatever was at the end of the file, the line has to mean what we think.
  if (!parseAuthors(added).get(mod_author)?.includes(user_id)) throw new SyntaxError("the new line got lost");
  return added;
}

/** Control characters, and marks that make a text read differently from what it is. */
const CONFUSING = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;
const oneLine = (value) => String(value ?? "").replace(/\s+/g, " ").replace(CONFUSING, "").trim();
const manyLines = (value) =>
  String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\t/g, "    ").replace(CONFUSING, ""))
    .join("\n");

/**
 * The only way a stranger's text gets into Markdown. In such a block nothing has a meaning, no mention, no
 * link and no HTML, and it only ends with more backticks than the text has in a row.
 */
export function block(value) {
  const shown = value.replace(/`{10,}/g, "``````````");
  const longest = Math.max(0, ...[...shown.matchAll(/`+/g)].map(([run]) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${shown}\n${fence}`;
}

/** GitHub takes 65536 characters for all together. */
const cut = (value, limit) => (value.length > limit ? `${value.slice(0, limit).toWellFormed()}\n[...]` : value);

/** `about` is the result of the check. */
export function pullRequest(env, upload, about, isNew) {
  const { mod_id, version, login, user_id, sha256, mod_author } = upload;
  const { mod, attention } = about;
  const facts = [
    ["Name", mod.name],
    ["Authors", mod.authors.join(", ")],
    ["Description", mod.description],
    ["Who needs it", mod.side === "lobby" ? "everybody in the party" : "only the player"],
    ["Tags", mod.tags.join(", ") || "none"],
    ["Connects to", mod.hosts.join(", ") || "nothing"],
    ["Website", mod.website ?? "none"],
  ];
  const remarks = (about.problems ?? []).map((problem) => `${problem.code} ${problem.title}: ${problem.message}`);
  const parts = [
    `Submitted on the Patchbay website by the GitHub account \`${login}\`, number ${user_id}. The website's check has passed.`,
    `- Mod: \`${mod_id}\` ${version}`,
    `- File: ${downloadAddress(env, upload)}`,
    `- SHA-256: \`${sha256}\``,
    isNew ? `- New author: this adds \`${mod_author}\` to \`authors.toml\`.` : `- Author: \`${mod_author}\` is known.`,
    "",
    "### For the maintainer",
    "",
    attention.length ? block(cut(attention.map(oneLine).join("\n"), 15_000)) : "The check found nothing to look at more closely.",
    ...(remarks.length ? ["", "Warnings:", "", block(cut(remarks.map(oneLine).join("\n"), 8_000))] : []),
    "",
    "### What players will see",
    "",
    block(cut(facts.map(([name, value]) => `${name}: ${oneLine(value)}`).join("\n"), 12_000)),
    "",
    "<details><summary>Readme</summary>",
    "",
    block(cut(manyLines(mod.readme), 20_000)),
    "",
    "</details>",
  ];
  return { title: `Add ${mod_id} ${version}`, body: parts.join("\n") };
}
