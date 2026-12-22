// Versions and requirements, with the rules of Patchbay (crates/core/src/version.rs).

const VERSION = /^(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** `null` if it is no version. */
export function parse(text) {
  const found = VERSION.exec(text);
  if (!found) return null;
  const label = found[4] ? found[4].split(".") : [];
  return { numbers: found.slice(1, 4).map(Number), label };
}

function compareParts(a, b) {
  const [isNumber, isOtherNumber] = [/^\d+$/.test(a), /^\d+$/.test(b)];
  if (isNumber && isOtherNumber) return Math.sign(Number(a) - Number(b));
  if (isNumber !== isOtherNumber) return isNumber ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function order(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a.numbers[i] !== b.numbers[i]) return a.numbers[i] < b.numbers[i] ? -1 : 1;
  }
  // 1.0.0-beta comes before 1.0.0.
  if (!a.label.length || !b.label.length) return Math.sign(b.label.length - a.label.length);
  for (let i = 0; i < Math.min(a.label.length, b.label.length); i++) {
    const result = compareParts(a.label[i], b.label[i]);
    if (result) return result;
  }
  return Math.sign(a.label.length - b.label.length);
}

/** Older first. What is no version comes before all others. */
export function compare(a, b) {
  const [first, second] = [parse(a), parse(b)];
  if (!first || !second) return Number(Boolean(first)) - Number(Boolean(second));
  return order(first, second);
}

export function isPrerelease(text) {
  return Boolean(parse(text)?.label.length);
}

// Below this one, no pre-release with these numbers is included.
const lowest = (...numbers) => ({ numbers, label: ["0"] });

function range(part) {
  const found = /^(>=|<|==?|\^|~)\s*(\d+(?:\.\d+){0,2})(-[0-9A-Za-z.-]+)?$/.exec(part);
  if (!found) return null;
  const [, operator, numbers, label = ""] = found;
  const given = numbers.split(".").length;
  if (label && given < 3) return null;
  const version = parse(numbers + ".0".repeat(3 - given) + label);
  if (!version) return null;
  const [major, minor, patch] = version.numbers;
  const to = (end) => ({ from: version, end });
  switch (operator) {
    case ">=":
      return { from: version };
    case "<":
      return { end: label ? version : lowest(major, minor, patch) };
    case "=":
    case "==":
      if (given === 1) return to(lowest(major + 1, 0, 0));
      return given === 2 ? to(lowest(major, minor + 1, 0)) : { only: version };
    case "~":
      return to(given === 1 ? lowest(major + 1, 0, 0) : lowest(major, minor + 1, 0));
    default:
      if (major > 0 || given === 1) return to(lowest(major + 1, 0, 0));
      return to(minor > 0 || given === 2 ? lowest(major, minor + 1, 0) : lowest(major, minor, patch + 1));
  }
}

/** Whether a version fits a requirement such as `>=1.2, <2`. `null` if one of both cannot be read. */
export function matches(requirement, text) {
  const version = parse(text);
  if (!version) return null;
  if (String(requirement).trim() === "*") return true;
  const ranges = String(requirement).split(",").map((part) => range(part.trim()));
  if (ranges.includes(null)) return null;
  return ranges.every(({ from, end, only }) => {
    if (only) return order(version, only) === 0;
    return (!from || order(version, from) >= 0) && (!end || order(version, end) < 0);
  });
}
