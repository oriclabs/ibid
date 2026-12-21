// The release scripts: changelog notes for the GitHub release, the Edge
// Add-ons upload (against a stand-in for Microsoft's API), and the version
// and add-on ID checks the stores depend on.
//
//   node --test tests/release.test.mjs
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import test from "node:test";
import { sectionFor } from "../scripts/release-notes.mjs";
import { publishEdge } from "../scripts/publish-edge.mjs";
import { versionState } from "../scripts/chrome-status.mjs";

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

test("Edge: a draft upload stops after the upload and never submits", async () => {
  const { calls, fetch } = edgeStandIn([
    { status: 202, headers: { location: "op-up" } },
    { status: 200, body: { status: "Succeeded" } },
  ]);
  const result = await publishEdge({ zip: Buffer.from("PK"), productId: "p1", clientId: "c1", apiKey: "k1", submit: false, fetch, wait: async () => {} });
  assert.equal(result, null);
  const base = "https://api.addons.microsoftedge.microsoft.com/v1/products/p1/submissions";
  assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), [`POST ${base}/draft/package`, `GET ${base}/draft/package/operations/op-up`]);
});

test("store drafts can only upload: no submit, publish or Firefox step", () => {
  const wf = readFileSync(".github/workflows/store-drafts.yml", "utf8");
  const runs = wf.split("\n").filter((l) => /^\s*(run:|npx|node )/.test(l) || /^\s{10}\S/.test(l)).join("\n");
  assert.match(wf, /chrome-webstore-upload-cli@4 upload /);
  assert.match(wf, /publish-edge\.mjs --upload-only /);
  assert.doesNotMatch(runs, /web-ext|update-amo-listing|chrome-webstore-upload-cli@4 (publish|--source)|gh release|pages deploy/);
});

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

test("Edge: a submission already in review is reported as such, not uploaded over", async () => {
  const { calls, fetch } = edgeStandIn([
    { status: 202, headers: { location: "op-up" } },
    { status: 200, body: { status: "Failed", errorCode: "InProgressSubmission", message: "Can't upload a new package while a submission is in progress." } },
  ]);
  await assert.rejects(
    publishEdge({ zip: Buffer.from("PK"), productId: "p", clientId: "c", apiKey: "k", fetch, wait: async () => {} }),
    (err) => err.code === "InProgressSubmission",
  );
  assert.equal(calls.length, 2, "nothing is published after the refusal");
});

test("Edge: any other failure has no in-review code", async () => {
  const { fetch } = edgeStandIn([
    { status: 202, headers: { location: "op-up" } },
    { status: 200, body: { status: "Failed", errorCode: "InvalidPackage", message: "bad manifest" } },
  ]);
  await assert.rejects(
    publishEdge({ zip: Buffer.from("PK"), productId: "p", clientId: "c", apiKey: "k", fetch, wait: async () => {} }),
    (err) => err.code === undefined && /bad manifest/.test(err.message),
  );
});

test("Chrome: a version already published or in review is found in the store's status", () => {
  const status = {
    publishedItemRevisionStatus: { state: "PUBLISHED", distributionChannels: [{ crxVersion: "0.1.0" }] },
    submittedItemRevisionStatus: { state: "PENDING_REVIEW", distributionChannels: [{ crxVersion: "0.2.0" }] },
  };
  assert.equal(versionState(status, "0.2.0"), "submitted");
  assert.equal(versionState(status, "0.1.0"), "published");
  assert.equal(versionState(status, "0.3.0"), "none");
  assert.equal(versionState({}, "0.2.0"), "none");
});

test("Publish and drafts never upload over a Chrome version the store already has", () => {
  for (const file of [".github/workflows/release.yml", ".github/workflows/store-drafts.yml"]) {
    // Windows checkouts may have CRLF line endings
    const wf = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const check = wf.indexOf("scripts/chrome-status.mjs");
    assert.ok(check > 0, `${file} checks Chrome's status`);
    assert.ok(check < wf.indexOf("chrome-webstore-upload-cli@4"), `${file} checks before uploading`);
    const job = wf.slice(wf.indexOf("\n  chrome:\n"), wf.indexOf("\n  edge:\n"));
    assert.match(job, /actions\/checkout@v5/, `${file}: the Chrome job checks out the script`);
  }
});

test("Edge: a busy status check is retried, then the upload goes on", async () => {
  const { calls, fetch } = edgeStandIn([
    { status: 202, headers: { location: "op-up" } },
    { status: 503, body: "Service Unavailable" },
    { status: 429, body: "Too Many Requests" },
    { status: 200, body: { status: "Succeeded" } },
    { status: 202, headers: { location: "op-pub" } },
    { status: 200, body: { status: "Succeeded" } },
  ]);
  await publishEdge({ zip: Buffer.from("PK"), productId: "p", clientId: "c", apiKey: "k", fetch, wait: async () => {} });
  assert.equal(calls.length, 6);
});

test("Edge: a status check that keeps failing stops with the status code", async () => {
  const { fetch } = edgeStandIn([
    { status: 202, headers: { location: "op-up" } },
    ...Array.from({ length: 6 }, () => ({ status: 502, body: "Bad Gateway" })),
  ]);
  await assert.rejects(
    publishEdge({ zip: Buffer.from("PK"), productId: "p", clientId: "c", apiKey: "k", fetch, wait: async () => {} }),
    /Upload: checking the status, Edge answered 502/
  );
});

test("Edge: a refused status check (401) stops at once", async () => {
  const { calls, fetch } = edgeStandIn([
    { status: 202, headers: { location: "op-up" } },
    { status: 401, body: "Unauthorized" },
  ]);
  await assert.rejects(
    publishEdge({ zip: Buffer.from("PK"), productId: "p", clientId: "c", apiKey: "k", fetch, wait: async () => {} }),
    /answered 401/
  );
  assert.equal(calls.length, 2);
});

// scripts/release-plan.sh decides what Publish does. It runs here with a stand-in for gh that
// answers like the real one: success, "release not found", or another error.
// On Windows, "bash" can be WSL's, which neither sees this process's environment nor its
// temp folder; Git's own bash (next to git.exe) is tried first there. A bash is used only if
// an environment variable and a temp file both reach it.
function findBash() {
  const candidates = [];
  if (process.platform === "win32") {
    const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
    if (exec.status === 0) {
      const gitRoot = join(exec.stdout.trim(), "..", "..", "..");
      candidates.push(join(gitRoot, "bin", "bash.exe"), join(gitRoot, "usr", "bin", "bash.exe"));
    }
  }
  candidates.push("bash");
  const probeDir = mkdtempSync(join(tmpdir(), "ibid-bash-"));
  const probeFile = join(probeDir, "probe");
  writeFileSync(probeFile, "here");
  for (const candidate of candidates) {
    if (candidate !== "bash" && !existsSync(candidate)) continue;
    const r = spawnSync(candidate, ["-c", 'printf "%s:" "$IBID_PROBE"; cat "$IBID_PROBE_FILE"'], {
      encoding: "utf8",
      env: { ...process.env, IBID_PROBE: "ok", IBID_PROBE_FILE: probeFile },
    });
    if (r.status === 0 && r.stdout === "ok:here") return candidate;
  }
  return null;
}
const bashPath = findBash();
const haveBash = Boolean(bashPath);

function plan({ event = "push", ref = "refs/heads/main", gh = "missing", inputs = {}, have = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ibid-plan-"));
  const fake = {
    released: "exit 0",
    missing: "echo 'release not found' >&2; exit 1",
    denied: "echo 'HTTP 401: Bad credentials (https://api.github.com/graphql)' >&2; exit 1",
  }[gh];
  writeFileSync(join(dir, "gh"), `#!/usr/bin/env bash\n${fake}\n`);
  chmodSync(join(dir, "gh"), 0o755);
  const out = join(dir, "out"), summary = join(dir, "summary");
  writeFileSync(out, ""); writeFileSync(summary, "");
  const yes = (v) => (v ? "true" : "false");
  const res = spawnSync(bashPath, ["scripts/release-plan.sh"], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      EVENT: event, GITHUB_REF: ref, GITHUB_REF_NAME: ref.replace("refs/heads/", ""),
      GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: summary,
      IN_WEBSITE: yes(inputs.website), IN_CHROME: yes(inputs.chrome), IN_EDGE: yes(inputs.edge), IN_FIREFOX: yes(inputs.firefox),
      HAVE_CHROME: yes(have.chrome), HAVE_EDGE: yes(have.edge), HAVE_FIREFOX: yes(have.firefox),
    },
  });
  const outputs = Object.fromEntries(readFileSync(out, "utf8").split(/\r?\n/).filter(Boolean).map((l) => l.split("=")));
  return { status: res.status, outputs, log: res.stdout + res.stderr };
}
const all = { chrome: true, edge: true, firefox: true };

test("plan: a new version on main goes to every store with credentials", { skip: !haveBash }, () => {
  const r = plan({ have: all });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual([r.outputs.new, r.outputs.build, r.outputs.chrome, r.outputs.edge, r.outputs.firefox, r.outputs.website],
    ["true", "true", "true", "true", "true", "false"]);
});

test("plan: a store without credentials is skipped on a push, still with a GitHub release", { skip: !haveBash }, () => {
  const r = plan({ have: { chrome: true } });
  assert.equal(r.status, 0, r.log);
  assert.equal(r.outputs.chrome, "true");
  assert.equal(r.outputs.edge, "false");
  assert.equal(r.outputs.build, "true");
  assert.match(r.log, /edge: skipped, no credentials set/);
});

test("plan: a push that keeps a released version publishes nothing", { skip: !haveBash }, () => {
  const r = plan({ gh: "released", have: all });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual([r.outputs.new, r.outputs.build, r.outputs.chrome], ["false", "false", "false"]);
});

test("plan: a failed release lookup stops instead of submitting", { skip: !haveBash }, () => {
  const r = plan({ gh: "denied", have: all });
  assert.notEqual(r.status, 0);
  assert.match(r.log, /Could not check whether v.* is already released: HTTP 401/);
  assert.equal(r.outputs.chrome, undefined);
});

test("plan: a hand run publishes only what was ticked", { skip: !haveBash }, () => {
  const r = plan({ event: "workflow_dispatch", gh: "released", inputs: { chrome: true, edge: true }, have: all });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual([r.outputs.website, r.outputs.chrome, r.outputs.edge, r.outputs.firefox, r.outputs.build],
    ["false", "true", "true", "false", "true"]);
  const web = plan({ event: "workflow_dispatch", gh: "released", inputs: { website: true }, have: all });
  assert.deepEqual([web.outputs.website, web.outputs.build], ["true", "false"]);
});

test("plan: a store ticked by hand without credentials still runs, so its job says what's missing", { skip: !haveBash }, () => {
  const r = plan({ event: "workflow_dispatch", gh: "released", inputs: { firefox: true } });
  assert.equal(r.outputs.firefox, "true");
});

test("plan: a hand run from another branch publishes nothing", { skip: !haveBash }, () => {
  const r = plan({ event: "workflow_dispatch", ref: "refs/heads/next", inputs: { website: true, chrome: true } });
  assert.notEqual(r.status, 0);
  assert.match(r.log, /Publish runs from main only/);
});
