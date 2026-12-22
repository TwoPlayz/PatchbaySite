// The calls of the site about uploads.

import { addressHashes } from "./address.js";
import { randomHex } from "./crypto.js";
import { dropFile, hashFile, keepFile } from "./files.js";
import { startCheck } from "./github.js";
import { Refusal, json, log, logError, text } from "./http.js";
import { accountBlocked, allowance, isBlocked, reserve } from "./limits.js";
import { advance } from "./publishing.js";
import { ownPrefixes } from "./registry.js";
import { CHECK_LIFE, CONFIRM_LIFE, DAY, LIMITS, MINUTE, now } from "./settings.js";
import { isHuman } from "./turnstile.js";

const LIST = "id, status, created, started, message, mod_id, version, pull_number";

/** As the site knows it. */
function describe(row, env) {
  const { id, message, mod_id, version, pull_number } = row;
  const shown = {
    id,
    status: row.status === "receiving" ? "queued" : row.status,
    created: new Date(row.created * 1000).toISOString().replace(".000", ""),
  };
  // The site does not tell us what the file was called.
  if (mod_id) shown.file_name = `${mod_id}-${version}.patchbay`;
  if (pull_number) shown.pull_request = `https://github.com/${env.MODS_REPOSITORY}/pull/${pull_number}`;
  if (message) shown.message = message;
  return shown;
}

const notFound = () => new Refusal(404, "not_found", "This upload is not there any more.");

export async function me(user, env) {
  const [limits, authors] = await Promise.all([allowance(env, user, now()), ownPrefixes(env, user)]);
  // Not from GitHub's answer, so that no other address can get in.
  const avatar = `https://avatars.githubusercontent.com/u/${user.id}?v=4`;
  return json(200, { login: user.login, id: user.id, avatar, authors, limits });
}

function readSize(request) {
  if (request.headers.get("content-type") !== "application/octet-stream") {
    throw new Refusal(415, "wrong_type", "Send the file as application/octet-stream.");
  }
  const length = request.headers.get("content-length");
  if (length === null) throw new Refusal(411, "no_length", "The size of the file is missing.");
  const size = /^[0-9]{1,12}$/.test(length) ? Number(length) : 0;
  if (size === 0 || !request.body) throw new Refusal(400, "empty", "The file is empty.");
  if (size > LIMITS.fileSize) {
    throw new Refusal(413, "too_large", `The file is too large. At most ${LIMITS.fileSize / 1024 / 1024} MiB are possible.`);
  }
  return size;
}

export async function create(request, user, env) {
  const time = now();
  const size = readSize(request);
  if (user.since > time - LIMITS.accountAge) {
    const message = "Your GitHub account is too new. It has to be 7 days old before you can publish mods.";
    throw new Refusal(403, "account_too_new", message);
  }
  const proof = request.headers.get("x-turnstile") ?? "";
  const notHuman = () =>
    new Refusal(403, "not_human", "We could not make sure that you are not a program. Reload the page and try again.");
  if (!proof || proof.length > 2048) throw notHuman();

  const id = randomHex();
  await reserve(env, { id, user, addresses: await addressHashes(request, env, time), size, time });
  if (!(await isHuman(proof, request, env))) {
    // It still counts for the account and the address, but it takes no place from the others.
    await fail(env, id, "", { counted: 0, deleted: 1 });
    throw notHuman();
  }
  try {
    await keepFile(env, id, request.body, size);
  } catch (error) {
    logError("upload_broken", error, { upload: id });
    await fail(env, id, "The file did not arrive completely. Please upload it again.");
    throw new Refusal(400, "upload_broken", "The file did not arrive completely. Please try it again.");
  }
  if (await isKnownHarm(env, id, size)) {
    log("known_harm", { upload: id, user: user.id });
    await dropFile(env, id);
    return json(202, { id, status: "blocked" });
  }
  const queued = await env.DB.prepare(
    `UPDATE uploads SET status = 'queued', has_file = 1, started = ?1
     WHERE id = ?2 AND status = 'receiving' AND started > ?1 - ${CHECK_LIFE} RETURNING id`,
  )
    .bind(now(), id)
    .first();
  if (!queued) {
    await dropFile(env, id);
    throw new Refusal(408, "too_slow", "Sending the file took too long. Please try it again.");
  }
  try {
    const run = await startCheck(env, id);
    await env.DB.prepare("UPDATE uploads SET run_id = ? WHERE id = ?").bind(run, id).run();
  } catch (error) {
    logError("check_not_started", error, { upload: id });
    await fail(env, id, "The check could not be started. Please upload the file again later.");
    await dropFile(env, id);
    throw new Refusal(503, "check_unavailable", "The check does not work right now. Please try it again later.");
  }
  log("uploaded", { upload: id, user: user.id, size });
  return json(202, { id, status: "queued" });
}

async function fail(env, id, message, { counted = 1, deleted = 0 } = {}) {
  await env.DB.prepare(
    "UPDATE uploads SET status = 'failed', message = ?, counted = ?, deleted = ?, has_file = 0 WHERE id = ?",
  )
    .bind(message || null, counted, deleted, id)
    .run();
}

/**
 * Whether this very file was blocked before. Hashing takes too long to do it for every file, but one that
 * is not even as long as a blocked one cannot be the same.
 */
async function isKnownHarm(env, id, size) {
  const candidate = await env.DB.prepare("SELECT 1 AS found FROM blocked WHERE size = ? LIMIT 1").bind(size).first();
  if (!candidate) return false;
  // If this does not work, the check finds it once more.
  const sha256 = await hashFile(env, id).catch((error) => logError("not_hashed", error, { upload: id }));
  if (!sha256) return false;
  const known = await env.DB.prepare("SELECT 1 AS found FROM blocked WHERE sha256 = ? LIMIT 1").bind(sha256).first();
  if (!known) return false;
  await env.DB.batch([
    env.DB.prepare("UPDATE uploads SET status = 'blocked', sha256 = ?, message = ? WHERE id = ?").bind(
      sha256,
      "This file was refused before, because it was made to do harm.",
      id,
    ),
    env.DB.prepare("INSERT OR IGNORE INTO blocked (upload, sha256, size, user_id, at) SELECT id, sha256, size, user_id, ? FROM uploads WHERE id = ?").bind(now(), id),
  ]);
  return true;
}

export async function list(user, env) {
  await settleOld(env, now(), user.id);
  const { results } = await env.DB.prepare(
    `SELECT ${LIST} FROM uploads WHERE user_id = ? AND deleted = 0 ORDER BY created DESC, rowid DESC LIMIT 20`,
  )
    .bind(user.id)
    .all();
  return json(200, { uploads: results.map((row) => describe(row, env)) });
}

export async function show(id, user, env, ctx) {
  const time = now();
  // While it is published, the site has the result already. It can be large, and the site asks often.
  const find = () =>
    env.DB.prepare(
      `SELECT ${LIST}, next_try, lease_until, CASE WHEN status = 'publishing' THEN NULL ELSE result END AS result
       FROM uploads WHERE id = ? AND user_id = ? AND deleted = 0`,
    )
      .bind(id, user.id)
      .first();
  let row = await find();
  if (!row) throw notFound();
  if (isOld(row, time)) {
    await settleOld(env, time, user.id);
    row = await find();
    if (!row) throw notFound();
  }
  // Publishing goes on whenever somebody looks, and once an hour.
  const canGoOn = row.next_try <= time && row.lease_until <= time;
  if (canGoOn && ["publishing", "waiting_for_review"].includes(row.status)) ctx.waitUntil(advance(env, id));
  const shown = JSON.stringify(describe(row, env));
  // The result is JSON already. Reading and writing it again would only take time.
  return text(200, row.result ? `${shown.slice(0, -1)},"result":${row.result}}` : shown);
}

const isOld = ({ status, started, created }, time) =>
  (["receiving", "queued", "checking"].includes(status) && started <= time - CHECK_LIFE) ||
  (status === "passed" && created <= time - CONFIRM_LIFE);

/** Ends checks that never answered, and files that nobody published. For one account, or for all. */
async function settleOld(env, time, user = null) {
  const settle = async (where, message) => {
    const { results } = await env.DB.prepare(
      `UPDATE uploads SET status = 'failed', message = ?1, has_file = 0
       WHERE ${where} AND (?3 IS NULL OR user_id = ?3) RETURNING id`,
    )
      .bind(message, time, user)
      .all();
    for (const { id } of results) await dropFile(env, id);
    return results.length;
  };
  const silent = await settle(
    `status IN ('receiving', 'queued', 'checking') AND started <= ?2 - ${CHECK_LIFE}`,
    "The check did not answer. This is not the fault of your mod. Please upload it again.",
  );
  if (silent) log("checks_without_answer", { count: silent });
  await settle(
    `status = 'passed' AND created <= ?2 - ${CONFIRM_LIFE}`,
    "Files are deleted after a day, and this one was not published. Please upload it again.",
  );
}

export async function publish(id, user, env, ctx) {
  const time = now();
  if (await isBlocked(env, user)) throw accountBlocked();
  await settleOld(env, time, user.id);
  const confirmed = await env.DB.prepare(
    `UPDATE uploads SET status = 'publishing', message = NULL, confirmed = ?1, tries = 0, next_try = 0
     WHERE id = ?2 AND user_id = ?3 AND deleted = 0 AND status = 'passed' AND has_file = 1
       AND NOT EXISTS (
         SELECT 1 FROM uploads AS other
         WHERE other.mod_id = uploads.mod_id AND lower(other.version) = lower(uploads.version) AND other.id <> uploads.id
           AND other.status IN ('publishing', 'waiting_for_review', 'published'))
     RETURNING id`,
  )
    .bind(time, id, user.id)
    .first();
  if (!confirmed) {
    const row = await env.DB.prepare("SELECT status FROM uploads WHERE id = ? AND user_id = ? AND deleted = 0")
      .bind(id, user.id)
      .first();
    if (!row) throw notFound();
    // Pressed twice.
    if (["publishing", "waiting_for_review", "published"].includes(row.status)) return json(202, { id, status: row.status });
    if (row.status === "passed") {
      const isOwn = await env.DB.prepare(
        `SELECT 1 AS found FROM uploads AS mine JOIN uploads AS other
           ON other.mod_id = mine.mod_id AND lower(other.version) = lower(mine.version) AND other.id <> mine.id
         WHERE mine.id = ? AND other.user_id = mine.user_id
           AND other.status IN ('publishing', 'waiting_for_review', 'published') LIMIT 1`,
      )
        .bind(id)
        .first();
      const message = isOwn
        ? "This version was submitted already. Raise the version number for a new one."
        : "Somebody else submitted a mod with this id and version before you. If it is not from your team, choose another id.";
      throw new Refusal(409, "version_taken", message);
    }
    throw new Refusal(409, "not_passed", "Only a mod that has passed the check can be published.");
  }
  log("confirmed", { upload: id, user: user.id });
  ctx.waitUntil(advance(env, id));
  return json(202, { id, status: "publishing" });
}

/** A check that still runs keeps its place, so that nobody gets more than one at a time this way. */
export async function forget(id, user, env) {
  const forgotten = await env.DB.prepare(
    `UPDATE uploads SET deleted = 1, has_file = 0
     WHERE id = ? AND user_id = ? AND deleted = 0 AND status NOT IN ('publishing', 'waiting_for_review', 'published')
     RETURNING id`,
  )
    .bind(id, user.id)
    .first();
  if (!forgotten) {
    const row = await env.DB.prepare("SELECT status FROM uploads WHERE id = ? AND user_id = ? AND deleted = 0")
      .bind(id, user.id)
      .first();
    if (!row) throw notFound();
    throw new Refusal(409, "published", "This mod is on its way to the list. Ask the maintainers in its pull request to take it back.");
  }
  await dropFile(env, id);
  return json(200, { id });
}

/** The hourly round for the table. */
export async function tidy(env, time) {
  await settleOld(env, time);
  await env.DB.batch([
    env.DB.prepare("UPDATE uploads SET address = NULL WHERE address IS NOT NULL AND created <= ?").bind(time - DAY),
    env.DB.prepare("DELETE FROM sign_ins WHERE at <= ?").bind(time - DAY),
    // The preview is the largest part by far, and nobody needs it after the file is gone.
    env.DB.prepare(
      `UPDATE uploads SET has_file = 0, result = json_set(result, '$.mod.icon', NULL, '$.mod.readme', '')
       WHERE created BETWEEN ? AND ? AND status <> 'publishing'
         AND (json_extract(result, '$.mod.icon') IS NOT NULL OR json_extract(result, '$.mod.readme') <> '')`,
    ).bind(time - 3 * DAY, time - DAY - 10 * MINUTE),
    env.DB.prepare(
      "DELETE FROM uploads WHERE created <= ? AND cleaning = 0 AND status NOT IN ('publishing', 'waiting_for_review')",
    ).bind(time - 30 * DAY),
  ]);
}
