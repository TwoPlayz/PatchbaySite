export const MINUTE = 60;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** The table in docs/API.md. */
export const LIMITS = {
  fileSize: 24 * 1024 * 1024,
  accountHour: 5,
  accountDay: 15,
  addressHour: 10,
  addressDay: 30,
  signInsHour: 20,
  totalDay: 150,
  accountAge: 7 * DAY,
  blocked: 2,
};

export const SESSION_LIFE = 2 * HOUR;
export const CHECK_LIFE = 20 * MINUTE;
export const FILE_LIFE = DAY;
/** An hour before the file is gone, so that there is time to publish it. */
export const CONFIRM_LIFE = 23 * HOUR;
/** What `patchbay registry inspect` writes is about 1 MB at most, and a row in D1 may have 2 MB. */
export const RESULT_SIZE = 1_500_000;

export const now = () => Math.floor(Date.now() / 1000);

/** The host of the site, which Turnstile has to have seen too. */
export const siteHost = (env) => new URL(env.SITE_ORIGIN).hostname;
export const publishPage = (env) => `${env.SITE_ORIGIN}${env.SITE_PATH}publish.html`;

const SECRETS = [
  "SIGNING_KEY",
  "TURNSTILE_SECRET",
  "GITHUB_APP_ID",
  "GITHUB_APP_KEY",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
];

/** Before setup.mjs is through, the server is there but cannot do anything. */
export const isReady = (env) => SECRETS.every((name) => env[name]);
