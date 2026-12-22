// Takes mods from the website, has them checked, and submits them to patchbay-mods. The calls are
// described in docs/API.md.

import { Refusal, allowSite, log, logError, preflight, refuse, secure } from "./http.js";
import { goOn } from "./publishing.js";
import { givePackage, takeResult } from "./runner.js";
import { isReady, now } from "./settings.js";
import { finishSignIn, startSignIn, whoIs } from "./sign-in.js";
import { create, forget, list, me, publish, show, tidy } from "./uploads.js";

const UPLOAD = /^\/api\/uploads\/([0-9a-f]{32})(\/publish)?$/;
const RUNNER = /^\/runner\/uploads\/([0-9a-f]{32})\/(package|result)$/;

const unknown = () => new Refusal(404, "unknown", "There is nothing at this address.");

/** Calls of the site, which need to know who it is. */
function findCall(method, path) {
  if (path === "/api/me" && method === "GET") return (request, user, env) => me(user, env);
  if (path === "/api/uploads" && method === "GET") return (request, user, env) => list(user, env);
  if (path === "/api/uploads" && method === "POST") return (request, user, env) => create(request, user, env);
  const [, id, isPublish] = UPLOAD.exec(path) ?? [];
  if (id && isPublish && method === "POST") return (request, user, env, ctx) => publish(id, user, env, ctx);
  if (id && !isPublish && method === "GET") return (request, user, env, ctx) => show(id, user, env, ctx);
  if (id && !isPublish && method === "DELETE") return (request, user, env) => forget(id, user, env);
  throw unknown();
}

async function answerSite(request, path, env, ctx) {
  // Browsers always say which page is asking, and pages of others have no business here.
  if (request.headers.get("origin") !== env.SITE_ORIGIN) {
    return refuse(new Refusal(403, "wrong_origin", "Only the Patchbay website can be used for this."));
  }
  if (request.method === "OPTIONS") return allowSite(preflight(), env);
  const response = await answer(async () => {
    const call = findCall(request.method, path);
    return call(request, await whoIs(request, env), env, ctx);
  });
  return allowSite(response, env);
}

function answerOthers(request, path, env, ctx) {
  const { method } = request;
  if (path === "/auth/login" && method === "GET") return startSignIn(request, env);
  if (path === "/auth/callback" && method === "GET") return finishSignIn(request, env, ctx);
  const [, id, what] = RUNNER.exec(path) ?? [];
  if (what === "package" && method === "GET") return givePackage(request, id, env);
  if (what === "result" && method === "POST") return takeResult(request, id, env);
  throw unknown();
}

async function answer(work) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Refusal) return refuse(error);
    logError("broken", error);
    return refuse(new Refusal(500, "internal", "Something broke on our side. Please try it again in a moment."));
  }
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    const response = await answer(() => {
      if (pathname.startsWith("/api/")) {
        if (isReady(env)) return answerSite(request, pathname, env, ctx);
        return allowSite(refuse(notReady()), env);
      }
      if (!isReady(env)) throw notReady();
      return answerOthers(request, pathname, env, ctx);
    });
    return secure(response);
  },

  async scheduled(event, env) {
    if (!isReady(env)) return;
    try {
      await tidy(env, now());
      await goOn(env);
      log("hourly_round");
    } catch (error) {
      logError("hourly_round_failed", error);
    }
  },
};

const notReady = () => new Refusal(503, "not_ready", "Uploading mods is not open yet.");
