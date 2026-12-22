const encoder = new TextEncoder();
const HMAC = { name: "HMAC", hash: "SHA-256" };

export function base64url(bytes) {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function fromBase64url(text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new TypeError("not base64url");
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export const hex = (bytes) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");

export const randomHex = () => hex(crypto.getRandomValues(new Uint8Array(16)));
export const randomWord = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

export const sha256 = (text) => crypto.subtle.digest("SHA-256", encoder.encode(text));

const importHmac = (bytes) => crypto.subtle.importKey("raw", bytes, HMAC, false, ["sign", "verify"]);

/** Every purpose has its own key, so that a token for one is worth nothing for another. */
async function keyFor(env, purpose) {
  const master = await importHmac(encoder.encode(env.SIGNING_KEY));
  return importHmac(await crypto.subtle.sign(HMAC, master, encoder.encode(purpose)));
}

export async function keyedHash(env, purpose, text) {
  return hex(await crypto.subtle.sign(HMAC, await keyFor(env, purpose), encoder.encode(text)));
}

/** `data.until` is when the token ends, in seconds since 1970. */
export async function seal(env, purpose, data) {
  const body = base64url(encoder.encode(JSON.stringify(data)));
  const signature = await crypto.subtle.sign(HMAC, await keyFor(env, purpose), encoder.encode(body));
  return `${body}.${base64url(signature)}`;
}

/** What was sealed, or `null` if the token is changed, too old or for something else. */
export async function unseal(env, purpose, token, now) {
  const parts = typeof token === "string" && token.length <= 2048 ? token.split(".") : [];
  if (parts.length !== 2) return null;
  try {
    const [body, signature] = parts;
    const key = await keyFor(env, purpose);
    if (!(await crypto.subtle.verify(HMAC, key, fromBase64url(signature), encoder.encode(body)))) return null;
    const data = JSON.parse(new TextDecoder().decode(fromBase64url(body)));
    return data.until > now ? data : null;
  } catch {
    return null;
  }
}

/** The proof a GitHub App shows, a JWT. `pem` is its key as PKCS#8. */
export async function appProof(id, pem, now) {
  const der = Uint8Array.from(atob(pem.replace(/-----[A-Z ]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("pkcs8", der, algorithm, false, ["sign"]);
  const part = (data) => base64url(encoder.encode(JSON.stringify(data)));
  // A minute early, because clocks differ.
  const body = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: now - 60, exp: now + 540, iss: String(id) })}`;
  return `${body}.${base64url(await crypto.subtle.sign(algorithm, key, encoder.encode(body)))}`;
}
