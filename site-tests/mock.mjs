// Made-up answers for the site: a list of mods with everything that can be in one, a release of Patchbay,
// and the server from docs/API.md with every way an upload can end. Nothing of this is real.

import { createHash, randomUUID } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

const hash = (text) => createHash("sha256").update(text).digest("hex");
const days = (number) => new Date(Date.now() - number * 86_400_000).toISOString();

const COLOURS = [[255, 177, 74], [99, 214, 176], [255, 130, 114], [124, 188, 255], [195, 166, 255], [210, 227, 106]];

/** A square picture with a ring, in a colour made of the name. */
export function png(name, size = 256) {
  const colour = COLOURS[createHash("sha256").update(name).digest()[0] % COLOURS.length];
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x++) {
      const far = Math.hypot(x - size / 2 + 0.5, y - size / 2 + 0.5) / size;
      const isInk = far < 0.36 && Math.floor(far * 22) % 2 === 0;
      row.set(isInk ? colour : colour.map((part) => Math.round(part * 0.18 + 24)), 1 + x * 3);
    }
    rows.push(row);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const start = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([start, chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

const README = `# Stream Overlay

Shows the chat of your stream next to the highway, and lets it vote for the **next song**.

## How to use it

1. Install it and start the game.
2. Open *Mods* in the main menu and write the name of your channel.
   - Reading the chat needs no account.
   - Votes begin with \`!song\`.

> It connects to the chat of Twitch, and sends it nothing but the name of your channel.

| Setting | Meaning |
|---|---|
| \`channel\` | The name of your channel |
| \`seconds\` | How long a message stays |

\`\`\`toml
channel = "zoe"
seconds = 12
\`\`\`

![A picture](https://tracker.example/pixel.png) <script>alert(1)</script>
Write to the author on the [website](https://example.org/zoe), not [here](javascript:alert(1)).
`;

const MODS = [
  {
    id: "otto.stream_overlay",
    name: "Stream Overlay",
    description: "Shows the chat of your stream next to the highway, and lets it vote for the next song.",
    authors: ["Otto"],
    tags: ["stage", "ui"],
    versions: [["1.4.0", 5, "reviewed"], ["1.3.0", 20, "checked"], ["1.0.0", 70, "checked"]],
    hosts: ["irc-ws.chat.twitch.tv", "api.twitch.tv"],
    website: "https://example.org/otto",
    license: "MIT",
    optional: { "ann.neon_frets": ">=1.0" },
    withdrawn: { versions: "<1.3.0", reason: "It could show messages of others as yours.", severity: "high" },
  },
  {
    id: "ravi.double_notes",
    name: "Double Notes",
    description: "Doubles every single note. Twice the work, twice the fun, same song.",
    authors: ["Ravi", "Jo M."],
    tags: ["gameplay"],
    side: "lobby",
    versions: [["1.1.0", 9, "checked"], ["1.0.0", 40, "checked"]],
    needs: { "ann.neon_frets": ">=1.0, <2" },
    conflicts: { "bo.easy_streaks": { version: "*", reason: "both change the notes" } },
  },
  {
    id: "ann.neon_frets",
    name: "Neon Frets",
    description: "Glowing notes that fade into the colour of your streak.",
    authors: ["Ann K."],
    tags: ["visual"],
    versions: [["1.2.0", 2, "reviewed"]],
    hasNoIcon: true,
  },
  {
    id: "long_tail.everything",
    name: "Everything Everywhere: The Complete Rehearsal Room Pack",
    description:
      "Forty small changes to menus, lights, sounds, colours and texts in one mod, each of which can be switched on and off on its own in its settings, with presets.",
    authors: ["The Long Tail Collective of Rehearsal Rooms"],
    tags: ["audio", "stage", "ui", "visual"],
    versions: [["3.0.0-beta.2", 3, "checked"]],
  },
  {
    id: "bo.easy_streaks",
    name: "Easy Streaks",
    description: "Counts a streak also if you miss one note.",
    authors: ["Bo W."],
    tags: ["gameplay"],
    side: "lobby",
    versions: [["0.2.0", 33, "checked"]],
    withdrawn: { versions: "*", reason: "It deletes the scores of the game.", severity: "critical" },
  },
];

function manifest(mod, version) {
  return {
    id: mod.id,
    name: mod.name,
    version,
    description: mod.description,
    authors: mod.authors,
    license: mod.license ?? null,
    website: mod.website ?? null,
    tags: mod.tags,
    side: mod.side ?? "client",
    icon: "icon.png",
    readme: "README.md",
    code: { main: "Mod.dll", libraries: [], abilities: [] },
    dependencies: mod.needs ?? {},
    optional: mod.optional ?? {},
    conflicts: mod.conflicts ?? {},
    game: { patchbay: ">=0.1, <0.2", builds: [] },
    ...(mod.hosts && { internet: { hosts: mod.hosts } }),
  };
}

const iconOf = (mod) => (mod.hasNoIcon ? hash("missing") : hash(mod.id));

/** The files of the list, by their path. `undefined` if there is none. */
export function list(path) {
  if (path === "mods.json") {
    const mods = MODS.filter((mod) => mod.withdrawn?.versions !== "*").map((mod) => {
      const [[latest, age, trust]] = mod.versions;
      const { id, name, description, authors, tags, side } = manifest(mod, latest);
      return { id, name, description, authors, tags, side, latest, icon: iconOf(mod), trust, updated: days(age) };
    });
    return { format: 1, mods };
  }
  if (path === "advisories.json") {
    const advisories = MODS.filter((mod) => mod.withdrawn).map((mod) => ({ id: mod.id, ...mod.withdrawn, published: days(1) }));
    return { format: 1, advisories };
  }
  const mod = MODS.find(({ id }) => path === `mods/${id}.json`);
  if (mod) {
    const versions = mod.versions.toReversed().map(([version, age, trust]) => ({
      manifest: manifest(mod, version),
      sha256: hash(mod.id + version),
      size: 1_481_000,
      url: `https://example.org/${mod.id}-${version}.patchbay`,
      icon: iconOf(mod),
      readme: hash("readme"),
      published: days(age),
      trust,
    }));
    return { format: 1, id: mod.id, versions };
  }
  const icon = /^icons\/([0-9a-f]{64})\.png$/.exec(path)?.[1];
  if (icon && icon !== hash("missing")) return png(icon);
  if (path === `readmes/${hash("readme")}.md`) return README;
  return undefined;
}

const SIZES = { "Patchbay.exe": 61_204_480, "Patchbay-Dev.zip": 14_730_112, "Patchbay.zip": 48_213_377 };

/** What GitHub says about the newest release. */
export function release(repository, version = "0.1.1", names = ["Patchbay-Dev.zip", "Patchbay.exe"]) {
  return {
    tag_name: `v${version}`,
    draft: false,
    prerelease: false,
    published_at: days(1),
    assets: names.map((name) => ({
      name,
      state: "uploaded",
      size: SIZES[name],
      digest: `sha256:${hash(name)}`,
      browser_download_url: `https://github.com/${repository}/releases/download/v${version}/${name}`,
    })),
  };
}

/** The first one, which was a zip file. */
export const oldRelease = (repository) => release(repository, "0.1.0", ["Patchbay.zip"]);

const MOD = {
  id: "zoe.glow",
  name: "Glow",
  version: "1.0.0",
  description: "Lets the notes glow for as long as your streak lasts.",
  authors: ["Zoe"],
  side: "client",
  tags: ["visual"],
  hosts: ["api.example.org"],
  website: null,
  readme: "# Glow\n\nLets the notes glow for as long as your streak lasts.\n\n## Settings\n\n- `colour`: the colour of the glow\n- `strength`: from 0 to 100\n\n## Internet\n\nIt gets new colours from `api.example.org` and sends nothing there.\n",
  icon: png("zoe.glow").toString("base64"),
};

const result = (verdict, more = {}) => ({
  format: 1,
  verdict,
  sha256: hash("zoe.glow"),
  size: 14_214,
  mod: MOD,
  new_author: true,
  attention: [],
  problems: [],
  ...more,
});

/** Every way an upload can end. The names are those of the page for choosing one. */
export const RESULTS = {
  passed: result("passed", {
    attention: ["the name `Glow` looks like `Glows` by ann"],
    problems: [
      {
        code: "PB4007",
        severity: "warning",
        title: "The mod lists sites, but does not use the internet",
        message: "`patchbay.toml` lists `api.example.org`, but the mod does not use the internet",
        notes: [],
        help: ["take it out of `[internet]`, players would see it"],
      },
    ],
  }),
  needs_fix: result("needs_fix", {
    problems: [
      {
        code: "PB4001",
        severity: "error",
        title: "The mod reaches for files outside the game",
        message: "`GlowMod.OnLoad` calls `System.IO.File.ReadAllText`",
        notes: ["mods run in a sandbox, in which there are no files but their own"],
        help: ["use `ReadContentText` for files of the package, or `ReadDataText` for files the mod wrote"],
      },
      {
        code: "PB4021",
        severity: "error",
        title: "A client mod changes what is played",
        message: "`GlowMod` patches `HealthBar.DecreaseHealth`, but `side` is `client`",
        notes: [],
        help: ["set `side = \"lobby\"` in `[mod]`"],
      },
    ],
  }),
  unreadable: result("needs_fix", {
    mod: null,
    problems: [
      {
        code: "PB1016",
        severity: "error",
        title: "No patchbay.toml found",
        message: "the file has no `patchbay.toml`",
        notes: [],
        help: ["make the file with `patchbay pack`"],
      },
    ],
  }),
  blocked: result("malicious", {
    problems: [
      {
        code: "PB1105",
        severity: "error",
        title: "This kind of file is not allowed in a package",
        message: "`content/cover.png` is a program for Windows",
        notes: ["a mod can never start a program, so there is no use for it but to do harm"],
        help: [],
      },
    ],
  }),
  failed: { format: 1, verdict: "failed" },
};

const ENDS = { passed: "passed", needs_fix: "needs_fix", unreadable: "needs_fix", blocked: "blocked", failed: "failed" };

/**
 * The server for uploads. `pace` is how many times the page has to ask until something happens.
 * `next` chooses how the next upload ends.
 */
export class MockServer {
  next = "passed";
  pace = 1;
  uploads = [
    { id: "old-1", status: "published", created: days(12), file_name: "zoe.fancy_glow-0.1.0.patchbay", result: result("passed", { mod: { ...MOD, id: "zoe.fancy_glow", name: "Fancy Glow", version: "0.1.0" }, new_author: false }), pull_request: "https://github.com/TwoPlayz/patchbay-mods/pull/1" },
  ];
  left = 5;
  /** The next answer to an upload or to everything, instead of the usual one. */
  refusal = null;

  /** `null` if the path is none of the server. Else `{ status, body }` or `{ redirect }`. */
  answer(method, path, headers, body, query) {
    if (path === "/auth/login") return { redirect: `publish.html#session=mock-session&nonce=${encodeURIComponent(query.get("nonce"))}` };
    if (!path.startsWith("/api/")) return null;
    if (this.refusal) {
      const { once = true, ...answer } = this.refusal;
      if (once) this.refusal = null;
      return answer;
    }
    if (headers.authorization !== "Bearer mock-session") return error(401, "signed_out", "Sign in first.");
    if (path === "/api/me") {
      return ok({ login: "zoe-on-github", id: 1, avatar: null, authors: ["zoe"], limits: { left: this.left, resets_in: 2400 } });
    }
    if (path === "/api/uploads" && method === "GET") {
      return ok({ uploads: this.uploads.map(({ result, end, asked, ...upload }) => upload) });
    }
    if (path === "/api/uploads" && method === "POST") {
      if (headers["content-type"] !== "application/octet-stream") return error(415, "type", "This is no file.");
      const upload = { id: randomUUID(), status: "queued", created: new Date().toISOString(), file_name: "zoe.glow-1.0.0.patchbay", end: this.next, asked: 0 };
      this.uploads.unshift(upload);
      this.left--;
      return ok({ id: upload.id, status: upload.status }, 202);
    }
    const [, id, action] = /^\/api\/uploads\/([\w-]+)(\/publish)?$/.exec(path) ?? [];
    const upload = this.uploads.find((other) => other.id === id);
    if (!upload) return error(404, "not_found", "There is no such upload.");
    if (method === "DELETE") {
      this.uploads = this.uploads.filter((other) => other !== upload);
      return ok({});
    }
    if (action) {
      if (upload.status !== "passed") return error(409, "not_passed", "This upload cannot be published.");
      Object.assign(upload, { status: "publishing", asked: 0 });
      return ok({ id, status: upload.status }, 202);
    }
    if (++upload.asked > this.pace) this.#goOn(upload);
    const { end, asked, ...shown } = upload;
    return ok(shown);
  }

  #goOn(upload) {
    upload.asked = 0;
    if (upload.status === "queued") upload.status = "checking";
    else if (upload.status === "checking") Object.assign(upload, { status: ENDS[upload.end], result: RESULTS[upload.end] });
    else if (upload.status === "publishing") Object.assign(upload, { status: "waiting_for_review", pull_request: "https://github.com/TwoPlayz/patchbay-mods/pull/2" });
  }
}

export const ok = (body, status = 200) => ({ status, body });
export const error = (status, code, message, retryAfter) => ({ status, body: { error: { code, message, ...(retryAfter && { retry_after: retryAfter }) } } });
