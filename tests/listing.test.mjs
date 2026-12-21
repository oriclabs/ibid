// The store listings and the Firefox listing upload (scripts/listing.mjs, update-amo-listing.mjs).
// Nothing here contacts a store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { STORES, readListing, readManifest, listingProblems, parseListing, repeatedWords } from '../scripts/listing.mjs';
import { amoToken, listingRequests, differences } from '../scripts/update-amo-listing.mjs';

test('every listing passes the keyword and length rules', () => {
  for (const store of STORES) {
    assert.deepEqual(listingProblems(store, readListing(store), store === 'chrome' ? readManifest('chrome') : null), [], store);
  }
});

test('a keyword used more than 5 times is caught, in any form', () => {
  assert.deepEqual(repeatedWords('Citation citations CITATION citation, citation. Citations!'), [['citation', 6]]);
  assert.deepEqual(repeatedWords('cite '.repeat(5)), []);
  // Addresses don't count as words
  assert.deepEqual(repeatedWords('https://doi.org/a https://doi.org/b https://doi.org/c https://doi.org/d https://doi.org/e https://doi.org/f'), []);
});

test('the description ends at its marker; without one there is none', () => {
  const listing = parseListing('Name: X\nSummary (250 chars max):\nShort.\n\nDescription:\n\nBody line\n\n[end of description]\nNot public');
  assert.equal(listing.summary, 'Short.');
  assert.equal(listing.description, 'Body line');
  assert.equal(parseListing('Description:\nBody, never ended').description, '');
  assert.match(listingProblems('firefox', parseListing('Summary:\nS\nDescription:\nno end'))[0], /no description/);
});

test('Chrome shows the manifest description as its summary, so they must agree', () => {
  const chrome = readListing('chrome');
  assert.equal(chrome.summary, readManifest('chrome').description);
  assert.equal(readManifest('firefox').description, readManifest('chrome').description);
});

test('the Firefox requests carry the listing, keep the add-on ID and use only AMO tags', () => {
  const listing = readListing('firefox');
  const requests = listingRequests(listing);
  assert.equal(requests[0].body.summary['en-US'], listing.summary);
  assert.equal(requests[0].body.description['en-US'], listing.description);
  assert.ok(!/\[end of description\]/.test(listing.description));
  assert.equal(requests[1].body.homepage['en-US'], 'https://ibid.oriclabs.com');
  assert.equal(requests[0].body.support_email['en-US'], 'support@oriclabs.com');
  assert.deepEqual(requests[2].body.tags, ['scholar', 'privacy']);
  assert.equal(readManifest('firefox').browser_specific_settings.gecko.id, 'ibid@ibid.tools');
  assert.throws(() => listingRequests({ ...listing, tags: ['citation'] }), /no tag "citation"/);
  // No name or categories: those stay as they are on AMO
  for (const r of requests) assert.ok(!('name' in r.body) && !('categories' in r.body));
});

test('only fields that differ from the live listing are changed', () => {
  const requests = listingRequests(readListing('firefox'));
  const live = {
    summary: { 'en-US': requests[0].body.summary['en-US'].replace('&', '&amp;') },
    description: { 'en-US': `${requests[0].body.description['en-US']}\r\n` },
    support_email: { 'en-US': 'support@oriclabs.com' },
    homepage: { url: { 'en-US': 'https://ibid.tools' }, outgoing: { 'en-US': 'https://outgoing.example/x' } },
    support_url: { url: { 'en-US': 'https://github.com/oriclabs/ibid/issues' } },
    tags: [],
  };
  assert.deepEqual(differences(live, requests), ['homepage', 'tags']);
});

test('the AMO token is an HS256 JWT valid for at most 5 minutes', () => {
  const token = amoToken('user:1:2', 'secret', 1000);
  const [head, body, sig] = token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'HS256', typ: 'JWT' });
  const claims = JSON.parse(Buffer.from(body, 'base64url'));
  assert.equal(claims.iss, 'user:1:2');
  assert.equal(claims.iat, 1000);
  assert.ok(claims.exp > claims.iat && claims.exp - claims.iat <= 300);
  assert.ok(claims.jti && claims.jti !== JSON.parse(Buffer.from(amoToken('user:1:2', 'secret', 1000).split('.')[1], 'base64url')).jti);
  assert.equal(sig, createHmac('sha256', 'secret').update(`${head}.${body}`).digest('base64url'));
});

test('the Firefox data note matches the privacy policy: nothing reaches us, lookups are named', () => {
  const note = readManifest('firefox').browser_specific_settings.gecko.data_collection_permissions.description;
  assert.doesNotMatch(note, /does not collect|no data/i);
  assert.match(note, /identifier/);
  assert.match(note, /https:\/\/ibid\.oriclabs\.com\/privacy/);
});
