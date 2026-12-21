#!/usr/bin/env node
// Generates Firefox-compatible manifest.json from Chrome manifest.
// Usage: node scripts/build-firefox-manifest.js
//
// Key differences handled:
// 1. background.service_worker → background.scripts (Firefox MV3 uses event pages)
// 2. optional_host_permissions → optional_permissions (Firefox uses unified optional_permissions)
// 3. side_panel → sidebar_action (Firefox equivalent)
// 4. Remove sidePanel permission (Firefox doesn't have it)
// 5. Add browser_specific_settings for Firefox addon ID
// 6. content_security_policy format differs slightly

const fs = require('fs');
const path = require('path');

const chromeManifest = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../browser/chrome/manifest.json'), 'utf-8')
);

const firefoxManifest = JSON.parse(JSON.stringify(chromeManifest)); // deep clone

// 1. Background: service_worker → scripts
if (firefoxManifest.background?.service_worker) {
  firefoxManifest.background = {
    scripts: [firefoxManifest.background.service_worker],
    type: firefoxManifest.background.type || 'module',
  };
}

// 2. Host permissions for Firefox
// A Firefox background script can read a cross-origin response when the server allows it
// (Access-Control-Allow-Origin) or when the host is in host_permissions; Chrome's service
// worker needs the server to allow it. These hosts are listed so Firefox can read them either
// way; NCBI's citation exporter (api.ncbi) sends no CORS header, so only Firefox can use it.
// NCBI E-utilities (eutils.ncbi) does send one and needs no entry. Adding a required host here
// makes Firefox hold the update until each user approves it, so don't add hosts lightly.
// Essential API hosts go in host_permissions (required), scholarly ones in optional_permissions.
firefoxManifest.host_permissions = [
  'https://api.crossref.org/*',
  'https://api.openalex.org/*',
  'https://openlibrary.org/*',
  'https://www.googleapis.com/*',
  'https://api.ncbi.nlm.nih.gov/*',
  'https://raw.githubusercontent.com/*',
];

// Scholarly APIs that need optional permissions (same as Chrome)
if (firefoxManifest.optional_host_permissions) {
  firefoxManifest.optional_permissions = [
    ...(firefoxManifest.optional_permissions || []),
    ...firefoxManifest.optional_host_permissions,
  ];
  delete firefoxManifest.optional_host_permissions;
}

// 3. side_panel → sidebar_action
if (firefoxManifest.side_panel) {
  firefoxManifest.sidebar_action = {
    default_panel: firefoxManifest.side_panel.default_path,
    default_title: 'Ibid — Library',
    default_icon: firefoxManifest.icons?.['32'] || firefoxManifest.icons?.['16'],
  };
  delete firefoxManifest.side_panel;
}

// 4. Remove Chrome-only permissions. unlimitedStorage stays off on Firefox: a release that adds
// a permission is held back until each user approves it, and Firefox's storage.local has no
// quota for it to lift.
firefoxManifest.permissions = (firefoxManifest.permissions || []).filter(
  p => !['sidePanel', 'unlimitedStorage'].includes(p)
);

// 4b. Firefox: declare content scripts in manifest (programmatic injection unreliable)
firefoxManifest.content_scripts = [
  {
    matches: ['<all_urls>'],
    js: ['shared/identifiers.js', 'content/extractor.js'],
    run_at: 'document_idle',
  },
];

// 5. Add Firefox addon ID
firefoxManifest.browser_specific_settings = {
  gecko: {
    id: 'ibid@ibid.tools',
    // 115 is the oldest Firefox ESR, the oldest version this is tested on. Users on older
    // versions keep the version they have (and their library); they just don't update.
    strict_min_version: '115.0',
    data_collection_permissions: {
      required: ['none'],
      description: "Nothing is ever sent to Ibid's developer: there are no servers, accounts or analytics, your library stays in your browser and citations are formatted there. To look up a source you cite, Ibid sends only its identifier (DOI, ISBN, PMID or arXiv ID), title or address to public scholarly services; downloading a style sends its file name. Details: https://ibid.oriclabs.com/privacy",
    },
  },
};

// 6. Content security policy — Firefox MV3 uses same object format as Chrome
// No changes needed

// 7. web_accessible_resources — Firefox MV3 uses same format as Chrome
// (no changes needed)

// 8. Commands — the side panel command becomes Firefox's built-in _execute_sidebar_action,
// which opens the sidebar itself
for (const name of ['open-side-panel', '_execute_side_panel']) {
  if (firefoxManifest.commands?.[name]) {
    firefoxManifest.commands['_execute_sidebar_action'] = firefoxManifest.commands[name];
    delete firefoxManifest.commands[name];
  }
}

// Output
const outDir = path.resolve(__dirname, '../browser/firefox');
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

const outPath = path.join(outDir, 'manifest.json');
fs.writeFileSync(outPath, JSON.stringify(firefoxManifest, null, 2) + '\n');

console.log(`Firefox manifest written to: ${outPath}`);
console.log('\nKey changes from Chrome manifest:');
console.log('  - background.service_worker → background.scripts');
console.log('  - optional_host_permissions → optional_permissions');
console.log('  - side_panel → sidebar_action');
console.log('  - Removed sidePanel permission');
console.log('  - Added browser_specific_settings.gecko');
console.log('  - _execute_side_panel → _execute_sidebar_action');
console.log('\nTo build Firefox extension:');
console.log('  1. Copy browser/chrome/* to browser/firefox/');
console.log('  2. Replace manifest.json with browser/firefox/manifest.json');
console.log('  3. Package as .xpi');
