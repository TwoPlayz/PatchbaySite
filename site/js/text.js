// Small pieces of text, worded as in the launcher.

// Control characters, and those that hide something or turn the direction of the text around.
const HIDING = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** What strangers wrote, without characters that make it read differently from what it is. */
export function visible(text) {
  return String(text ?? "").replace(HIDING, "");
}

/** The same on one line, for names and descriptions. */
export function line(text) {
  return visible(text).replace(/\s+/g, " ").trim();
}

export function count(number, one, many) {
  return `${number} ${number === 1 ? one : many}`;
}

export function size(bytes) {
  if (bytes < 1e6) return `${Math.ceil(bytes / 1e3)} KB`;
  if (bytes < 1e9) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${(bytes / 1e9).toFixed(2)} GB`;
}

export function ago(date, now = new Date()) {
  const days = Math.max(0, Math.floor((now - date) / 86_400_000));
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days <= 30) return `${days} days ago`;
  if (days < 365) return `${count(Math.floor(days / 30), "month", "months")} ago`;
  return `${count(Math.floor(days / 365), "year", "years")} ago`;
}

export function day(date) {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

/** How long somebody has to wait, rounded up. */
export function duration(seconds) {
  if (seconds < 60) return count(Math.max(1, Math.ceil(seconds)), "second", "seconds");
  if (seconds < 3600) return count(Math.ceil(seconds / 60), "minute", "minutes");
  return count(Math.ceil(seconds / 3600), "hour", "hours");
}

/** `a, b and c` */
export function list(names) {
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** Messages of the checker start in lower case and have no full stop. */
export function sentence(text) {
  const clean = visible(text).trim();
  const first = clean.split(/[ ,]/, 1)[0];
  const start = /^[a-z]+$/.test(first) ? clean[0].toUpperCase() + clean.slice(1) : clean;
  return /[.!?:]$/.test(start) ? start : `${start}.`;
}

const CABLES = ["accent", "good", "bad", "info", "violet", "lime"];

/** Every mod has a colour of its own, the same as in the launcher. */
export function cable(id) {
  let sum = 7n;
  for (const byte of new TextEncoder().encode(id)) sum = BigInt.asUintN(64, sum * 31n + BigInt(byte));
  return CABLES[Number(sum % 6n)];
}
