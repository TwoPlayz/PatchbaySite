# The server for uploads

A Cloudflare Worker that takes mods from the website, has them checked by
[check-upload.yml](../.github/workflows/check-upload.yml), and submits them to `patchbay-mods` as a pull
request. The calls and the limits are in [docs/API.md](../docs/API.md). The free plans of Cloudflare and GitHub
are enough.

## Setting it up

You need [Node.js](https://nodejs.org) 24 or newer, and both repositories public at GitHub: `patchbay-mods`, and
this one with `check-upload.yml` on `main`. Then, in this folder:

```
node setup.mjs
```

It does everything it can by itself, and opens the browser where only you can go on:

1. **Cloudflare:** sign in or make an account, and allow wrangler. If you are asked for a *workers.dev
   subdomain*, take something like `twoplayz`: everybody will see it, so better not your real name.
2. **GitHub:** press *Create GitHub App*. If the name is taken, choose another one.
3. **GitHub again:** install the App. Choose *Only select repositories*, and there `patchbay-mods` and
   `PatchbaySite`.

At the end it writes the address of the server into `site/js/config.js`, `server/wrangler.json` and
`check-upload.yml`. Commit and push these three. After that people can upload.

If something stops it, run it again: it goes on from where it was. The keys go straight to Cloudflare. They are
never shown and never in a file.

## Every day

Each upload that somebody confirms becomes a pull request in `patchbay-mods`. It says who sent it and what you
should look at. Merge it to put the mod into the list. Close it to refuse the mod: the server then deletes its
release and branch, and tells the author.

An account with two uploads that were made to do harm cannot upload any more. If that was a mistake:

```
node setup.mjs allow 12345678
```

The number is the `id` at `https://api.github.com/users/<name>`.

After a change in `src`, or of a setting in `wrangler.json`: `npm test`, then `npm run deploy`.

## Merging without you

`AUTO_MERGE` in `wrangler.json` is `"off"`: everything waits for you. With `"on"` the server merges a pull request
by itself if both checks of `patchbay-mods` are green and the check found nothing for you to look at. That is also
true for the first mod of a new author.

It is not enough on its own, because `main` of `patchbay-mods` needs your approval. One setting lets the App merge
without it: the *Bypass list* of a **ruleset** for `main` (*Settings* → *Rules* → *Rulesets*). Add the App there, with
*For pull requests only*. An old *branch protection rule* (*Settings* → *Branches*) has no such list for an App, and
it counts in addition: make a ruleset with the same rules, then delete the old one.

Without this setting nothing is merged, and everything waits for you as before.

## If something is wrong

| What you see | What it is |
|---|---|
| "Uploading mods is not open yet" | not all secrets are there. Run `node setup.mjs` again |
| Every upload ends with "The check could not be started" | the App is not installed for `PatchbaySite`, or `check-upload.yml` is not on `main` |
| Every upload ends with "The check did not answer" | look at *Actions* → *Check an upload*. Its log says which step broke, but nothing about the mod |
| Uploads stay at "publishing" | the App is not installed for `patchbay-mods` |
| Something else | *Workers* → `patchbay-uploads` → *Logs* at Cloudflare |

To turn uploads off at once, delete the secret `SIGNING_KEY` of the Worker at Cloudflare. `node setup.mjs` turns them
on again. Everybody has to sign in once more then.
