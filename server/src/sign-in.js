// Signing in with GitHub. All we want to know is who it is.

import { addressHashes } from "./address.js";
import { base64url, hex, randomWord, seal, sha256, unseal } from "./crypto.js";
import { Refusal, log, logError } from "./http.js";
import { HOUR, LIMITS, MINUTE, SESSION_LIFE, now, publishPage } from "./settings.js";

const COOKIE = "__Host-patchbay-sign-in";
const TIME = 10 * MINUTE;
const NONCE = /^[A-Za-z0-9_-]{16,128}$/;

/** Back to the site. What is behind the `#` is not sent to any server. */
function back(env, answer) {
  return new Response(null, {
    status: 302,
    headers: {
      location: `${publishPage(env)}#${new URLSearchParams(answer)}`,
      "set-cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
    },
  });
}

export async function startSignIn(request, env) {
  const url = new URL(request.url);
  const nonce = url.searchParams.get("nonce") ?? "";
  if (!NONCE.test(nonce)) return back(env, { error: "bad_request" });

  const time = now();
  const [today, yesterday] = await addressHashes(request, env, time);
  const state = randomWord();
  const counted = await env.DB.prepare(
    `INSERT INTO sign_ins (state, address, at) SELECT ?1, ?2, ?4
     WHERE (SELECT count(*) FROM sign_ins WHERE address IN (?2, ?3) AND at > ?4 - ${HOUR}) < ${LIMITS.signInsHour}
     RETURNING state`,
  )
    .bind(hex(await sha256(state)), today, yesterday, time)
    .first();
  if (!counted) return back(env, { error: "too_many_sign_ins", nonce });

  const verifier = randomWord();
  const cookie = await seal(env, "sign-in", { state, verifier, nonce, until: time + TIME });
  const query = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: `${url.origin}/auth/callback`,
    state,
    code_challenge: base64url(await sha256(verifier)),
    code_challenge_method: "S256",
  });
  return new Response(null, {
    status: 302,
    headers: {
      location: `https://github.com/login/oauth/authorize?${query}`,
      "set-cookie": `${COOKIE}=${cookie}; Path=/; Max-Age=${TIME}; HttpOnly; Secure; SameSite=Lax`,
    },
  });
}

export async function finishSignIn(request, env, ctx) {
  const url = new URL(request.url);
  const time = now();
  const cookies = (request.headers.get("cookie") ?? "").split(";").map((cookie) => cookie.trim());
  const sealed = cookies.find((cookie) => cookie.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  const started = await unseal(env, "sign-in", sealed, time);
  // Somebody else's link, or one from another browser. Without the cookie we do not know the nonce.
  if (!started) return back(env, { error: "expired" });
  const { nonce } = started;
  if (url.searchParams.get("state") !== started.state) return back(env, { error: "expired", nonce });
  const first = await env.DB.prepare("UPDATE sign_ins SET used = 1 WHERE state = ? AND used = 0 RETURNING state")
    .bind(hex(await sha256(started.state)))
    .first();
  if (!first) return back(env, { error: "expired", nonce });

  const code = url.searchParams.get("code");
  if (!code) {
    const isDenied = url.searchParams.get("error") === "access_denied";
    return back(env, { error: isDenied ? "access_denied" : "github_failed", nonce });
  }
  try {
    const user = await askWho(env, ctx, {
      code,
      code_verifier: started.verifier,
      redirect_uri: `${url.origin}/auth/callback`,
    });
    log("signed_in", { user: user.id });
    const session = await seal(env, "session", { ...user, until: time + SESSION_LIFE });
    return back(env, { session, nonce });
  } catch (error) {
    logError("sign_in_failed", error);
    return back(env, { error: "github_failed", nonce });
  }
}

/** The token GitHub gives us for this is thrown away at once. */
async function askWho(env, ctx, proof) {
  const headers = { accept: "application/json", "user-agent": "patchbay-uploads" };
  const app = { client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET };
  const exchanged = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ ...app, ...proof }),
    signal: AbortSignal.timeout(10_000),
  });
  const token = exchanged.ok ? (await exchanged.json()).access_token : null;
  if (typeof token !== "string") throw new TypeError("GitHub gave no token");
  try {
    const answer = await fetch("https://api.github.com/user", {
      headers: { ...headers, authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!answer.ok) throw new TypeError("GitHub does not say who it is");
    const { id, login, created_at } = await answer.json();
    const since = Math.floor(Date.parse(created_at) / 1000);
    // The name goes into files and addresses later.
    if (!Number.isSafeInteger(id) || id <= 0 || !/^[A-Za-z0-9_-]{1,64}$/.test(login) || !Number.isFinite(since)) {
      throw new TypeError("GitHub describes a strange account");
    }
    return { id, login, since };
  } finally {
    ctx.waitUntil(
      fetch(`https://api.github.com/applications/${app.client_id}/token`, {
        method: "DELETE",
        headers: { ...headers, authorization: `Basic ${btoa(`${app.client_id}:${app.client_secret}`)}` },
        body: JSON.stringify({ access_token: token }),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => log("token_not_revoked")),
    );
  }
}

/** `{ id, login, since }` of who is asking. */
export async function whoIs(request, env) {
  const [, token] = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "") ?? [];
  const session = await unseal(env, "session", token, now());
  if (!session) throw new Refusal(401, "signed_out", "You are not signed in any more. Sign in again.");
  return session;
}
