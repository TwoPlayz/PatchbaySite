# Patchbay website

The website of [Patchbay](https://github.com/TwoPlayz/Patchbay-Launcher), the mod loader, launcher and mod browser for
STAGE TOUR: **https://twoplayz.github.io/PatchbaySite/**

It shows what Patchbay is, offers the newest version for download, and lists the mods of
[patchbay-mods](https://github.com/TwoPlayz/patchbay-mods). It is a fan project and not connected to the makers of the
game.

| Folder | What is in it |
|---|---|
| `site` | The pages: plain HTML, CSS and JavaScript, no build step. What is on `main` goes online by itself |
| `site-tests` | Tests, and a server for trying the pages on your own computer |
| `server` | Takes uploads, has them checked and submits them to the list. [How to set it up](server/README.md) |
| `docs` | [How the site, the server and the check work together](docs/API.md) |

## Changing the pages

```
node site-tests/serve.mjs           the site with invented data on http://127.0.0.1:8321
node site-tests/serve.mjs --live    the site with the real list and the real releases
cd site-tests && node --test        the tests
```

All addresses are in `site/js/config.js`. A new version of Patchbay or a new mod needs no change here: the pages ask
GitHub for the newest release and read the same list as the launcher. A release needs `Patchbay.exe`, and can have
`Patchbay-Dev.zip` for people who make mods.
