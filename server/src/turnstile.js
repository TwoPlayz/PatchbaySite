import { log } from "./http.js";
import { siteHost } from "./settings.js";

/** Asks Cloudflare whether the answer is real, new, and from the upload form of our site. */
export async function isHuman(proof, request, env) {
  let answer;
  try {
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        secret: env.TURNSTILE_SECRET,
        response: proof,
        remoteip: request.headers.get("cf-connecting-ip") ?? undefined,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    answer = await response.json();
  } catch {
    log("turnstile_unreachable");
    return false;
  }
  if (answer?.success !== true) return false;
  if (answer.hostname === siteHost(env) && answer.action === env.TURNSTILE_ACTION) return true;
  // An answer for another page. If this comes up often, the site uses another action.
  log("turnstile_for_another_page");
  return false;
}
