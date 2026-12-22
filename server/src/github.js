// Calls to GitHub as the App. Every token is for one repository and only what is needed there.

import { appProof } from "./crypto.js";
import { now } from "./settings.js";

const API = "https://api.github.com";
const UPLOADS = "https://uploads.github.com";
const TIMEOUT = 15_000;
const UPLOAD_TIMEOUT = 25_000;

const HEADERS = {
  accept: "application/vnd.github+json",
  "user-agent": "patchbay-uploads",
  "x-github-api-version": "2022-11-28",
};

/** `what` names the step, for the log. */
class GitHubError extends Error {
  name = "GitHubError";

  constructor(status, what) {
    super(`${what}: ${status}`);
    this.status = status;
    this.what = what;
  }
}

/** A Worker may only make 50 calls to others. The rest has to wait for the next time. */
export class OutOfCalls extends Error {
  name = "OutOfCalls";
}

export const budget = () => ({ left: 45 });

/** Tokens live for an hour. They stay in the memory of this Worker and are written nowhere. */
const tokens = new Map();

export function forgetTokens() {
  tokens.clear();
}

/** `null` instead of an error for a status in `none`. */
async function request(calls, what, url, { headers, none = [], timeout = TIMEOUT, ...options }) {
  if (calls.left-- <= 0) throw new OutOfCalls();
  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers: { ...HEADERS, ...headers },
      redirect: "manual",
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new GitHubError(0, what);
  }
  if (response.ok) return response;
  await response.body?.cancel();
  if (none.includes(response.status)) return null;
  throw new GitHubError(response.status, what);
}

async function tokenFor(env, calls, repository, permissions) {
  const key = JSON.stringify([env.GITHUB_APP_ID, repository, permissions]);
  const known = tokens.get(key);
  if (known && known.until > now()) return known.token;
  const headers = { authorization: `Bearer ${await appProof(env.GITHUB_APP_ID, env.GITHUB_APP_KEY, now())}` };
  const found = await request(calls, "installation", `${API}/repos/${repository}/installation`, { headers });
  const { id } = await found.json();
  const made = await request(calls, "token", `${API}/app/installations/${Number(id)}/access_tokens`, {
    method: "POST",
    headers,
    body: JSON.stringify({ repositories: [repository.split("/")[1]], permissions }),
  });
  const { token } = await made.json();
  tokens.set(key, { token, until: now() + 50 * 60 });
  return token;
}

export class Repository {
  #address;
  #calls;
  #token;

  constructor(name, calls, token) {
    this.#address = `repos/${name}`;
    this.#calls = calls;
    this.#token = token;
  }

  static async open(env, name, permissions, calls) {
    return new Repository(name, calls, await tokenFor(env, calls, name, permissions));
  }

  /** `path` is below the repository. Whatever goes into it was checked before. */
  async #call(method, path, { body, none, accept } = {}) {
    // Without the numbers and names, for the log.
    const what = `${method} ${path.split("?")[0].split("/").slice(0, 2).join("/")}`;
    const headers = { authorization: `Bearer ${this.#token}`, ...(accept && { accept }) };
    return request(this.#calls, what, `${API}/${this.#address}/${path}`, {
      method,
      headers,
      none,
      ...(body && { body: JSON.stringify(body) }),
    });
  }

  async #json(method, path, options) {
    const response = await this.#call(method, path, options);
    if (!response || response.status === 204) return null;
    return response.json();
  }

  get(path) {
    return this.#json("GET", path);
  }

  /** `null` if it is not there. */
  find(path) {
    return this.#json("GET", path, { none: [404] });
  }

  async read(path, ref) {
    const response = await this.#call("GET", `contents/${path}?ref=${ref}`, {
      accept: "application/vnd.github.raw+json",
    });
    return response.text();
  }

  post(path, body) {
    return this.#json("POST", path, { body });
  }

  patch(path, body) {
    return this.#json("PATCH", path, { body });
  }

  /** `null` if GitHub refuses, for example because of the rules of a branch. */
  put(path, body) {
    return this.#json("PUT", path, { body, none: [403, 405, 409, 422] });
  }

  /** Also content if it is gone already. For a branch or tag that is 422. */
  async delete(path) {
    await this.#call("DELETE", path, { none: [404, 422] });
  }

  /** `body` is a stream that knows its length: GitHub does not take a file without. */
  async upload(release, name, body) {
    const response = await request(
      this.#calls,
      "POST asset",
      `${UPLOADS}/${this.#address}/releases/${release}/assets?name=${encodeURIComponent(name)}`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/octet-stream" },
        body,
        timeout: UPLOAD_TIMEOUT,
      },
    );
    return response.json();
  }
}

/** Starts the check of an upload. Returns the number of its run, the only one that may answer. */
export async function startCheck(env, upload) {
  const site = await Repository.open(env, env.SITE_REPOSITORY, { actions: "write" }, budget());
  const started = await site.post("actions/workflows/check-upload.yml/dispatches", {
    ref: "main",
    inputs: { upload },
    return_run_details: true,
  });
  if (!Number.isSafeInteger(started?.workflow_run_id)) throw new GitHubError(200, "run without a number");
  return started.workflow_run_id;
}
