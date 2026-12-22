// Making sure that a call comes from a run of our workflow. GitHub gives each run a signed statement about
// what it is (OpenID Connect), so there is no secret that somebody could find in the public log.

import { fromBase64url } from "./crypto.js";
import { Refusal, log } from "./http.js";
import { HOUR, MINUTE, now } from "./settings.js";

const ISSUER = "https://token.actions.githubusercontent.com";
const ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

/** GitHub's public keys, in the memory of this Worker. */
let known = { keys: new Map(), at: 0 };

export function forgetKeys() {
  known = { keys: new Map(), at: 0 };
}

async function findKey(id) {
  const age = now() - known.at;
  // GitHub changes its keys now and then. Unknown ones are no reason to ask all the time.
  if (age > HOUR || (!known.keys.has(id) && age > MINUTE)) {
    try {
      const response = await fetch(`${ISSUER}/.well-known/jwks`, { redirect: "manual", signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new TypeError();
      const { keys } = await response.json();
      const usable = keys.filter(({ kty, use, alg }) => kty === "RSA" && use === "sig" && alg === "RS256");
      known = { keys: new Map(usable.map((key) => [key.kid, key])), at: now() };
    } catch {
      log("github_keys_unreachable");
      throw new Refusal(503, "try_later", "GitHub's keys cannot be read right now.");
    }
  }
  const key = known.keys.get(id);
  return key && crypto.subtle.importKey("jwk", { kty: "RSA", n: key.n, e: key.e }, ALGORITHM, false, ["verify"]);
}

const readPart = (part) => JSON.parse(new TextDecoder().decode(fromBase64url(part)));

/** Only check-upload.yml as it is on `main`, only in our repository, and only for this server. */
function isOurs(claims, audience, env) {
  const time = now();
  return (
    claims.iss === ISSUER &&
    claims.aud === audience &&
    claims.repository === env.SITE_REPOSITORY &&
    // A name can change hands, the number cannot.
    claims.repository_owner_id === env.OWNER_ID &&
    claims.workflow_ref === `${env.SITE_REPOSITORY}/.github/workflows/check-upload.yml@refs/heads/main` &&
    claims.ref === "refs/heads/main" &&
    claims.event_name === "workflow_dispatch" &&
    claims.runner_environment === "github-hosted" &&
    claims.exp > time &&
    claims.nbf <= time + MINUTE &&
    /^[1-9][0-9]{0,15}$/.test(claims.run_id)
  );
}

/** The number of the run that is calling. */
export async function whichRun(request, env) {
  const wrong = new Refusal(401, "wrong_token", "Only the check of uploads can do this.");
  const [, token] = /^Bearer ([A-Za-z0-9_.-]{1,8000})$/.exec(request.headers.get("authorization") ?? "") ?? [];
  const parts = token?.split(".") ?? [];
  if (parts.length !== 3) throw wrong;
  let header, claims, signature;
  try {
    [header, claims, signature] = [readPart(parts[0]), readPart(parts[1]), fromBase64url(parts[2])];
  } catch {
    throw wrong;
  }
  if (header?.alg !== "RS256" || !claims || !isOurs(claims, new URL(request.url).origin, env)) throw wrong;
  const key = await findKey(header.kid);
  if (!key || !(await crypto.subtle.verify(ALGORITHM, key, signature, new TextEncoder().encode(`${parts[0]}.${parts[1]}`)))) {
    throw wrong;
  }
  return Number(claims.run_id);
}
