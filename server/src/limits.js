// Counting uploads. Asking and counting are one statement, and D1 runs one statement after the other:
// however many requests come at once, no more get through than there are places.

import { Refusal } from "./http.js";
import { CHECK_LIFE, DAY, HOUR, LIMITS } from "./settings.js";

const CHECKING = "status IN ('receiving', 'queued', 'checking')";

const RESERVE = `
  INSERT INTO uploads (id, user_id, login, address, created, started, status, size)
  SELECT ?1, ?2, ?3, ?4, ?6, ?6, 'receiving', ?7
  WHERE (SELECT count(*) FROM blocked WHERE user_id = ?2 AND forgiven = 0) < ${LIMITS.blocked}
    AND NOT EXISTS (SELECT 1 FROM uploads WHERE user_id = ?2 AND ${CHECKING} AND started > ?6 - ${CHECK_LIFE})
    AND (SELECT count(*) FROM uploads WHERE user_id = ?2 AND created > ?6 - ${HOUR}) < ${LIMITS.accountHour}
    AND (SELECT count(*) FROM uploads WHERE user_id = ?2 AND created > ?6 - ${DAY}) < ${LIMITS.accountDay}
    AND (SELECT count(*) FROM uploads WHERE address IN (?4, ?5) AND created > ?6 - ${HOUR}) < ${LIMITS.addressHour}
    AND (SELECT count(*) FROM uploads WHERE address IN (?4, ?5) AND created > ?6 - ${DAY}) < ${LIMITS.addressDay}
    AND (SELECT count(*) FROM uploads WHERE counted = 1 AND created > ?6 - ${DAY}) < ${LIMITS.totalDay}
  RETURNING id`;

/** Takes a place for this upload, or says which limit is reached. */
export async function reserve(env, { id, user, addresses, size, time }) {
  const [today, yesterday] = addresses;
  const reserved = await env.DB.prepare(RESERVE)
    .bind(id, user.id, user.login, today, yesterday, time, size)
    .first();
  if (!reserved) throw await explain(env, user, addresses, time);
}

export async function isBlocked(env, user) {
  const { count } = await env.DB.prepare("SELECT count(*) AS count FROM blocked WHERE user_id = ? AND forgiven = 0")
    .bind(user.id)
    .first();
  return count >= LIMITS.blocked;
}

export const accountBlocked = () =>
  new Refusal(403, "account_blocked", "This account sent files that were made to do harm, so it cannot publish mods any more.");

async function explain(env, user, [today, yesterday], time) {
  if (await isBlocked(env, user)) return accountBlocked();
  const running = await env.DB.prepare(
    `SELECT 1 AS found FROM uploads WHERE user_id = ? AND ${CHECKING} AND started > ?`,
  )
    .bind(user.id, time - CHECK_LIFE)
    .first();
  if (running) {
    return new Refusal(429, "check_running", "Your last file is still being checked. One check at a time is possible.", 30);
  }
  const mine = "You have used all your uploads for now.";
  const near = "Too many files came from your internet connection.";
  const rules = [
    ["account_limit", mine, "user_id = ?", [user.id], LIMITS.accountDay, DAY],
    ["account_limit", mine, "user_id = ?", [user.id], LIMITS.accountHour, HOUR],
    ["address_limit", near, "address IN (?, ?)", [today, yesterday], LIMITS.addressDay, DAY],
    ["address_limit", near, "address IN (?, ?)", [today, yesterday], LIMITS.addressHour, HOUR],
    ["total_limit", "So many mods were uploaded today that no more can be checked.", "counted = 1", [], LIMITS.totalDay, DAY],
  ];
  for (const [code, message, where, values, limit, window] of rules) {
    // The upload that has to become too old before there is a place again.
    const oldest = await env.DB.prepare(
      `SELECT created FROM uploads WHERE ${where} AND created > ? ORDER BY created DESC LIMIT 1 OFFSET ?`,
    )
      .bind(...values, time - window, limit - 1)
      .first();
    if (oldest) return new Refusal(429, code, message, oldest.created + window - time);
  }
  // A place became free in between.
  return new Refusal(429, "busy", "The server is busy. Try again in a moment.", 5);
}

/** How many uploads the account has left, and in how many seconds it gets one back. */
export async function allowance(env, user, time) {
  if (await isBlocked(env, user)) return { left: 0, resets_in: 0 };
  const { results } = await env.DB.prepare(
    "SELECT created FROM uploads WHERE user_id = ? AND created > ? ORDER BY created DESC",
  )
    .bind(user.id, time - DAY)
    .all();
  const state = (window, limit) => {
    const counted = results.filter(({ created }) => created > time - window);
    return { left: Math.max(0, limit - counted.length), again: counted.length ? counted.at(-1).created + window - time : 0 };
  };
  const [hour, day] = [state(HOUR, LIMITS.accountHour), state(DAY, LIMITS.accountDay)];
  const left = Math.min(hour.left, day.left);
  return { left, resets_in: Math.max(...[hour, day].filter((s) => s.left === left).map((s) => s.again)) };
}
