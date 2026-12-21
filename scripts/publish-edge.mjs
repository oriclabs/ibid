// Uploads a zip to Microsoft Edge Add-ons and submits it for review.
//
//   EDGE_PRODUCT_ID=... EDGE_CLIENT_ID=... EDGE_API_KEY=... \
//     node scripts/publish-edge.mjs release/name-1.2.0-edge.zip
//
// Edge Add-ons API v1.1: upload the package to the draft, wait for it to be
// processed, then publish the draft. With --upload-only (or submit: false) it
// stops after the upload: the draft waits in Partner Center, where its listing
// can be edited, until it is submitted there or by a later run without the flag. The product ID is the one Partner
// Center shows for the extension, not the store's item ID.
//
// While a submission is waiting for review (one submitted by hand in Partner Center, say), Edge
// refuses new packages with the error code InProgressSubmission. That error carries
// code "InProgressSubmission", so a release can leave the submission in review alone.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const API = "https://api.addons.microsoftedge.microsoft.com/v1/products";

// Edge's code for "a submission is already in review", wherever in its answer it appears
const IN_REVIEW = "InProgressSubmission";
function failure(message, answer) {
  const err = new Error(message);
  if (String(answer).includes(IN_REVIEW)) err.code = IN_REVIEW;
  return err;
}

export async function publishEdge({ zip, productId, clientId, apiKey, notes = "", submit = true, fetch = globalThis.fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)), tries = 60 }) {
  const headers = { Authorization: `ApiKey ${apiKey}`, "X-ClientID": clientId };
  const base = `${API}/${productId}/submissions`;

  async function follow(res, what, statusUrl) {
    if (res.status !== 202) {
      const text = await res.text();
      throw failure(`${what}: Edge answered ${res.status} ${text}`, text);
    }
    const op = res.headers.get("location");
    if (!op) throw new Error(`${what}: Edge gave no operation to follow`);
    let hiccups = 0;
    for (let i = 0; i < tries; i++) {
      const r = await fetch(`${statusUrl}/${op}`, { headers });
      if (!r.ok) {
        // A busy or briefly failing service (429, 5xx) is waited out a few times; any
        // other answer, or one that keeps failing, stops with Edge's own words.
        const text = await r.text();
        if ((r.status === 429 || r.status >= 500) && ++hiccups <= 5) {
          await wait(5000 * hiccups);
          continue;
        }
        throw new Error(`${what}: checking the status, Edge answered ${r.status} ${text.slice(0, 300)}`);
      }
      let body;
      try {
        body = await r.json();
      } catch {
        throw new Error(`${what}: Edge's status answer was not JSON`);
      }
      if (body.status === "Succeeded") return body;
      // Microsoft documents only "InProgress"; anything else that is not
      // success is treated as a failure, with whatever Edge said.
      if (body.status !== "InProgress") {
        throw failure(`${what} failed (${body.status}): ${body.message || ""} ${JSON.stringify(body.errors || [])}`, JSON.stringify(body));
      }
      await wait(5000);
    }
    throw new Error(`${what}: still in progress after ${tries} checks`);
  }

  const upload = await fetch(`${base}/draft/package`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/zip" },
    body: zip,
  });
  await follow(upload, "Upload", `${base}/draft/package/operations`);
  if (!submit) return null;
  const publish = await fetch(base, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ notes }),
  });
  return follow(publish, "Publish", `${base}/operations`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const submit = !args.includes("--upload-only");
  const [file] = args.filter((a) => !a.startsWith("--"));
  const { EDGE_PRODUCT_ID: productId, EDGE_CLIENT_ID: clientId, EDGE_API_KEY: apiKey } = process.env;
  if (!file || !productId || !clientId || !apiKey) {
    console.error("Usage: EDGE_PRODUCT_ID=… EDGE_CLIENT_ID=… EDGE_API_KEY=… node scripts/publish-edge.mjs [--upload-only] <zip>");
    process.exit(2);
  }
  try {
    await publishEdge({ zip: readFileSync(file), productId, clientId, apiKey, notes: process.env.EDGE_NOTES || "", submit });
  } catch (err) {
    if (err.code !== IN_REVIEW) throw err;
    // Not a failure: whatever is in review stays there. If it is an older version, run the
    // Edge store again once that review is over.
    console.log(`::warning::Edge already has a submission waiting for review, so nothing was uploaded. If it is not this version, publish Edge again after that review. (${err.message.slice(0, 200)})`);
    process.exit(0);
  }
  console.log(submit ? "Submitted to Edge Add-ons for review." : "Uploaded to the Edge Add-ons draft. Nothing was submitted.");
}
