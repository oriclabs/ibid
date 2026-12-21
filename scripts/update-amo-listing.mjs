#!/usr/bin/env node
// Sets Ibid's Firefox Add-ons (AMO) listing from browser/dist/firefox/storelisting.txt:
// summary, description, homepage, support email, support site and tags. AMO is the one store
// whose API can edit a listing; Chrome and Edge listings are entered by hand.
//
//   node scripts/update-amo-listing.mjs --dry-run   show what would change (no credentials)
//   AMO_JWT_ISSUER=... AMO_JWT_SECRET=... node scripts/update-amo-listing.mjs
//
// The listing must pass the keyword check (check-listing.mjs) or nothing is sent. Name,
// categories, screenshots and the add-on ID are left as they are.
// API: https://mozilla.github.io/addons-server/topics/api/addons.html (Edit) and auth.html.
import { createHmac, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { readListing, readManifest, listingProblems } from './listing.mjs';

const API = 'https://addons.mozilla.org/api/v5/addons/addon';
const LOCALE = 'en-US';
// AMO accepts only its own tags: https://addons.mozilla.org/api/v5/addons/tags/
const AMO_TAGS = new Set(['ad blocker', 'anti malware', 'anti tracker', 'antivirus', 'chat', 'container',
  'content blocker', 'coupon', 'dark mode', 'download', 'image search', 'password manager', 'privacy',
  'scholar', 'search', 'security', 'shopping', 'social media', 'streaming', 'translate', 'user scripts',
  'video converter', 'video downloader', 'vpn', 'wayback machine', 'word counter']);

/** A JWT for one request, as AMO wants it: HS256, issued now, valid 60 s (AMO allows 300). */
export function amoToken(issuer, secret, now = Math.floor(Date.now() / 1000)) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ iss: issuer, jti: randomUUID(), iat: now, exp: now + 60 })}`;
  return `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
}

/** The changes to send, in three requests, so a refused link or tag doesn't stop the text. */
export function listingRequests(listing) {
  const t = (value) => ({ [LOCALE]: value });
  const text = { summary: t(listing.summary), description: t(listing.description) };
  if (listing.supportEmail) text.support_email = t(listing.supportEmail);
  const links = {};
  if (listing.homepage) links.homepage = t(listing.homepage);
  if (listing.supportUrl) links.support_url = t(listing.supportUrl);
  const unknown = listing.tags.filter((tag) => !AMO_TAGS.has(tag));
  if (unknown.length) throw new Error(`AMO has no tag ${unknown.map((u) => `"${u}"`).join(', ')}; see ${API.replace('/addon', '/tags/')}`);
  return [
    { what: 'summary, description and support email', body: text },
    ...(Object.keys(links).length ? [{ what: 'homepage and support site', body: links }] : []),
    ...(listing.tags.length ? [{ what: 'tags', body: { tags: listing.tags } }] : []),
  ];
}

const plain = (s) => String(s ?? '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\r\n/g, '\n').trim();

/** Which fields of the live listing differ from these requests. */
export function differences(live, requests) {
  const now = (key) => {
    const v = live?.[key];
    if (key === 'tags') return JSON.stringify(v ?? []);
    if (v && typeof v === 'object' && v.url) return plain(v.url[LOCALE]);
    return plain(v?.[LOCALE]);
  };
  const changed = [];
  for (const { body } of requests) {
    for (const [key, value] of Object.entries(body)) {
      const wanted = key === 'tags' ? JSON.stringify(value) : plain(value[LOCALE]);
      if (now(key) !== wanted) changed.push(key);
    }
  }
  return changed;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const listing = readListing('firefox');
  const problems = listingProblems('firefox', listing);
  if (problems.length) {
    console.error('The Firefox listing breaks the store rules, so nothing was sent:');
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  const guid = readManifest('firefox').browser_specific_settings?.gecko?.id;
  if (!guid) throw new Error('No add-on ID in browser/firefox/manifest.json');
  const url = `${API}/${encodeURIComponent(guid)}/`;
  const requests = listingRequests(listing);

  const liveRes = await fetch(`${url}?lang=${LOCALE}`);
  const live = liveRes.ok ? await liveRes.json() : null;
  const changed = live ? differences(live, requests) : null;
  console.log(live ? `Live listing: version ${live.current_version?.version}; to change: ${changed.join(', ') || 'nothing'}`
    : `Could not read the live listing (HTTP ${liveRes.status}); sending everything.`);
  if (dryRun) {
    for (const r of requests) console.log(`\nPATCH ${url}  (${r.what})\n${JSON.stringify(r.body, null, 2)}`);
    return;
  }
  if (changed && changed.length === 0) { console.log('The listing is already up to date.'); return; }

  const { AMO_JWT_ISSUER: issuer, AMO_JWT_SECRET: secret } = process.env;
  if (!issuer || !secret) throw new Error('AMO_JWT_ISSUER and AMO_JWT_SECRET are not set');
  let failures = 0;
  for (const r of requests) {
    if (changed && !Object.keys(r.body).some((k) => changed.includes(k))) continue;
    const res = await fetch(url, {
      method: 'PATCH',
      headers: { Authorization: `JWT ${amoToken(issuer, secret)}`, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(r.body),
    });
    if (res.ok) {
      console.log(`Updated ${r.what}.`);
    } else {
      failures++;
      console.error(`AMO refused the ${r.what} (HTTP ${res.status}): ${(await res.text()).slice(0, 500)}`);
    }
  }
  if (failures) process.exit(1);
  console.log(`Done: https://addons.mozilla.org/firefox/addon/${live?.slug || encodeURIComponent(guid)}/`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err.message || err); process.exit(1); });
}
