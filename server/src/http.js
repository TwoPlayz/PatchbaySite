/** The answer is no. `message` is for the player, so it says nothing about how this works inside. */
export class Refusal extends Error {
  constructor(status, code, message, retryAfter = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export function json(status, data) {
  return text(status, JSON.stringify(data));
}

/** `body` is JSON already. */
export function text(status, body) {
  return new Response(body, { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

export function refuse(refusal) {
  const { status, code, message, retryAfter } = refusal;
  const error = { code, message };
  if (retryAfter !== null) error.retry_after = Math.max(1, Math.ceil(retryAfter));
  const response = json(status, { error });
  if (retryAfter !== null) response.headers.set("retry-after", String(error.retry_after));
  return response;
}

const SECURITY = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

export function secure(response) {
  for (const [name, value] of Object.entries(SECURITY)) response.headers.set(name, value);
  return response;
}

/** Only pages of the site may read answers. */
export function allowSite(response, env) {
  response.headers.set("access-control-allow-origin", env.SITE_ORIGIN);
  response.headers.append("vary", "Origin");
  return response;
}

export function preflight() {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-methods": "GET, POST, DELETE",
      "access-control-allow-headers": "authorization, content-type, x-turnstile",
      "access-control-max-age": "86400",
    },
  });
}

/** Reads at most `limit` bytes, whatever `Content-Length` says. `null` if there is more. */
export async function readText(request, limit) {
  if (Number(request.headers.get("content-length")) > limit) return null;
  if (!request.body) return "";
  const decoder = new TextDecoder();
  let size = 0;
  let read = "";
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > limit) return null;
    read += decoder.decode(chunk, { stream: true });
  }
  return read + decoder.decode();
}

/** Never give it tokens, addresses, or anything out of a file. */
export function log(event, fields = {}) {
  console.log(JSON.stringify({ event, ...fields }));
}

/** An unexpected error without its message, which could quote what somebody sent. */
export function logError(event, error, fields = {}) {
  const at = String(error?.stack ?? "").split("\n").find((line) => /^\s*at /.test(line));
  log(event, { ...fields, error: error?.name, status: error?.status, what: error?.what, at: at?.trim() });
}
