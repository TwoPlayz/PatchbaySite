// The uploaded files. They only flow through: the Worker may compute for 10 ms, which is less than it
// takes to look at a large file.

import { hex } from "./crypto.js";
import { FILE_LIFE } from "./settings.js";

const key = (id) => `file:${id}`;

/** A stream that breaks if `body` is shorter or longer than `size`. The runtime counts, not we. */
function measured(body, size) {
  const { readable, writable } = new FixedLengthStream(size);
  const stop = new AbortController();
  const flowing = body.pipeTo(writable, { signal: stop.signal });
  // Whoever reads the stream gets the same error.
  flowing.catch(() => {});
  return { readable, flowing, stop: () => stop.abort() };
}

/** Throws if the file is not exactly `size` bytes long. Nothing is kept then. */
export async function keepFile(env, id, body, size) {
  const { readable, flowing, stop } = measured(body, size);
  try {
    await Promise.all([flowing, env.FILES.put(key(id), readable, { expirationTtl: FILE_LIFE })]);
  } catch (error) {
    stop();
    await dropFile(env, id);
    throw error;
  }
}

/** A stream that knows its length, or `null` if the file is gone. */
export async function openFile(env, id, size) {
  const body = await env.FILES.get(key(id), { type: "stream" });
  return body && measured(body, size).readable;
}

export async function dropFile(env, id) {
  await env.FILES.delete(key(id));
}

/** Only for files that are as long as one we know, see `isKnownHarm`. */
export async function hashFile(env, id) {
  const body = await env.FILES.get(key(id), { type: "stream" });
  if (!body) return null;
  const digest = new crypto.DigestStream("SHA-256");
  await body.pipeTo(digest);
  return hex(await digest.digest);
}
