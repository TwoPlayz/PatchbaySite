import assert from "node:assert/strict";
import { test } from "node:test";
import { compare, isPrerelease, matches, parse } from "../site/js/versions.js";

test("versions are in the order of Semantic Versioning", () => {
  const order = [
    "nonsense",
    "0.9.0",
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
    "1.2.0",
    "1.10.0",
    "2.0.0",
  ];
  assert.deepEqual(order.toReversed().sort(compare), order);
  assert.equal(compare("1.2.3", "1.2.3"), 0);
});

test("versions are strict", () => {
  for (const bad of ["", "1", "1.2", "01.2.3", "1.2.3.4", "v1.2.3", "1.2.x", "1.2.0+5", "-1.0.0", undefined, null]) {
    assert.equal(parse(bad), null, String(bad));
  }
  assert.equal(isPrerelease("1.0.0-beta.1"), true);
  assert.equal(isPrerelease("1.0.0"), false);
});

// The table of the test in crates/core/src/version.rs.
test("requirements mean the same as in Patchbay", () => {
  const table = [
    [">=1.0, <2", ["1.0.0", "1.9.9"], ["0.9.9", "2.0.0", "2.0.0-beta", "1.0.0-rc.1"]],
    [">=0.3", ["0.3.0", "9.0.0"], ["0.2.9", "0.3.0-a"]],
    ["^1.2", ["1.2.0", "1.99.0"], ["1.1.9", "2.0.0", "2.0.0-a"]],
    ["^0.2.3", ["0.2.3", "0.2.9"], ["0.3.0", "0.2.2"]],
    ["^0.0.3", ["0.0.3"], ["0.0.4", "0.0.2"]],
    ["^0", ["0.0.1", "0.9.0"], ["1.0.0"]],
    ["^0.0", ["0.0.1"], ["0.1.0"]],
    ["~1.2.3", ["1.2.3", "1.2.9"], ["1.3.0", "1.2.2"]],
    ["~1", ["1.0.0", "1.9.0"], ["2.0.0"]],
    ["=1.2.3", ["1.2.3"], ["1.2.4", "1.2.3-a"]],
    ["=1.2", ["1.2.0", "1.2.9"], ["1.3.0"]],
    ["*", ["0.0.1", "1.0.0-beta"], []],
    [">=1.0.0-beta.2", ["1.0.0-beta.3", "1.0.0"], ["1.0.0-beta.1"]],
    [">=1.0.0-a, <1.0.0-c", ["1.0.0-b"], ["1.0.0-c", "1.0.0"]],
  ];
  for (const [requirement, fitting, others] of table) {
    for (const version of fitting) assert.equal(matches(requirement, version), true, `${requirement} and ${version}`);
    for (const version of others) assert.equal(matches(requirement, version), false, `${requirement} and ${version}`);
  }
});

test("what cannot be read is neither yes nor no", () => {
  for (const bad of ["", "1.2", ">1.0", "<=2", ">=1.x", "^1.2-beta", ">=1,", "||", ">=1 <2", undefined]) {
    assert.equal(matches(bad, "1.0.0"), null, String(bad));
  }
  assert.equal(matches("*", "x"), null);
});
