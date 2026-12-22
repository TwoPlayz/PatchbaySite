// What the check says. It read a file from a stranger, so every value is looked at once more.

const MOD_ID = /^[a-z][a-z0-9_]{1,31}\.[a-z][a-z0-9_]{1,31}$/;
const PRE = "(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)";
const NUMBER = "(?:0|[1-9][0-9]*)";
const VERSION = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-${PRE}(?:\\.${PRE})*)?$`);

export const isModId = (value) => typeof value === "string" && MOD_ID.test(value);
/** Both go into names of files, tags and addresses. */
export const isVersion = (value) => typeof value === "string" && value.length <= 64 && VERSION.test(value);
const isHash = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

const text = (value, limit) => (typeof value === "string" ? value.slice(0, limit).toWellFormed() : "");
const texts = (value, count, limit) =>
  (Array.isArray(value) ? value : [])
    .slice(0, count)
    .filter((item) => typeof item === "string")
    .map((item) => text(item, limit));

function readMod(mod) {
  if (!mod || typeof mod !== "object" || !isModId(mod.id) || !isVersion(mod.version)) return null;
  const { website, icon } = mod;
  return {
    id: mod.id,
    name: text(mod.name, 200),
    version: mod.version,
    description: text(mod.description, 1000),
    authors: texts(mod.authors, 16, 200),
    side: mod.side === "lobby" ? "lobby" : "client",
    tags: texts(mod.tags, 10, 40),
    hosts: texts(mod.hosts, 100, 300),
    website: typeof website === "string" && website.length <= 300 && /^https:\/\/[!-~]+$/.test(website) ? website : null,
    readme: text(mod.readme, 70_000),
    // The first bytes of every PNG.
    icon: typeof icon === "string" && /^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(icon) ? icon : null,
  };
}

function readProblem(problem) {
  const severity = ["error", "warning", "note"].includes(problem?.severity) ? problem.severity : "error";
  return {
    code: text(problem?.code, 20),
    severity,
    title: text(problem?.title, 300),
    message: text(problem?.message, 2000),
    notes: texts(problem?.notes, 20, 2000),
    help: texts(problem?.help, 20, 2000),
  };
}

/** The result with nothing but what docs/API.md describes, or `null` if the check did not work. */
export function readResult(body, size) {
  let given;
  try {
    given = JSON.parse(body);
  } catch {
    return null;
  }
  const { verdict } = given ?? {};
  if (given?.format !== 1 || !["passed", "needs_fix", "malicious"].includes(verdict)) return null;
  // Otherwise it is about another file.
  if (!isHash(given.sha256) || given.size !== size) return null;
  const mod = readMod(given.mod);
  if (verdict === "passed" && !mod) return null;
  return {
    format: 1,
    verdict,
    sha256: given.sha256,
    size,
    mod,
    new_author: given.new_author === true,
    attention: texts(given.attention, 50, 1000),
    problems: (Array.isArray(given.problems) ? given.problems : []).slice(0, 50).map(readProblem),
  };
}
