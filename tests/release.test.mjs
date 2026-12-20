// The release scripts: changelog notes for the GitHub release, the Edge
// Add-ons upload (against a stand-in for Microsoft's API), and the version
// and add-on ID checks the stores depend on.
//
//   node --test tests/release.test.mjs
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import test from "node:test";
import { sectionFor } from "../scripts/release-notes.mjs";
import { publishEdge } from "../scripts/publish-edge.mjs";

const json = (file) => JSON.parse(readFileSync(file, "utf8"));

test("release notes are the changelog section for the version", () => {
  const log = "# Changelog\n\n## v1.4.0\n\n### New\n- A\n\n## 1.3.0 (published 2026-03-22)\n- B\n\n## 1.3.01\n- C\n";
  assert.equal(sectionFor(log, "1.4.0"), "### New\n- A");
  assert.equal(sectionFor(log, "1.3.0"), "- B");
  assert.equal(sectionFor(log, "1.3.01"), "- C");
  assert.equal(sectionFor(log, "1.3"), null);
  assert.equal(sectionFor(log, "1.5.0"), null);
});

test("package.json and both extension manifests carry the same version", () => {
  // The stores refuse an upload whose version did not go up, and the release
  // is named after package.json's.
  const { version } = json("package.json");
  assert.equal(json("browser/chrome/manifest.json").version, version, "Chrome/Edge manifest");
  assert.equal(json("browser/firefox/manifest.json").version, version, "Firefox manifest");
});

test("the Firefox add-on keeps its ID", () => {
  // Firefox ties installed copies and their saved data to this ID; a new one
  // would be a different add-on.
  const { browser_specific_settings: bss } = json("browser/firefox/manifest.json");
  assert.equal(bss?.gecko?.id, "ibid@ibid.tools");
});

test("this version has release notes", () => {
  const { version } = json("package.json");
  const file = ["CHANGELOG.md", "docs/CHANGELOG.md"].find((f) => existsSync(f));
  assert.ok(file, "no CHANGELOG.md");
  assert.ok(sectionFor(readFileSync(file, "utf8"), version), `${file} has no section for ${version}`);
});

function edgeStandIn(script) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", headers: init.headers, body: init.body });
    const next = script.shift();
    return new Response(next.body === undefined ? "" : JSON.stringify(next.body), { status: next.status, headers: next.headers || {} });
  };
  return { calls, fetch };
}

test("Edge: uploads the zip, waits for it, then publishes", async () => {
  const { calls, fetch } = edgeStandIn([
    { status: 202, headers: { location: "op-up" } },
    { status: 200, body: { status: "InProgress" } },
    { status: 200, body: { status: "Succeeded" } },
    { status: 202, headers: { location: "op-pub" } },
    { status: 200, body: { status: "Succeeded" } },
  ]);
  const zip = Buffer.from("PK");
  await publishEdge({ zip, productId: "p1", clientId: "c1", apiKey: "k1", notes: "n", fetch, wait: async () => {} });
  const base = "https://api.addons.microsoftedge.microsoft.com/v1/products/p1/submissions";
  assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), [
    `POST ${base}/draft/package`,
    `GET ${base}/draft/package/operations/op-up`,
    `GET ${base}/draft/package/operations/op-up`,
    `POST ${base}`,
    `GET ${base}/operations/op-pub`,
  ]);
  assert.equal(calls[0].headers.Authorization, "ApiKey k1");
  assert.equal(calls[0].headers["X-ClientID"], "c1");
  assert.equal(calls[0].body, zip);
  assert.deepEqual(JSON.parse(calls[3].body), { notes: "n" });
});

test("Edge: a rejected package stops before publishing, with Microsoft's reason", async () => {
  const { calls, fetch } = edgeStandIn([
    { status: 202, headers: { location: "op-up" } },
    { status: 200, body: { status: "Failed", message: "Invalid manifest", errors: [{ message: "version" }] } },
  ]);
  await assert.rejects(
    publishEdge({ zip: Buffer.from("PK"), productId: "p", clientId: "c", apiKey: "k", fetch, wait: async () => {} }),
    /Upload failed \(Failed\): Invalid manifest/
  );
  assert.equal(calls.length, 2);
});
