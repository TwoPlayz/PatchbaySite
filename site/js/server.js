// The calls to the server for uploads, as docs/API.md describes them, and the sign-in.

import { duration, visible } from "./text.js";

const SESSION = "patchbay.session";
const NONCE = "patchbay.nonce";

/** The server said no, or could not be reached (`status` 0). `message` is for people. */
export class Refusal extends Error {
  constructor(message, { status = 0, code = "", retryAfter = null } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export const UNREACHABLE = "The server cannot be reached. Check your connection and try again.";

const EXPLAINED = {
  401: "You are not signed in any more. Sign in again.",
  413: "The file is too large.",
  429: "That was too much at once.",
};

/** Makes a refusal of an answer that is no success. The text may be anything. */
export function refusal(status, text) {
  let error = {};
  try {
    error = JSON.parse(text)?.error ?? {};
  } catch {
    // Something between here and the server answered. The status has to do.
  }
  const wait = Number(error.retry_after);
  const retryAfter = status === 429 && wait > 0 ? wait : null;
  const message = visible(typeof error.message === "string" ? error.message : "").trim();
  const reason = message || EXPLAINED[status] || `The server answered with an error (${status}). Try again later.`;
  const isSaid = /\d+ (second|minute|hour)/.test(reason);
  return new Refusal(retryAfter && !isSaid ? `${reason} Try again in ${duration(retryAfter)}.` : reason, {
    status,
    code: typeof error.code === "string" ? error.code : "",
    retryAfter,
  });
}

export class Server {
  #address;
  #session;
  #fetch;

  constructor(address, session, fetch) {
    this.#address = address;
    this.#session = session;
    this.#fetch = fetch;
  }

  me() {
    return this.#call("GET", "/api/me");
  }

  async uploads() {
    const answer = await this.#call("GET", "/api/uploads");
    return Array.isArray(answer?.uploads) ? answer.uploads : [];
  }

  upload(id) {
    return this.#call("GET", `/api/uploads/${encodeURIComponent(id)}`);
  }

  publish(id) {
    return this.#call("POST", `/api/uploads/${encodeURIComponent(id)}/publish`);
  }

  forget(id) {
    return this.#call("DELETE", `/api/uploads/${encodeURIComponent(id)}`);
  }

  /** `fetch` cannot say how much of a file is sent, so this is the older way. */
  send(file, proof, progress) {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("POST", `${this.#address}/api/uploads`);
      request.setRequestHeader("Authorization", `Bearer ${this.#session}`);
      request.setRequestHeader("Content-Type", "application/octet-stream");
      if (proof) request.setRequestHeader("X-Turnstile", proof);
      request.upload.onprogress = (event) => progress(event.loaded / file.size);
      request.onerror = () => reject(new Refusal(UNREACHABLE));
      request.onabort = request.onerror;
      request.onload = () => {
        if (request.status < 200 || request.status > 299) return reject(refusal(request.status, request.responseText));
        try {
          resolve(JSON.parse(request.responseText));
        } catch {
          reject(refusal(request.status, ""));
        }
      };
      request.send(file);
    });
  }

  async #call(method, path) {
    let response;
    let text;
    try {
      response = await this.#fetch(this.#address + path, {
        method,
        headers: { Authorization: `Bearer ${this.#session}` },
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      text = await response.text();
    } catch {
      throw new Refusal(UNREACHABLE);
    }
    if (!response.ok) throw refusal(response.status, text);
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw refusal(response.status, "");
    }
  }
}

/** Where to go to sign in. Remembers a random word, to know the answer again. */
export function signIn(address, storage, random = crypto) {
  const bytes = random.getRandomValues(new Uint8Array(16));
  const nonce = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  storage.setItem(NONCE, nonce);
  return `${address}/auth/login?nonce=${nonce}`;
}

const FAILED = {
  __proto__: null,
  access_denied: "You have not signed in. Nothing was changed.",
  expired: "Signing in took too long. Please try it again.",
  too_many_sign_ins: "Too many people signed in from your internet connection. Try it again in an hour.",
  github_failed: "GitHub did not say who you are. Please try it again.",
};

export function signOut(storage) {
  storage.removeItem(SESSION);
}

/**
 * Reads what the sign-in added to the address, or the session of this tab. The caller has to take the
 * first out of the address at once. A session with another random word was not asked for here: it could
 * be somebody else's account.
 */
export function arrive(hash, storage) {
  const parts = new URLSearchParams(hash.replace(/^#/, ""));
  const isAnswer = parts.has("session") || parts.has("error");
  const session = storage.getItem(SESSION);
  if (!isAnswer) return { session, isAnswer };
  const expected = storage.getItem(NONCE);
  storage.removeItem(NONCE);
  if (!expected || parts.get("nonce") !== expected) {
    return { session, isAnswer, problem: session ? null : "Signing in did not work. Please try it again." };
  }
  if (parts.has("error")) {
    const code = parts.get("error");
    const shown = /^[a-z_]{1,40}$/.test(code) ? ` (${code})` : "";
    return { session, isAnswer, problem: FAILED[code] ?? `Signing in did not work${shown}. Please try it again.` };
  }
  storage.setItem(SESSION, parts.get("session"));
  return { session: parts.get("session"), isAnswer };
}
