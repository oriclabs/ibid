# Ibid — Privacy-First Citation Manager

<p align="center">
  <img src="browser/shared/icons/icon-128.png" alt="Ibid" width="80" height="80" style="border-radius: 16px;">
</p>

<p align="center">
  <strong>One-click citations. 68 styles. Zero data collection.</strong><br>
  A browser extension that gets citations right — built with Rust/WASM, Tailwind CSS, and Vanilla JS.
</p>

<p align="center">
  <a href="https://ibid.oriclabs.com">Website</a> ·
  <a href="https://ibid.oriclabs.com/privacy">Privacy Policy</a> ·
  <a href="#installation">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="#development">Development</a>
</p>

---

## Why Ibid?

Every existing citation extension has the same problems:
- **Wrong citations** — authors missing, dates wrong, formats broken
- **Privacy abuse** — some hijack your bandwidth for scraping networks
- **Paywalls** — basic features locked behind subscriptions
- **Abandoned** — bought out and shut down (RefMe → CiteThisForMe)

Ibid fixes all of these. All processing happens locally in your browser via Rust/WebAssembly. No telemetry. No accounts. No ads. Free forever.

## Features

### Core
- **One-click cite** any webpage — metadata auto-extracted from structured data (JSON-LD, Highwire Press, Dublin Core, OpenGraph)
- **68 citation styles** bundled offline — APA (6th, 7th), MLA (8th, 9th), Chicago (16th, 17th), Harvard, IEEE, Vancouver, Nature, Science, Lancet, OSCOLA, Bluebook, and more; any other style from the CSL repository can be downloaded
- **Smart auto-enhance** — paste a DOI, ISBN, PMID, or arXiv ID and Ibid resolves full metadata via CrossRef, Open Library, NCBI, or arXiv
- **15 site-specific extractors** — Google Scholar, PubMed, arXiv, ResearchGate, Scopus, SSRN, JSTOR, IEEE Xplore, ScienceDirect, Springer, Wiley, and more
- **NER-based fallback** — detects author names and dates from page text when structured metadata is missing

### Citation Formatting
- **Official CSL style files**, rendered by a CSL processor ([hayagriva](https://github.com/typst/hayagriva)) compiled to WebAssembly, so each style's own rules for names, dates, pages and sorting apply
- **Parenthetical and narrative** in-text citations (toggle with P/N)
- **Per-project styles** — each project can use a different citation style
- **Source type validation** — warns if selected type doesn't match metadata, suggests corrections

### Library Management
- **Side panel** — manage your library without leaving the page
- **Projects/folders** — organize citations by assignment, paper, or course
- **Tags** — color-coded tags with filtering
- **Star, notes, quotes** — annotate and mark favorites
- **Sort & filter** — by date, author, title, year, type, project, tag, starred
- **Bulk operations** — select multiple, star/unstar/delete in batch
- **Automatic backups** — the last five versions of your library are kept before deletes, merges, restores and updates, and can be put back from Settings
- **Duplicate detection** — on add and import, with merge UI
- **Search** — full-text across all fields

### Import & Export
- **Import 7 formats**: BibTeX, RIS, CSL-JSON, EndNote XML, MEDLINE/NBIB, CSV, TSV
- **Export 10 formats**: BibTeX, RIS, CSL-JSON, CSV, TSV, YAML, Word XML, and a formatted bibliography as text, HTML or Markdown in any style
- **Auto-detect format** — paste any text and Ibid figures out the format
- **Selective import** — preview entries with checkboxes before importing
- **Migration wizard** — guided import from Zotero, Mendeley, EndNote
- **JS fallback** — BibTeX, RIS and CSL-JSON import and export, and CSV export, still work if WASM fails to load

### Other
- **Omnibox** — type `cite` in the address bar to search or resolve identifiers
- **Context menu** — right-click to cite pages or links, look up a selected DOI/ISBN, or import selected DOIs
- **Keyboard shortcuts** — `Alt+Shift+C` to cite, `Alt+Shift+L` for the library side panel, `Enter` to copy (shortcuts can be changed in the browser's extension shortcuts page)
- **Citation count badge** — saffron badge on the icon shows your library size
- **Dark mode** — follows system or manual toggle (Light/System/Dark)
- **First-run onboarding** — welcome page with getting started guide
- **Embedded help** — full documentation with sidebar navigation
- **Custom dialogs** — non-blocking confirm/alert (no browser-blocking popups)
- **Backup/restore** — export and import your entire library as JSON; a damaged backup file is rejected without touching your library
- **PDF detection** — extracts metadata from PDF pages viewed in browser (experimental — results vary by PDF; some extract perfectly, others may give partial or unexpected results due to inconsistent metadata across publishers)

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Core engine | Rust → WebAssembly (parsers, serializers) |
| UI | Vanilla JS + Tailwind CSS (no frameworks) |
| Extension | Chrome Manifest V3 (service worker, side panel, content scripts) |
| Storage | chrome.storage.local (citations and settings) |
| Build | wasm-pack, Tailwind CLI, Node.js scripts |

## Installation

### Browser Stores

- **Chrome / Brave**: [Chrome Web Store](https://chromewebstore.google.com/detail/ldfpipkkpgknnfidnnflpdcdkjbjlbch)
- **Edge**: [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/ibid-%E2%80%94-citation-manager/hiocfefpndjnicfcchahjdighckanhmj)
- **Firefox**: [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/ibid-citation-manager/)

### From Source (Developer Mode)

```bash
# Clone
git clone https://github.com/oriclabs/ibid.git
cd ibid

# Install dependencies
npm install

# Build WASM (requires Rust + wasm-pack)
npm run wasm:build

# Build CSS
npm run css:build

# Build Chrome extension
node scripts/build-chrome.js

# Load in Chrome:
# 1. Go to chrome://extensions/
# 2. Enable Developer Mode
# 3. Click "Load unpacked"
# 4. Select the browser/dist/chrome-unpacked/ directory
```

### Prerequisites

- [Node.js](https://nodejs.org/) 18+
- [Rust](https://rustup.rs/) (stable)
- [wasm-pack](https://rustwasm.github.io/wasm-pack/installer/)

## Development

### Project Structure

```
ibid/
├── crates/ibid-core/          # Rust/WASM citation engine
│   ├── src/
│   │   ├── csl/               # CSL parser, locale, renderer
│   │   ├── parsers/           # BibTeX, RIS, EndNote XML, MEDLINE, CSV
│   │   ├── serializers/       # BibTeX, RIS, CSV, Word XML, YAML
│   │   ├── types.rs           # CSL-JSON data model
│   │   └── wasm_api.rs        # WASM bindings
│   └── tests/                 # Rust tests
├── browser/
│   ├── chrome/                # Chrome extension source
│   │   ├── background/        # Service worker, resolver, DB, fallback parsers
│   │   ├── content/           # Metadata extractor, PDF extractor
│   │   ├── popup/             # Citation popup UI
│   │   ├── sidepanel/         # Library management panel
│   │   ├── options/           # Settings, style editor
│   │   ├── help/              # Embedded documentation
│   │   ├── onboarding/        # First-run welcome page
│   │   ├── shared/            # Dialog, toast components
│   │   ├── styles/csl/        # Bundled CSL style files
│   │   └── icons/             # Extension icons (16-128px)
│   ├── shared/                # Shared assets (CSS, icons, WASM)
│   ├── edge/                  # Edge store listing
│   └── dist/                  # Built extension (gitignored)
├── website/                   # ibid.oriclabs.com (Astro), see website/DEPLOY.md
├── tests/
│   ├── extension/             # JS unit tests
│   ├── e2e/                   # Playwright tests that drive the real extension
│   └── real-world/            # Style output and live-URL tests
└── scripts/                   # Build, icon gen, CSL fetch scripts
```

### Commands

```bash
# Run all tests (Rust + JS + Styles)
npm test

# Run with real-world URL tests (needs network)
npm run test:all

# Individual test suites
npm run test:rust      # Rust tests
npm run test:js        # JS unit tests
npm run test:styles    # Style formatting tests
npm run test:urls      # Real-world URL tests (needs network)
npm run test:e2e       # Drives the real extension in Chromium (Playwright)
npm run test:contrast  # WCAG AA contrast of every extension view, light and dark

# Build
npm run wasm:build     # Compile Rust to WASM
npm run css:build      # Build Tailwind CSS
npm run chrome:build   # Full build (WASM + CSS + dist)

# Development
npm run css:watch      # Watch Tailwind CSS changes
```

### Test Suite

- **Rust** (`crates/ibid-core/tests`): parsers, serializers and export escaping, bibliography rendering in the bundled styles, and inputs that must never crash the engine
- **JS unit** (`tests/extension`): library changes, automatic backups, backup validation, duplicate matching, PubMed mapping, formatted export files
- **End-to-end** (`tests/e2e`): a real upgrade from the v0.1.0 store release with a saved library, saving from two pages at once, delete/merge/restore flows, dialogs, export and copy
- **Contrast** (`scripts/check-contrast.cjs`): every popup, side panel, settings and help state in light and dark mode
- **Release** (`tests/release.test.mjs`): matching versions, the Firefox add-on ID, release notes, the Edge upload, and what the Publish workflow decides to publish (`scripts/release-plan.sh`)

Store screenshots and the help page's images come from a live article page, so the test runs never make them. `npm run screenshots` makes both; check the images before committing them.

### Releasing

1. Raise the version in `package.json`, `browser/chrome/manifest.json` and `browser/firefox/manifest.json`.
2. Add a `## <version>` section to `CHANGELOG.md`.
3. Open a pull request from `next` to `main` and merge it.

The Publish workflow (`.github/workflows/release.yml`) then builds and tests, publishes a GitHub release with the Chrome, Edge and Firefox zips, and submits them to the Chrome Web Store (which also serves Brave), Edge Add-ons and Firefox Add-ons. The website publishes itself whenever `main` changes `website/`.

To publish only some targets, run Publish by hand (Actions → Publish → Run workflow on `main`) and tick any of Website, Chrome, Edge and Firefox, or from a terminal:

```bash
gh workflow run release.yml                                          # everything
gh workflow run release.yml -f website=false -f firefox=false        # Chrome and Edge
gh workflow run release.yml -f chrome=false -f edge=false -f firefox=false   # website only
```

Each target runs as its own job, so one failing doesn't stop the others, and "Re-run failed jobs" retries just that one. The workflow's header lists the secrets and variables each target needs. `npm run package` builds the same zips locally in `browser/dist/`.

## Privacy

Ibid is designed with privacy as a core principle:

- **Zero telemetry** — no analytics, tracking, or usage data
- **Local processing** — all citation formatting runs in Rust/WASM in your browser
- **No bandwidth abuse** — unlike some competitors, Ibid never uses your connection for scraping
- **Minimal permissions** — `activeTab`, `scripting`, `storage`, `contextMenus`, plus `sidePanel` and `unlimitedStorage` on Chrome and Edge; scholarly lookups (arXiv, Semantic Scholar, Wikipedia, doi.org) only after you allow them in Settings
- **No account required** — everything works without signing in
- **Network requests** — only when you open Ibid on a page or click Enhance. See the [privacy policy](https://ibid.oriclabs.com/privacy) for exactly what is sent to which service

Full privacy policy: [ibid.oriclabs.com/privacy](https://ibid.oriclabs.com/privacy)

## Supported Citation Styles

68 styles bundled offline, including:

**By edition:** APA 7th, APA 6th, MLA 9th, MLA 8th, Chicago 17th, Chicago 16th

**By field:**
- Psychology: APA, APA-CV
- Humanities: MLA, Chicago, SBL
- Medicine: Vancouver (NLM), AMA, Lancet, NEJM
- Science: Nature, Science, Cell, Annual Reviews
- Engineering: IEEE, ASCE, ASME
- Chemistry: ACS, RSC, Angewandte Chemie
- Computer Science: ACM, Springer LNCS
- Law: OSCOLA, Bluebook, McGill
- Social Science: ASA, APSA, SAGE
- Regional: ABNT (Brazil), GOST (Russia), DIN 1505 (Germany), ISO 690, SIST02 (Japan)
- Publishers: Springer, Elsevier, T&F, Wiley, Cambridge UP, Frontiers, MDPI, Copernicus

## Roadmap

- [x] Phase 1 — Core extension (cite, import/export, library)
- [x] Phase 2 — Additional formats, tags, duplicates
- [x] Phase 3 — Omnibox, annotations, toast notifications
- [x] Phase 4 — Enhanced extraction, custom style editor, PDF support
- [ ] Phase 5 — Google Docs add-on, collaborative bibliographies, citation graph
- [x] Firefox and Edge versions
- [ ] Safari version

## Contributing

Contributions welcome! Please open an issue first to discuss what you'd like to change.

### Branches

```
your branch --pull request--> next (staging) --pull request--> main (published)
```

- Start new work from `next` and open the pull request against `next`.
- `next` is the staging branch: each push builds the store zips (Actions → CI → Artifacts) and previews the website at https://next.ibid.pages.dev.
- `main` only takes pull requests from `next`, and nothing is pushed to it directly. Merging into `main` is a release (see [Releasing](#releasing)). Use a merge commit, not squash, so `next` and `main` keep the same history.

## License

[MIT](LICENSE) — free to use, modify, and distribute.

## Acknowledgments

- Citation styles from the [Citation Style Language](https://citationstyles.org/) project
- Identifier resolution via [CrossRef](https://www.crossref.org/), [Open Library](https://openlibrary.org/), [NCBI](https://www.ncbi.nlm.nih.gov/), and [arXiv](https://arxiv.org/)
- Built with [Rust](https://www.rust-lang.org/), [wasm-pack](https://rustwasm.github.io/wasm-pack/), and [Tailwind CSS](https://tailwindcss.com/)
