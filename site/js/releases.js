// The newest version of Patchbay. GitHub answers 60 questions an hour, so the answer is kept for ten
// minutes, also if it was "there is none".

const GITHUB = "https://api.github.com";
const LAUNCHER = "Patchbay.exe";
// For people who make mods.
const TOOLS = "Patchbay-Dev.zip";
// Version 0.1.0 has only this one. When a newer one is there, delete everything that names it, also in
// home.js, index.html and site-tests.
const OLD = "Patchbay.zip";
const KEEP = 10 * 60 * 1000;
const PLACE = "patchbay.release-2";

/** What GitHub says about a release, or `null` if nobody can download Patchbay from it. */
export function read(answer, repository) {
  if (!answer || answer.draft || typeof answer.tag_name !== "string") return null;
  const start = `https://github.com/${repository}/releases/download/`;
  const files = (Array.isArray(answer.assets) ? answer.assets : []).filter(
    ({ state = "uploaded", browser_download_url: address }) => state === "uploaded" && String(address).startsWith(start),
  );
  const named = (name) => files.find((one) => one.name === name);
  const file = named(LAUNCHER) ?? named(OLD);
  if (!file) return null;
  const published = Date.parse(answer.published_at);
  return {
    version: answer.tag_name.replace(/^v(?=\d)/, ""),
    published: Number.isNaN(published) ? null : published,
    name: file.name,
    address: file.browser_download_url,
    size: Number.isFinite(file.size) ? file.size : null,
    sha256: /^sha256:([0-9a-f]{64})$/.exec(file.digest)?.[1] ?? null,
    tools: named(TOOLS)?.browser_download_url ?? null,
  };
}

function remember(storage, value) {
  try {
    storage.setItem(PLACE, JSON.stringify(value));
  } catch {
    // Full or forbidden. Then the next page asks again.
  }
}

function recall(storage, repository) {
  try {
    const kept = JSON.parse(storage.getItem(PLACE));
    return kept?.repository === repository ? kept : null;
  } catch {
    return null;
  }
}

/** `{ state: "found", release }`, `{ state: "none" }` or `{ state: "failed" }`. */
export async function newest(repository, { fetch, storage, now = Date.now() }) {
  const kept = recall(storage, repository);
  const age = now - kept?.asked;
  if (age >= 0 && age < KEEP) return kept.answer;
  const keep = (answer) => {
    remember(storage, { repository, asked: now, answer });
    return answer;
  };
  try {
    const response = await fetch(`${GITHUB}/repos/${repository}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(10_000),
    });
    // A new repository has no release, and one that is not public does not exist for strangers.
    if (response.status === 404) return keep({ state: "none" });
    if (response.ok) {
      const release = read(await response.json(), repository);
      return keep(release ? { state: "found", release } : { state: "none" });
    }
  } catch {
    // No connection, or no JSON.
  }
  // An old answer still leads to a file that exists.
  return keep(kept?.answer.state === "found" ? kept.answer : { state: "failed" });
}
