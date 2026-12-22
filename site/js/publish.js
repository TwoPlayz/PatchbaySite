// Shows the flow of publish-flow.js.

import { config } from "./config.js";
import { icon, make, prose } from "./dom.js";
import { head, readme } from "./mod-page.js";
import { allowance, canForget, Flow, refuseFile, station } from "./publish-flow.js";
import { hosts, isId } from "./registry.js";
import { arrive, Server, signIn, signOut } from "./server.js";
import { ago, line, list, sentence, size, visible } from "./text.js";
import { button, problemCard, sites } from "./widgets.js";

const at = (id) => document.getElementById(id);
const TURNSTILE = "https://challenges.cloudflare.com";
const ISSUES = `https://github.com/${config.mods}/issues`;

let flow;
/** The file that was chosen and not sent yet. */
let file = null;
let refused = null;
let turnstile = null;

/** The page itself allows every https address, because it cannot know the one of the server. */
function narrow() {
  const policy = document.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  const scripts = config.turnstileSiteKey ? `'self' ${TURNSTILE}` : "'self'";
  const frames = config.turnstileSiteKey ? TURNSTILE : "'none'";
  policy.content = `connect-src ${new URL(config.api, location.href).origin}; script-src ${scripts}; frame-src ${frames}`;
  document.head.append(policy);
}

const STATUS = {
  __proto__: null,
  queued: ["muted", "Waiting for the check"],
  checking: ["muted", "Is being checked"],
  passed: ["info", "Passed, not published"],
  needs_fix: ["accent", "Needs a fix"],
  blocked: ["bad", "Refused"],
  publishing: ["info", "Is being published"],
  waiting_for_review: ["info", "Waits for a maintainer"],
  published: ["good", "On the list"],
  failed: ["muted", "The check did not work"],
};

const again = (text = "Choose another file") =>
  button(text, {
    onclick: () => {
      file = null;
      flow.restart();
    },
  });

const discard = (text) => button(text, { kind: "plain", icon: "trash", onclick: () => flow.forget(flow.state.upload.id), disabled: flow.state.isBusy });

function problems(result, isWarning = () => true) {
  const found = (Array.isArray(result?.problems) ? result.problems : []).filter(isWarning);
  return found.length > 0 && make("ul.problems", found.map(problemCard));
}

/** What the server says in its own words, such as why a maintainer has not taken the mod. */
const said = (upload) => typeof upload.message === "string" && upload.message !== "" && make("p.notice.accent", visible(upload.message));

const request = (upload, kind = "") => {
  const address = pull(upload.pull_request);
  return address && make(`a.button${kind}`, { href: address }, "See the pull request", icon("external"));
};

function chooser() {
  const { me } = flow.state;
  const left = allowance(me?.limits);
  if (file && !refused) return chosen(left);
  const input = make("input", {
    type: "file",
    accept: ".patchbay",
    "aria-describedby": "drop-hint",
    disabled: left?.isUsedUp,
    onchange: ({ target }) => target.files[0] && take(target.files[0]),
  });
  const zone = make(
    `label.drop${left?.isUsedUp ? ".off" : ""}`,
    { id: "drop" },
    make("span.jack", icon("upload")),
    make("strong", "Choose your .patchbay file"),
    make("span.quiet", { id: "drop-hint" }, "Or drop it here. At most 24 MiB."),
    input,
  );
  return [
    make("h2", { tabindex: "-1" }, "Choose the file"),
    make("p.quiet", "It is not public until you publish it."),
    refused && make("p.notice.bad", { role: "alert" }, ...prose(refused)),
    left?.isUsedUp && make("p.notice.accent", left.text),
    zone,
    make("p.small.more", [!left?.isUsedUp && left?.text, authorNames(me)].filter(Boolean).join(" ")),
  ];
}

/** The part of an id before the dot belongs to somebody. */
function authorNames(me) {
  const names = (Array.isArray(me?.authors) ? me.authors : []).map(line).filter(Boolean);
  if (!names.length) return "You have no author name yet. The first mod you publish gives you one.";
  return `The ids of your mods begin with ${list(names.map((name) => `\u201c${name}.\u201d`)).replace(/ and (?=[^ ]*$)/, " or ")}.`;
}

function chosen(left) {
  const send = button("Check this file", {
    kind: "primary",
    disabled: left?.isUsedUp || Boolean(config.turnstileSiteKey),
    onclick: () => {
      const proof = turnstile?.proof;
      turnstile = null;
      flow.send(file, proof);
    },
  });
  const robot = config.turnstileSiteKey && make("div.robot");
  if (robot) showTurnstile(robot, send);
  return [
    make("h2", { tabindex: "-1" }, "Check this file?"),
    make("div.chosen", icon("file"), make("p", make("strong", file.name), make("br"), make("span.small", size(file.size)))),
    robot,
    make("p.buttons", send, again()),
    left?.isUsedUp && make("p.quiet", left.text),
  ];
}

const STAGES = {
  signed_out: () => [
    make("h2", { tabindex: "-1" }, "Sign in to start"),
    make("p", "Your GitHub account shows whose mod it is. After your first one, nobody else can publish under your author name."),
    make(
      "p.buttons",
      button("Sign in with GitHub", { kind: "primary", onclick: () => location.assign(signIn(config.api, sessionStorage)) }),
    ),
  ],
  opening: ({ problem }) => [
    make("h2", { tabindex: "-1" }, problem ? "That did not work" : "One moment"),
    problem ? make("p.buttons", button("Try again", { icon: "refresh", onclick: () => flow.open() })) : make("p.quiet", "Your uploads are on their way."),
  ],
  choose: chooser,
  sending: ({ sent }) => [
    make("h2", { tabindex: "-1" }, "Your file is on its way"),
    make("progress", { id: "sent", max: "1", value: String(sent), "aria-label": "Sent" }),
    make("p.small.more", { id: "sent-text" }, share(sent)),
  ],
  queued: () => waiting("The check starts soon", "Your file is here. A computer that checks it is getting ready."),
  checking: () => waiting("Your mod is being checked", "A program reads its code now. It does not run the mod."),
  passed: ({ upload, isBusy }) => passed(upload, isBusy),
  needs_fix: ({ upload }) => [
    make("h2", { tabindex: "-1" }, "Your mod needs a fix"),
    make("p", `It is not on the list. Change what ${said(upload) ? "it says" : "is listed"} here, pack your mod again, and choose the new file.`),
    said(upload),
    problems(upload.result),
    make("p.buttons", again("Choose the new file"), request(upload), discard("Delete this upload")),
  ],
  blocked: ({ upload }) => [
    make("h2", { tabindex: "-1" }, "This file is refused"),
    make("p", "The check is certain that it was made to do harm. It is not published, and it counts against your account."),
    said(upload),
    problems(upload.result),
    make("p.quiet", "Do you think that this is a mistake? ", make("a", { href: ISSUES }, "Tell the maintainers"), "."),
    make("p.buttons", again()),
  ],
  failed: ({ upload }) => [
    make("h2", { tabindex: "-1" }, "The check did not work"),
    said(upload) || make("p", "This is not the fault of your mod. Choose the file again. If it happens again, wait for a while."),
    make("p.buttons", again("Choose the file again"), discard("Delete this upload")),
  ],
  publishing: () => waiting("Your mod is being published", "The file and the pull request for the list are being made."),
  waiting_for_review: ({ upload }) => [
    make("h2", { tabindex: "-1" }, "Now it waits for a maintainer"),
    make("p", "Your mod gets on the list as soon as a maintainer has accepted it. You can close this page. If the maintainer has a question, it is in the pull request."),
    said(upload),
    make("p.buttons", request(upload, ".primary"), again("Upload another mod")),
  ],
  published: ({ upload }) => {
    const id = upload.result?.mod?.id;
    return [
      make("h2", { tabindex: "-1" }, "Your mod is on the list"),
      make("p", "Players find it in the launcher and on this site. It can take a few minutes until everybody sees it."),
      said(upload),
      make("p.buttons", isId(id) && make("a.button.primary", { href: `mods.html#${id}` }, "See its page"), again("Upload another mod")),
    ];
  },
};

function waiting(title, text) {
  const { isOffline, upload } = flow.state;
  return [
    make("h2", { tabindex: "-1" }, title),
    make("p", text),
    make("div.working", { "aria-hidden": "true" }),
    make(
      "p.small.more",
      isOffline
        ? "The server does not answer at the moment. The check goes on without it, and this page asks again."
        : "You can leave this page. If you sign in again later, you find the result under \u201cYour uploads\u201d.",
    ),
    canForget(upload.status) && make("p.buttons", discard("Stop it")),
  ];
}

function passed(upload, isBusy) {
  const mod = upload.result?.mod ?? {};
  const id = isId(mod.id) ? mod.id : "unknown.unknown";
  const author = id.split(".")[0];
  const entry = {
    id,
    name: line(mod.name),
    description: line(mod.description),
    authors: (Array.isArray(mod.authors) ? mod.authors : []).map(line),
    side: mod.side === "lobby" ? "lobby" : "client",
    // A person can raise it to "Reviewed" later. Until then, this is what players see.
    trust: "checked",
  };
  // Only a PNG, and only as a picture.
  const picture = /^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(mod.icon) ? `data:image/png;base64,${mod.icon}` : null;
  const attention = (Array.isArray(upload.result?.attention) ? upload.result.attention : []).map(line).filter(Boolean);
  const isWarning = (problem) => problem?.severity !== "error";
  const warnings = problems(upload.result, isWarning);
  return [
    make("h2", { tabindex: "-1" }, "The check found nothing wrong"),
    make("p", `This is what players will see. If it is right, publish version ${line(mod.version)}.`),
    said(upload),
    make("div.preview", head(entry, picture, "h3"), sites(hosts(mod.hosts)), make("div.scroll", { tabindex: "0", role: "group", "aria-label": "Text of the mod" }, readme(mod.readme, entry.name, 3))),
    warnings && [make("h3", "You could make this better"), make("p.quiet", "It does not stop you from publishing."), warnings],
    attention.length > 0 && [make("h3", "What the maintainer will look at"), make("ul.points", attention.map((text) => make("li", ...prose(sentence(text)))))],
    upload.result?.new_author === true && [
      make("h3", `\u201c${author}\u201d is a new author`),
      make("p", `Publishing connects this name with your GitHub account. After that, only you can publish mods that begin with \u201c${author}.\u201d.`),
    ],
    make(
      "p.buttons",
      button(isBusy ? "One moment" : "Publish", { kind: "primary", icon: "upload", disabled: isBusy, onclick: () => flow.publish() }),
      discard("Do not publish it"),
    ),
  ];
}

const share = (sent) => (sent < 1 ? `${Math.round(sent * 100)} percent` : "Everything is sent. The server looks at it.");

/** The address of a pull request comes from the server, but should lead to GitHub. */
const pull = (address) => (typeof address === "string" && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(address) ? address : null);

async function take(next) {
  let start = null;
  try {
    start = new Uint8Array(await next.slice(0, 2).arrayBuffer());
  } catch {
    // A folder looks like a file until somebody reads it.
    refused = "This cannot be read. Choose the file that `patchbay pack` has made.";
  }
  if (start) refused = refuseFile(next, start);
  file = refused ? null : next;
  show(flow.state, true);
}

/** Cloudflare looks whether a person is here. Its answer is good for one upload. */
async function showTurnstile(place, send) {
  try {
    const { render } = await loadTurnstile();
    turnstile = { proof: null };
    const own = turnstile;
    const change = (proof) => {
      own.proof = proof;
      send.disabled = !proof;
    };
    render(place, {
      sitekey: config.turnstileSiteKey,
      // The server wants the answer to be about this.
      action: "upload",
      theme: "dark",
      size: "flexible",
      callback: change,
      "expired-callback": () => change(null),
      "error-callback": () => {
        change(null);
        return false;
      },
    });
  } catch {
    place.replaceChildren(make("p.notice.accent", "The question that keeps bots out does not load. Allow challenges.cloudflare.com in your browser, and reload this page."));
  }
}

let script = null;

function loadTurnstile() {
  script ??= new Promise((resolve, reject) => {
    const element = document.createElement("script");
    element.src = `${TURNSTILE}/turnstile/v0/api.js?render=explicit`;
    element.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("no Turnstile")));
    element.onerror = () => {
      script = null;
      element.remove();
      reject(new Error("no Turnstile"));
    };
    document.head.append(element);
  });
  return script;
}

function account({ me }) {
  if (!me) return null;
  const picture = typeof me.avatar === "string" && me.avatar.startsWith("https://avatars.githubusercontent.com/") ? me.avatar : null;
  const leave = () => {
    signOut(sessionStorage);
    file = refused = null;
    flow.stop();
  };
  return make(
    "p.who",
    picture && make("img", { src: picture, alt: "", width: "32", height: "32" }),
    make("span", "Signed in as ", make("strong", line(me.login))),
    button("Sign out", { kind: "plain", onclick: leave }),
  );
}

function showEarlier({ uploads, upload, stage, isBusy }) {
  const others = uploads.filter(({ id }) => id !== upload?.id);
  at("earlier").hidden = stage === "signed_out" || others.length === 0;
  const row = ({ id, status, file_name: name, created }) => {
    const [tone, text] = STATUS[status] ?? ["muted", line(status)];
    const shown = line(name) || "Upload without a name";
    const age = Date.parse(created);
    return make(
      "li",
      make("span.name", shown, !Number.isNaN(age) && make("span.small", ago(new Date(age)))),
      make(`span.badge.${tone}`, text),
      button("Show", { onclick: () => flow.show(id), disabled: isBusy, "aria-label": `Show ${shown}` }),
      canForget(status) && button("Delete", { kind: "plain", onclick: () => flow.forget(id), disabled: isBusy, "aria-label": `Delete ${shown}` }),
    );
  };
  at("uploads").replaceChildren(...others.map(row));
}

/** What the page is about now, to draw it again only if something of it has changed. */
let shown = {};

function show(state, isForced = false) {
  const { stage, problem, upload, isBusy, isOffline, sent, me } = state;
  // A file that did not get through stays chosen, for another try.
  if (stage !== "choose" && stage !== "sending") file = null;
  if (stage === "sending" && shown.stage === "sending" && !isForced) {
    // Only the bar moves, so that nothing else is read out again.
    at("sent").value = sent;
    at("sent-text").textContent = share(sent);
    return;
  }
  showEarlier(state);
  // Only there it is shown. While a file is chosen, it is no reason to ask Turnstile again.
  const left = stage === "choose" && !file ? me?.limits?.left : null;
  const now = { stage, id: upload?.id, problem, isBusy, isOffline, login: me?.login, left };
  if (!isForced && Object.keys(now).every((name) => now[name] === shown[name])) return;
  const isElsewhere = shown.stage !== stage || isForced;
  const hadFocus = at("stage").contains(document.activeElement);
  shown = now;
  const place = station(stage);
  [...at("chain").children].forEach((step, index) => {
    const isDone = index < place || stage === "published";
    step.className = isDone ? "done" : index === place ? "now" : "";
    if (index === place) step.setAttribute("aria-current", "step");
    else step.removeAttribute("aria-current");
  });
  const parts = STAGES[stage](state).flat(3).filter(Boolean);
  const [title, ...others] = parts;
  at("stage").replaceChildren(title, ...(problem ? [make("p.notice.bad", { role: "alert" }, ...prose(problem))] : []), ...others, ...[account(state)].filter(Boolean));
  if (!isElsewhere) {
    if (hadFocus) title.focus({ preventScroll: true });
    return;
  }
  at("said").textContent = title.textContent;
  // Whoever uses the keyboard goes on where the new part begins. Not at the first look at the page.
  if (hasStarted) title.focus({ preventScroll: true });
  if (hasStarted && at("chain").getBoundingClientRect().bottom < 0) at("chain").scrollIntoView();
}

let hasStarted = false;

function start() {
  narrow();
  const { session, isAnswer, problem } = arrive(location.hash, sessionStorage);
  // At once, so that nobody copies the session together with the address.
  if (isAnswer) history.replaceState(null, "", location.pathname + location.search);
  for (const id of ["chain", "limits", "age"]) at(id).hidden = false;
  const later = (run, milliseconds) => {
    const timer = setTimeout(run, milliseconds);
    return () => clearTimeout(timer);
  };
  const server = session ? new Server(config.api, session, (...parts) => fetch(...parts)) : null;
  const changed = (state) => {
    if (state.stage === "signed_out") signOut(sessionStorage);
    show(state);
  };
  flow = new Flow({ server, changed, later });
  if (problem) flow.state = { ...flow.state, problem };
  show(flow.state);
  if (server) flow.open();
  document.addEventListener("click", () => (hasStarted = true), { capture: true });

  // A file that lands beside the field would otherwise replace the page.
  const isFile = (event) => event.dataTransfer?.types.includes("Files");
  addEventListener("dragover", (event) => {
    if (!isFile(event)) return;
    event.preventDefault();
    const isPossible = Boolean(event.target.closest?.("#drop:not(.off)"));
    event.dataTransfer.dropEffect = isPossible ? "copy" : "none";
    at("drop")?.classList.toggle("over", isPossible);
  });
  addEventListener("dragleave", () => at("drop")?.classList.remove("over"));
  addEventListener("drop", (event) => {
    if (!isFile(event)) return;
    event.preventDefault();
    hasStarted = true;
    if (event.target.closest?.("#drop:not(.off)") && event.dataTransfer.files[0]) take(event.dataTransfer.files[0]);
  });
}

if (config.api) start();
