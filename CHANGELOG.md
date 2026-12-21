# Changelog

Each release's section becomes its notes on GitHub. The release workflow
(`.github/workflows/release.yml`) will not publish a version without one.

## 0.2.0

### Your library is safer
- Saved citations survive upgrades and recover automatically from the extension's own backups if they ever go missing.
- Clear All Data keeps a backup first. Deleting the backups is a separate button in Settings.
- Changes from the popup and the side panel no longer overwrite each other.
- Delete, edit, star, merge and Update only ever change the citation you picked, even if another Ibid window changed your library meanwhile.
- Two papers with different DOIs are never treated as one, whether you save, import or merge duplicates. Another chapter of a saved book is no longer taken for it.
- A change that keeps a backup first stops, and says so, if the backup can't be saved.

### Better citations
- Dates: seasons, "circa" and free text are kept, and impossible days or months are dropped instead of printed.
- Pages with structured data (JSON-LD) give better titles, authors and journal details.
- DOIs resolve through doi.org first, so more papers get full details.
- Duplicate detection copes with accents and punctuation, and no longer mixes up chapters of the same book.
- Styles that have no reference-list entry now say so instead of copying nothing.
- BibTeX, RIS, CSV, EndNote XML and PubMed files import more faithfully, and malformed files no longer stop the import.
- PDFs are downloaded once, and their embedded title, authors and DOI are read more reliably.

### Easier to use
- Keyboard shortcuts: Alt+Shift+C cites the page and Alt+Shift+L opens the library. Change them from Settings.
- Type "cite" in the address bar to search your library or cite a DOI, ISBN or URL.
- Tags can be renamed, recoloured and deleted.
- Library search ignores accents and finds editors and publishers.
- Library rows show the type, the full date for web pages, and the project.
- Settings has a Theme choice, and "Look up details automatically" can be turned off.

### Accessibility
- Every control has a name for screen readers. Dialogs and menus close with Escape and keep keyboard focus inside.
- Text is at least 11 px and meets WCAG AA contrast in light and dark themes.
- Animations stop when your system asks for reduced motion.

### Website
- The website moved to https://ibid.oriclabs.com. ibid.tools redirects there.

## 0.1.0

- First release on Chrome, Edge, Firefox and Brave.
