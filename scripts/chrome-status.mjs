#!/usr/bin/env node
// Which version the Chrome Web Store already has, so a release never uploads over a version
// that is published or waiting for review (an upload then would replace or cancel that review).
//
//   node scripts/chrome-status.mjs 0.2.0   prints "published", "submitted" or "none"
//
// Environment: CHROME_CLIENT_ID, CHROME_CLIENT_SECRET, CHROME_REFRESH_TOKEN (or CLIENT_ID,
// CLIENT_SECRET, REFRESH_TOKEN as chrome-webstore-upload uses), EXTENSION_ID, PUBLISHER_ID.
// Chrome Web Store API v2, publishers.items.fetchStatus. Reads only.
import { pathToFileURL } from 'node:url';

/** "published", "submitted" or "none": where `version` is in a fetchStatus answer. */
export function versionState(status, version) {
  const has = (revision) => (revision?.distributionChannels || []).some((c) => c?.crxVersion === version);
  if (has(status?.publishedItemRevisionStatus)) return 'published';
  if (has(status?.submittedItemRevisionStatus)) return 'submitted';
  return 'none';
}

async function main() {
  const version = process.argv[2];
  const env = process.env;
  const pick = (...names) => names.map((n) => env[n]).find(Boolean);
  const clientId = pick('CHROME_CLIENT_ID', 'CLIENT_ID');
  const clientSecret = pick('CHROME_CLIENT_SECRET', 'CLIENT_SECRET');
  const refreshToken = pick('CHROME_REFRESH_TOKEN', 'REFRESH_TOKEN');
  const itemId = pick('CHROME_EXTENSION_ID', 'EXTENSION_ID');
  const publisherId = pick('CHROME_PUBLISHER_ID', 'PUBLISHER_ID');
  if (!version || !clientId || !clientSecret || !refreshToken || !itemId || !publisherId) {
    throw new Error('Usage: node scripts/chrome-status.mjs <version>, with the Chrome credentials set');
  }
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }),
  });
  if (!tokenRes.ok) throw new Error(`Google refused the Chrome credentials (HTTP ${tokenRes.status})`);
  const { access_token: token } = await tokenRes.json();
  const res = await fetch(`https://chromewebstore.googleapis.com/v2/publishers/${publisherId}/items/${itemId}:fetchStatus`,
    { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Reading the Chrome item failed (HTTP ${res.status})`);
  console.log(versionState(await res.json(), version));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err.message || err); process.exit(1); });
}
