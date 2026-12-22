# How the site, the server and the check work together

```
site (static, GitHub Pages)  ->  server (Cloudflare Worker)  ->  check (GitHub Actions, public repository)
                                        |                              |
                                        |  <------- result ------------+
                                        v
                             patchbay-mods (release file and pull request)
```

- The **site** is plain HTML, CSS and JavaScript without a build step. It holds no secrets.
- The **server** knows who somebody is, counts uploads, keeps a file for at most a day and publishes.
- The **check** runs Patchbay's own checker, the one the launcher uses. It never runs a mod, and it has no
  secrets: everybody can read its log while it runs. GitHub vouches for it instead.

Nothing of an upload reaches `patchbay-mods` before the check has passed and the author has confirmed.

## Calls from the site

All answers are JSON. Errors are `{ "error": { "code": "...", "message": "for people", "retry_after": 120 } }`
with a fitting HTTP status; `retry_after` (seconds) only with 429. Everything but the sign-in needs
`Authorization: Bearer <session>`.

| Call | Answer |
|---|---|
| `GET /auth/login?nonce=<random>` | goes to GitHub. Asks for no permission, only for who it is |
| `GET /auth/callback` | goes back to `publish.html#session=<token>&nonce=<random>` or `publish.html#error=<code>&nonce=...` |
| `GET /api/me` | `{ "login", "id", "avatar", "authors": ["zoe"], "limits": { "left", "resets_in" } }` |
| `POST /api/uploads` | the body is the file, `Content-Type: application/octet-stream`, `X-Turnstile: <token>`. Answer 202 `{ "id", "status": "queued" }` |
| `GET /api/uploads` | `{ "uploads": [ ... ] }`, the newest 20 of this account, without `result` |
| `GET /api/uploads/<id>` | `{ "id", "status", "created", "file_name", "result"?, "pull_request"?, "message"? }` |
| `POST /api/uploads/<id>/publish` | after `passed`: the author confirms. Answer 202 with the new status |
| `DELETE /api/uploads/<id>` | forgets an upload that is not published |

The site keeps the session in `sessionStorage`, removes it from the address at once, and accepts it only with
the nonce it made itself. A session ends after 2 hours. There is no call to sign out: the site forgets it.

- The error of a sign-in is `access_denied`, `expired`, `too_many_sign_ins`, `github_failed` or `bad_request`.
  `expired` can come without a nonce.
- `limits.left` is how many files the account can still send now, and `resets_in` the seconds until there is one
  more. Both are 0 for an account that is blocked.
- `X-Turnstile` has to be an answer for the action `upload`.
- `POST /api/uploads` answers with `blocked` at once if the same file was refused before.
- The site does not send the name of a file. `file_name` is there after the check, as `<id>-<version>.patchbay`.
- `DELETE` answers 409 from `publishing` on.

`status` is one of:

| Status | Meaning |
|---|---|
| `queued`, `checking` | wait, ask again every 3 seconds |
| `passed` | the author sees what players will see and can publish |
| `needs_fix` | it breaks a rule. `result.problems` says what to change. A new upload is fine |
| `blocked` | certainly made to do harm. It is refused, and it counts against the account |
| `publishing` | the file and the pull request are being made |
| `waiting_for_review` | a maintainer looks at it. `pull_request` is its address |
| `published` | it is in the list |
| `failed` | the check itself did not work. Not the fault of the mod |

`result` can be missing from `publishing` on. `publishing` goes back to `passed` with a `message` if GitHub does
not answer. `passed` becomes `failed` after 23 hours, because the file is deleted then. If a maintainer closes the
pull request, the upload becomes `needs_fix`.

By default a maintainer accepts each mod. If `AUTO_MERGE` in `server/wrangler.json` is ever switched on, change the
sentence about that in `site/publish.html` too.

## The result of a check

Made by `patchbay registry inspect`:

```json
{
  "format": 1,
  "verdict": "passed",
  "sha256": "64 hex digits",
  "size": 14214,
  "mod": {
    "id": "zoe.glow", "name": "Glow", "version": "1.0.0", "description": "...", "authors": ["Zoe"],
    "side": "client", "tags": ["visual"], "hosts": ["api.example.org"], "website": null,
    "readme": "# Glow ...", "icon": "base64 of a PNG or null"
  },
  "new_author": true,
  "attention": ["for the maintainer, such as a name that looks like somebody else"],
  "problems": [
    { "code": "PB4001", "severity": "error", "title": "...", "message": "...", "notes": ["..."], "help": ["..."] }
  ]
}
```

`verdict` is `passed`, `needs_fix` or `malicious`. `mod` is `null` if the file is no readable package. `side` is
`client` or `lobby`. `problems` can contain warnings when it passed.

## Calls from the check

With `Authorization: Bearer <identity of the run>`:

| Call | |
|---|---|
| `GET /runner/uploads/<id>/package` | the file. Also answers `X-Submitter-Id` and `X-Submitter-Login` |
| `POST /runner/uploads/<id>/result` | the JSON above, once, at most 1.5 MB. `{ "format": 1, "verdict": "failed" }` if the check broke |

The server starts `check-upload.yml` with `workflow_dispatch` and the only input `upload`, the number of the
upload. It keeps the number of the run that GitHub answers with. The address of the server is written in the
workflow itself.

The identity is a token of GitHub's OpenID Connect service, which the run asks for with the origin of the
server as its audience. A new one is needed for each call, because they only live for minutes. The server
accepts it only if all of this is right:

| What | Has to be |
|---|---|
| Signature | RS256, with a key from `https://token.actions.githubusercontent.com/.well-known/jwks` |
| `iss`, `aud` | `https://token.actions.githubusercontent.com` and the origin of the server |
| `exp`, `nbf` | now is in between |
| `repository`, `repository_owner_id` | `TwoPlayz/PatchbaySite` and the number of its owner |
| `workflow_ref`, `ref` | `check-upload.yml` of this repository on `refs/heads/main` |
| `event_name`, `runner_environment` | `workflow_dispatch` and `github-hosted` |
| `run_id` | the run that was started for this upload |

Anything else is 401 (no such identity), 403 or 404 (another run). 409 means that there is a result already, or
that the 20 minutes for the check are over.

The log says nothing but the verdict: neither who sent the file nor what is in it.

## Safety labels

The same as in the launcher:

| Label | Meaning |
|---|---|
| Reviewed | a person has read this version |
| Checked | a program made sure that it stays in the sandbox. It does not say that the mod is any good |

## Limits

| What | Limit |
|---|---|
| Size of a file | 24 MiB |
| Uploads of an account | 5 an hour, 15 a day, one check at a time |
| Uploads from an address | 10 an hour, 30 a day. Only a keyed hash of the address is kept, for a day |
| Sign-ins from an address | 20 an hour |
| All uploads together | 150 a day |
| Age of the GitHub account | at least 7 days |
| Blocked uploads | after 2, the account cannot upload any more until a maintainer allows it |

Every upload also needs an answer from Cloudflare Turnstile, which keeps bots out.
