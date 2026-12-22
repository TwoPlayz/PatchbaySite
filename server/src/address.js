import { keyedHash } from "./crypto.js";
import { DAY } from "./settings.js";

/** One person has a whole /64 of IPv6 addresses, so that is what counts there. */
export function network(address) {
  if (!address.includes(":")) return address;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1];
  const [head, tail] = address.toLowerCase().split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const end = tail ? tail.split(":") : [];
    while (groups.length + end.length < 8) groups.push("0");
    groups.push(...end);
  }
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":");
}

/** Hashes with the key of today, to write down, and of yesterday, to find what was written before midnight. */
export async function addressHashes(request, env, time) {
  const from = network(request.headers.get("cf-connecting-ip") ?? "unknown");
  const day = (at) => new Date(at * 1000).toISOString().slice(0, 10);
  return Promise.all([time, time - DAY].map((at) => keyedHash(env, `address ${day(at)}`, from)));
}
