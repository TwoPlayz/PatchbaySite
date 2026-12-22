// The two calls of the check. Only the run that was started for an upload may make them.

import { whichRun } from "./actions.js";
import { dropFile, openFile } from "./files.js";
import { Refusal, json, log, readText } from "./http.js";
import { readResult } from "./result.js";
import { CHECK_LIFE, RESULT_SIZE, now } from "./settings.js";

const STATUS = { passed: "passed", needs_fix: "needs_fix", malicious: "blocked" };

export async function givePackage(request, id, env) {
  const run = await whichRun(request, env);
  const row = await env.DB.prepare(
    `UPDATE uploads SET status = 'checking'
     WHERE id = ?2 AND run_id = ?1 AND has_file = 1
       AND status IN ('queued', 'checking') AND started > ?3 - ${CHECK_LIFE}
     RETURNING size, user_id, login`,
  )
    .bind(run, id, now())
    .first();
  const file = row && (await openFile(env, id, row.size));
  if (!file) throw new Refusal(404, "not_found", "There is no file for this upload any more.");
  return new Response(file, {
    headers: {
      "content-type": "application/octet-stream",
      "x-submitter-id": String(row.user_id),
      "x-submitter-login": row.login,
    },
  });
}

export async function takeResult(request, id, env) {
  const run = await whichRun(request, env);
  const time = now();
  const isOver = () => new Refusal(409, "already_answered", "This upload has its result already.");
  const row = await env.DB.prepare("SELECT size, run_id FROM uploads WHERE id = ?").bind(id).first();
  if (row?.run_id !== run) throw new Refusal(403, "wrong_run", "This run does not check this upload.");
  const body = await readText(request, RESULT_SIZE);
  if (body === null) throw new Refusal(413, "too_large", "This result is too large.");

  const result = readResult(body, row.size);
  if (result) {
    // A file that was refused once stays refused.
    const known = await env.DB.prepare("SELECT 1 AS found FROM blocked WHERE sha256 = ? LIMIT 1").bind(result.sha256).first();
    if (known) result.verdict = "malicious";
  }
  const status = result ? STATUS[result.verdict] : "failed";
  const message = result ? null : "The check did not work. This is not the fault of your mod. Please upload it again.";
  const mod = result?.mod;
  // Both or none, and only for the first answer.
  const [taken] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE uploads SET status = ?1, message = ?2, result = ?3, sha256 = ?4, mod_id = ?5, mod_author = ?6, version = ?7,
         has_file = CASE WHEN ?1 = 'passed' THEN has_file ELSE 0 END
       WHERE id = ?8 AND status IN ('queued', 'checking') AND started > ?9 - ${CHECK_LIFE} RETURNING user_id`,
    ).bind(
      status,
      message,
      result && JSON.stringify(result),
      result?.sha256 ?? null,
      mod?.id ?? null,
      mod?.id.split(".")[0] ?? null,
      mod?.version ?? null,
      id,
      time,
    ),
    env.DB.prepare(
      `INSERT OR IGNORE INTO blocked (upload, sha256, size, user_id, at)
       SELECT id, sha256, size, user_id, ? FROM uploads WHERE id = ? AND status = 'blocked'`,
    ).bind(time, id),
  ]);
  if (!taken.results.length) throw isOver();
  if (status !== "passed") await dropFile(env, id);
  log("checked", { upload: id, status, user: taken.results[0].user_id });
  return json(200, { status });
}
