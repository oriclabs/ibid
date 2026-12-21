#!/usr/bin/env node
// Checks that the store credentials work, without changing anything in any store: every
// request here only reads. Prints one line per store; never prints a credential.
//
//   Chrome:  exchanges the refresh token and reads the item's status (Chrome Web Store API v2)
//   Firefox: lists the add-on's versions, which only one of its authors may do (AMO API v5)
//   Edge:    asks about an operation that doesn't exist: 404 means the key was accepted
//
// Environment: the same names as the Publish workflow (CHROME_*, AMO_JWT_*, EDGE_*), plus
// CHROME_EXTENSION_ID, CHROME_PUBLISHER_ID, EDGE_PRODUCT_ID and AMO_ADDON_ID.
import { amoToken } from './update-amo-listing.mjs';

const env = process.env;

// The shape each credential should have, to tell a mistyped or swapped value from a wrong one
// without printing it
const SHAPES = {
  CHROME_CLIENT_ID: [/^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/, 'ends in .apps.googleusercontent.com'],
  CHROME_CLIENT_SECRET: [/^GOCSPX-[\w-]+$/, 'starts with GOCSPX-'],
  CHROME_REFRESH_TOKEN: [/^1\/\/[\w-]+$/, 'starts with 1//'],
  AMO_JWT_ISSUER: [/^user:\d+:\d+$/, 'looks like user:12345:678'],
  AMO_JWT_SECRET: [/^[0-9a-f]{64}$/, 'is 64 hexadecimal characters'],
  EDGE_PRODUCT_ID: [/^[0-9a-f-]{36}$/i, 'is a GUID'],
};
for (const [name, [shape, expected]] of Object.entries(SHAPES)) {
  const value = env[name];
  if (!value) continue;
  if (value !== value.trim()) console.log(`! ${name} has spaces or a line break around it`);
  else if (name === 'CHROME_REFRESH_TOKEN' && value.startsWith('4/')) console.log(`! ${name} is an authorization code (starts with 4/), not a refresh token: exchange it for one (starts with 1//)`);
  else if (name === 'CHROME_REFRESH_TOKEN' && value.startsWith('ya29.')) console.log(`! ${name} is an access token (starts with ya29.), which expires in an hour: use the refresh token (starts with 1//)`);
  else if (!shape.test(value)) console.log(`! ${name} doesn't look right: it usually ${expected} (length ${value.length})`);
  else console.log(`  ${name} has the expected form`);
}
const results = [];
const report = (store, ok, text) => { results.push(ok); console.log(`${ok ? '✓' : '✗'} ${store}: ${text}`); };
const short = async (res) => (await res.text()).replace(/\s+/g, ' ').slice(0, 300);

async function chrome() {
  const need = ['CHROME_CLIENT_ID', 'CHROME_CLIENT_SECRET', 'CHROME_REFRESH_TOKEN', 'CHROME_EXTENSION_ID', 'CHROME_PUBLISHER_ID'];
  const missing = need.filter((k) => !env[k]);
  if (missing.length) return report('Chrome', false, `not set: ${missing.join(', ')}`);
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.CHROME_CLIENT_ID, client_secret: env.CHROME_CLIENT_SECRET,
      refresh_token: env.CHROME_REFRESH_TOKEN, grant_type: 'refresh_token',
    }),
  });
  if (!tokenRes.ok) return report('Chrome', false, `Google refused the client ID, secret or refresh token (HTTP ${tokenRes.status}): ${await short(tokenRes)}`);
  const { access_token: token } = await tokenRes.json();
  const url = `https://chromewebstore.googleapis.com/v2/publishers/${env.CHROME_PUBLISHER_ID}/items/${env.CHROME_EXTENSION_ID}:fetchStatus`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) return report('Chrome', false, `signed in, but reading the item failed (HTTP ${res.status}; check CHROME_PUBLISHER_ID and CHROME_EXTENSION_ID): ${await short(res)}`);
  const body = await res.json();
  const facts = Object.entries(body).filter(([k, v]) => typeof v !== 'object' && !['name', 'publicKey'].includes(k)).map(([k, v]) => `${k}=${v}`).join(', ');
  report('Chrome', true, `signed in and can read the item${facts ? ` (${facts})` : ''}`);
  // The item's revisions (published, submitted, draft) as Chrome reports them, without the key
  const { publicKey, name, ...status } = body;
  console.log(`  Chrome status: ${JSON.stringify(status)}`);
}

async function firefox() {
  const missing = ['AMO_JWT_ISSUER', 'AMO_JWT_SECRET'].filter((k) => !env[k]);
  if (missing.length) return report('Firefox', false, `not set: ${missing.join(', ')}`);
  const id = encodeURIComponent(env.AMO_ADDON_ID || 'ibid@ibid.tools');
  const res = await fetch(`https://addons.mozilla.org/api/v5/addons/addon/${id}/versions/?filter=all_with_unlisted`, {
    headers: { Authorization: `JWT ${amoToken(env.AMO_JWT_ISSUER, env.AMO_JWT_SECRET)}` },
  });
  if (!res.ok) return report('Firefox', false, `AMO refused (HTTP ${res.status}; 401 = wrong key or secret, 403 = not an author of this add-on): ${await short(res)}`);
  const body = await res.json();
  const versions = (body.results || []).map((v) => `${v.version}${v.file?.status ? ` ${v.file.status}` : ''}`).join(', ');
  report('Firefox', true, `signed in as an author; versions: ${versions || 'none'}`);
}

async function edge() {
  const missing = ['EDGE_PRODUCT_ID', 'EDGE_CLIENT_ID', 'EDGE_API_KEY'].filter((k) => !env[k]);
  if (missing.length) return report('Edge', false, `not set: ${missing.join(', ')}`);
  const url = `https://api.addons.microsoftedge.microsoft.com/v1/products/${env.EDGE_PRODUCT_ID}/submissions/draft/package/operations/00000000-0000-0000-0000-000000000000`;
  const res = await fetch(url, { headers: { Authorization: `ApiKey ${env.EDGE_API_KEY}`, 'X-ClientID': env.EDGE_CLIENT_ID } });
  if (res.status === 401 || res.status === 403) return report('Edge', false, `Edge refused the client ID or API key (HTTP ${res.status}): ${await short(res)}`);
  // An operation that doesn't exist: anything but a refusal means the key was accepted
  report('Edge', true, `the client ID and API key were accepted (HTTP ${res.status} for a made-up operation, as expected)`);
}

for (const check of [chrome, firefox, edge]) {
  try { await check(); } catch (err) { report(check.name, false, `request failed: ${err.message}`); }
}
process.exit(results.every(Boolean) ? 0 : 1);
