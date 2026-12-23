// All settings of the site. If an address here gets another origin, add the origin to the
// Content-Security-Policy at the top of index.html and mods.html too. The tests check that.
export const config = {
  // Where new versions of Patchbay come from. js/releases.js knows the names of the files.
  releases: "TwoPlayz/Patchbay-Launcher",
  // Where mods are submitted.
  mods: "TwoPlayz/patchbay-mods",
  // The list of mods that the launcher uses too.
  list: "https://twoplayz.github.io/patchbay-mods/v1/",
  // The server for uploads, without a slash at the end. Empty: uploading is not open yet.
  api: "https://patchbay-uploads.twoplayz.workers.dev",
  // The public key of Cloudflare Turnstile. Empty: its script is not loaded.
  turnstileSiteKey: "0x4AAAAAAG9N67HBYFARIjXh",
};
