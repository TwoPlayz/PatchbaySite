// From a confirmed upload to a pull request in patchbay-mods.
//
// It can stop at any moment: GitHub does not answer, or the Worker has computed for too long. So every step
// writes down what it is about to do, looks what is there already, and can be repeated. A lease makes
// sure that only one Worker at a time works on an upload.

import { randomHex } from "./crypto.js";
import { dropFile, openFile } from "./files.js";
import { OutOfCalls, Repository, budget } from "./github.js";
import { log, logError } from "./http.js";
import { branchName, fileName, parseAuthors, pullRequest, submissionPath, submissionToml, tagName, withAuthor } from "./registry.js";
import { HOUR, MINUTE, now } from "./settings.js";

const LEASE = 2 * MINUTE;
/** After about a minute the author is asked to try again later. */
const TRIES = 5;
const CHECKS = ["check.yml", "files.yml"];
const CHECKS_TIME = 30 * MINUTE;

const COLUMNS = `id, user_id, login, status, size, sha256, mod_id, mod_author, version, confirmed, tries,
  release_id, released, branched, commit_sha, pull_number, cleaning`;

/** It cannot be published. `status` is what becomes of the upload. */
class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

class LostLease extends Error {}

class Job {
  constructor(env, row, lease, calls) {
    Object.assign(this, { env, row, lease, calls });
  }

  /** Also makes the lease longer. */
  async save(fields) {
    const names = Object.keys(fields);
    const row = await this.env.DB.prepare(
      `UPDATE uploads SET ${names.map((name) => `${name} = ?, `).join("")}lease_until = ?
       WHERE id = ? AND lease = ? RETURNING ${COLUMNS}`,
    )
      .bind(...Object.values(fields), now() + LEASE, this.row.id, this.lease)
      .first();
    if (!row) throw new LostLease();
    this.row = row;
  }

  async finish(fields) {
    await this.env.DB.prepare(
      `UPDATE uploads SET ${Object.keys(fields).map((name) => `${name} = ?, `).join("")}lease = NULL, lease_until = 0
       WHERE id = ? AND lease = ?`,
    )
      .bind(...Object.values(fields), this.row.id, this.lease)
      .run();
  }

  async mods() {
    const { env, calls } = this;
    const permissions = { contents: "write", pull_requests: "write" };
    if (env.AUTO_MERGE === "on") permissions.actions = "read";
    this.github ??= await Repository.open(env, env.MODS_REPOSITORY, permissions, calls);
    return this.github;
  }
}

/** Goes on with an upload, if there is something to do and nobody else is doing it. */
export async function advance(env, id, calls = budget()) {
  const lease = randomHex();
  const time = now();
  // Counted first: if the Worker is stopped in the middle, nothing else would know of it.
  const row = await env.DB.prepare(
    `UPDATE uploads SET lease = ?1, lease_until = ?2 + ${LEASE}, tries = tries + 1
     WHERE id = ?3 AND lease_until <= ?2 AND next_try <= ?2
       AND (status IN ('publishing', 'waiting_for_review') OR cleaning = 1)
     RETURNING ${COLUMNS}`,
  )
    .bind(lease, time, id)
    .first();
  if (!row) return;
  const job = new Job(env, row, lease, calls);
  const { tries } = row;
  const giveUp = () => {
    const message = "GitHub does not answer right now, so nothing was published. Please try it again later.";
    return job.finish({ status: "passed", message, tries: 0, next_try: 0, cleaning: 1 });
  };
  const canGiveUp = () => job.row.status === "publishing" && !job.row.pull_number;
  if (canGiveUp() && tries > TRIES) return giveUp();
  try {
    const pause = await work(job);
    await job.finish({ tries: 0, next_try: now() + pause });
  } catch (error) {
    if (error instanceof LostLease) return;
    // Not a failure. The next one has calls again.
    if (error instanceof OutOfCalls) return job.finish({ tries: tries - 1, next_try: 0 });
    logError("publishing_failed", error, { upload: id, tries });
    if (canGiveUp() && tries >= TRIES) return giveUp();
    await job.finish({ next_try: now() + Math.min(HOUR, 3 * 2 ** tries) });
  }
}

/** Returns how many seconds to wait before looking at it again. */
async function work(job) {
  try {
    if (job.row.cleaning) await cleanUp(job);
    if (job.row.status === "publishing") return await publish(job);
    if (job.row.status === "waiting_for_review") return await follow(job);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    log("refused", { upload: job.row.id, status: error.status });
    await dropFile(job.env, job.row.id);
    await job.save({ status: error.status, message: error.message, has_file: 0, cleaning: 1 });
    await cleanUp(job);
  }
  return 0;
}

async function publish(job) {
  const github = await job.mods();
  if (job.row.pull_number) return waitForChecks(job, github);
  const main = await readMain(job, github);
  await release(job, github);
  await commit(job, github, main);
  const { env, row } = job;
  let pull = await findPull(job, github);
  if (!pull) {
    const { about } = await env.DB.prepare("SELECT json_remove(result, '$.mod.icon') AS about FROM uploads WHERE id = ?")
      .bind(row.id)
      .first();
    const text = pullRequest(env, row, JSON.parse(about), main.isNew);
    pull = await github.post("pulls", { ...text, head: branchName(row), base: "main" });
  }
  log("pull_request", { upload: row.id, number: pull.number });
  const waits = env.AUTO_MERGE === "on" && (await isUnremarkable(job));
  await job.save({ pull_number: pull.number, status: waits ? "publishing" : "waiting_for_review", has_file: 0 });
  await dropFile(env, row.id);
  return waits ? 30 : MINUTE;
}

async function isUnremarkable({ env, row }) {
  const { count } = await env.DB.prepare("SELECT json_array_length(result, '$.attention') AS count FROM uploads WHERE id = ?")
    .bind(row.id)
    .first();
  return count === 0;
}

/** Whether the account may publish this version, by what is on `main` at this moment. */
async function readMain(job, github) {
  const { env, row } = job;
  const { mod_id, mod_author, version, user_id } = row;
  // Git refuses tags with this end.
  if (version.toLowerCase().endsWith(".lock")) {
    throw new Refused("needs_fix", "The version number must not end with .lock. Please choose another one.");
  }
  const head = (await github.get("git/ref/heads/main")).object.sha;
  const toml = await github.read("authors.toml", head);
  const accounts = parseAuthors(toml).get(mod_author);
  if (accounts && !accounts.includes(user_id)) {
    throw new Refused("needs_fix", `Mods that start with "${mod_author}." belong to somebody else. Choose another first part for the id.`);
  }
  if (!accounts) {
    const taken = new Refused("needs_fix", `The name "${mod_author}" is taken already. Choose another first part for the id.`);
    // It could have been removed from the list. Whoever got the name then could send updates to its players.
    const root = await github.get(`git/trees/${head}`);
    const mods = root.tree.find(({ path, type }) => path === "mods" && type === "tree");
    const { tree, truncated } = mods ? await github.get(`git/trees/${mods.sha}`) : { tree: [] };
    if (truncated) throw new RangeError("too many mods for one answer");
    if (tree.some(({ path }) => path.startsWith(`${mod_author}.`))) throw taken;
    const earlier = await env.DB.prepare(
      `SELECT 1 AS found FROM uploads WHERE mod_author = ? AND user_id <> ? AND (confirmed, id) < (?, ?)
       AND status IN ('publishing', 'waiting_for_review') LIMIT 1`,
    )
      .bind(mod_author, user_id, row.confirmed, row.id)
      .first();
    if (earlier) throw taken;
  } else {
    // Windows makes no difference between upper and lower case in names of files.
    const wanted = `${version}.toml`.toLowerCase();
    const versions = (await github.find(`contents/mods/${mod_id}?ref=${head}`)) ?? [];
    if (versions.some(({ name }) => name.toLowerCase() === wanted)) {
      throw new Refused("needs_fix", `Version ${version} is published already. Raise the version number for a new one.`);
    }
  }
  return { head, toml, isNew: !accounts };
}

/** The upload is named in the text of its release, so that no other one is ever taken for it. */
const releaseText = (row) => `Uploaded on the Patchbay website by the GitHub account number ${row.user_id}. Upload ${row.id}.`;

async function findRelease(job, github) {
  const releases = await github.get("releases?per_page=30");
  return releases.find(({ tag_name, body }) => tag_name === tagName(job.row) && body === releaseText(job.row)) ?? null;
}

const tagPath = (row) => `git/refs/tags/${tagName(row)}`;

/** The public file. It stays a draft, which nobody sees, until GitHub has the bytes that were checked. */
async function release(job, github) {
  const { row } = job;
  let found = null;
  if (row.release_id) found = await github.find(`releases/${row.release_id}`);
  else if (row.release_id === 0) found = await findRelease(job, github);
  if (!found) {
    if (row.released) await github.delete(tagPath(row));
    else if (await github.find(`git/ref/tags/${tagName(row)}`)) {
      throw new Refused("needs_fix", `Version ${row.version} exists already. Raise the version number for a new one.`);
    }
    await job.save({ release_id: 0, released: 0 });
    const draft = { tag_name: tagName(row), name: tagName(row), body: releaseText(row), draft: true, make_latest: "false" };
    found = await github.post("releases", draft);
  }
  if (job.row.release_id !== found.id) await job.save({ release_id: found.id });
  await putFile(job, github, found);
  if (found.draft) {
    await job.save({ released: 1 });
    found = await github.patch(`releases/${found.id}`, { draft: false, make_latest: "false" });
  }
  if (found.draft || found.tag_name !== tagName(row)) throw new TypeError("the release is not public");
}

/** Afterwards the release has exactly one file, and it is the one that was checked. */
async function putFile(job, github, { id, assets }) {
  const { env, row } = job;
  const isChecked = ({ name, state, size, digest }) =>
    name === fileName(row) && state === "uploaded" && size === row.size && digest === `sha256:${row.sha256}`;
  let kept = null;
  for (const asset of assets) {
    if (!kept && isChecked(asset)) kept = asset;
    else await github.delete(`releases/assets/${asset.id}`);
  }
  if (kept) return;
  const body = await openFile(env, row.id, row.size);
  if (!body) throw new Refused("failed", "Your file is not there any more. Please upload it again.");
  let asset = await github.upload(id, fileName(row), body);
  for (let wait = 1; !asset.digest && wait <= 3; wait++) {
    await new Promise((resolve) => setTimeout(resolve, wait * 500));
    asset = await github.get(`releases/assets/${asset.id}`);
  }
  if (isChecked(asset)) return;
  await github.delete(`releases/assets/${asset.id}`);
  if (!asset.digest) throw new TypeError("GitHub names no hash");
  log("other_bytes", { upload: row.id });
  throw new Refused("failed", "The stored file is not the one that was checked, so it was not published. Please upload it again.");
}

/** A branch with one commit on top of the `main` we have read. */
async function commit(job, github, main) {
  const { env, row } = job;
  if (row.commit_sha && !main.isMoved) return;
  const files = [{ path: submissionPath(row), content: submissionToml(env, row, now()) }];
  if (main.isNew) files.push({ path: "authors.toml", content: withAuthor(main.toml, row) });
  const base = await github.get(`git/commits/${main.head}`);
  const tree = await github.post("git/trees", {
    base_tree: base.tree.sha,
    tree: files.map((file) => ({ ...file, mode: "100644", type: "blob" })),
  });
  const { sha } = await github.post("git/commits", {
    message: `Add ${row.mod_id} ${row.version}`,
    tree: tree.sha,
    parents: [main.head],
  });
  await job.save({ branched: 1 });
  const branch = `heads/${branchName(row)}`;
  if (await github.find(`git/ref/${branch}`)) await github.patch(`git/refs/${branch}`, { sha, force: true });
  else await github.post("git/refs", { ref: `refs/${branch}`, sha });
  await job.save({ commit_sha: sha });
}

/** The branch is named after the upload, so there is never more than one. */
async function findPull({ env, row }, github) {
  const [owner] = env.MODS_REPOSITORY.split("/");
  const pulls = await github.get(`pulls?state=all&head=${owner}:${branchName(row)}`);
  return pulls[0] ?? null;
}

/** What became of the pull request. `null` while it is open. */
async function isSettled(job, github, pull) {
  if (pull.merged_at) {
    await github.delete(`git/refs/heads/${branchName(job.row)}`);
    await job.save({ status: "published", message: null, has_file: 0 });
    log("published", { upload: job.row.id });
    return true;
  }
  if (pull.state !== "closed") return false;
  throw new Refused("needs_fix", "A maintainer closed the pull request without adding the mod. Look there for the reason.");
}

async function follow(job) {
  const github = await job.mods();
  const { row } = job;
  const pull = await github.get(`pulls/${row.pull_number}`);
  if (await isSettled(job, github, pull)) return 0;
  // Two new authors at once change the same place of authors.toml. After one of them is merged, the other
  // needs a new commit. If a maintainer changed the branch, it is left alone.
  if (pull.mergeable === false && pull.head.sha === row.commit_sha) {
    await commit(job, github, { ...(await readMain(job, github)), isMoved: true });
  }
  return MINUTE;
}

/** With AUTO_MERGE. Everything unusual is left to a person. */
async function waitForChecks(job, github) {
  const { row } = job;
  const leave = async (why) => {
    log("left_to_a_person", { upload: row.id, why });
    await job.save({ status: "waiting_for_review" });
    return MINUTE;
  };
  const pull = await github.get(`pulls/${row.pull_number}`);
  if (await isSettled(job, github, pull)) return 0;
  if (job.env.AUTO_MERGE !== "on") return leave("switched off");
  if (pull.head.sha !== row.commit_sha) return leave("changed");
  const { workflow_runs: runs } = await github.get(`actions/runs?head_sha=${row.commit_sha}&per_page=50`);
  const results = CHECKS.map((name) => {
    const of = runs.filter((run) => run.path.split("@")[0] === `.github/workflows/${name}`);
    const newest = of.sort((a, b) => b.id - a.id)[0];
    return newest?.status === "completed" ? newest.conclusion : null;
  });
  if (results.some((result) => result && result !== "success")) return leave("not green");
  if (results.includes(null)) return now() - row.confirmed > CHECKS_TIME ? leave("no answer") : 20;
  // Something may have changed since the pull request was made.
  await readMain(job, github);
  const merged = await github.put(`pulls/${row.pull_number}/merge`, {
    sha: row.commit_sha,
    merge_method: "squash",
    commit_title: `Add ${row.mod_id} ${row.version} (#${row.pull_number})`,
    commit_message: "",
  });
  if (!merged?.merged) return leave("not allowed");
  await isSettled(job, github, { merged_at: true });
  return 0;
}

/** Takes everything away that was made on GitHub for an upload that will not be published. */
async function cleanUp(job) {
  const github = await job.mods();
  if (job.row.branched && !job.row.pull_number) {
    // GitHub may have made the pull request and only its answer was lost.
    const pull = await findPull(job, github);
    if (pull) {
      await dropFile(job.env, job.row.id);
      await job.save({ pull_number: pull.number, status: "waiting_for_review", message: null, has_file: 0, cleaning: 0 });
      return;
    }
  }
  const { row } = job;
  if (row.branched) await github.delete(`git/refs/heads/${branchName(row)}`);
  const id = row.release_id ?? null;
  const release = id === 0 ? (await findRelease(job, github))?.id : id;
  if (release) await github.delete(`releases/${release}`);
  if (row.released) await github.delete(tagPath(row));
  await job.save({ cleaning: 0, release_id: null, released: 0, branched: 0, commit_sha: null });
  log("cleaned_up", { upload: row.id });
}

/** The hourly round: whatever nobody looked at. */
export async function goOn(env) {
  const calls = budget();
  const { results } = await env.DB.prepare(
    `SELECT id FROM uploads WHERE (status IN ('publishing', 'waiting_for_review') OR cleaning = 1)
       AND next_try <= ? AND lease_until <= ?
     ORDER BY status = 'waiting_for_review', next_try LIMIT 20`,
  )
    .bind(now(), now())
    .all();
  for (const { id } of results) {
    // Enough for one that has everything still ahead of it.
    if (calls.left < 25) break;
    await advance(env, id, calls);
  }
}
