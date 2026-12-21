// A library shaped like the ones v0.1.0 (the release in the stores) saved, including the
// odd shapes real libraries contain. Shared by the data-safety and upgrade tests.
const LEGACY_LIBRARY = {
  citations: [
    {
      id: 'uuid-article', type: 'article-journal', title: 'A Saved Journal Article',
      author: [{ family: 'Smith', given: 'Jane' }], issued: { 'date-parts': [[2021, 3]] },
      'container-title': 'Journal of Tests', volume: '4', issue: '2', page: '10-20',
      DOI: '10.1000/saved', URL: 'https://publisher.example/article', _dateAdded: '2026-01-01T00:00:00.000Z',
      _tags: ['keep'], _notes: 'my private notes', _quotes: [{ text: 'a saved quote', timestamp: 1 }],
      _starred: true, _projectIds: ['proj-1'], unknownFutureField: { nested: true },
    },
    // Older saves could store an ISBN in the URL field
    { id: 'uuid-book', type: 'book', title: 'A Saved Book With An Isbn', author: [{ family: 'Doe' }], URL: '978-0-306-40615-7', _sourceUrl: 'https://shop.example/book', _dateAdded: '2026-01-02T00:00:00.000Z', _projectIds: ['default'] },
    // Imports could keep the same key twice
    { id: 'smith2020', type: 'book', title: 'First Entry With This Key', _projectIds: ['default'] },
    { id: 'smith2020', type: 'book', title: 'Second Entry With This Key', _projectIds: ['default'] },
    // Standard CSL-JSON type spelling and a page title containing markup
    { id: 'uuid-film', type: 'motion_picture', title: 'A <img src=x onerror="window.__pwned=1"> Film', _projectIds: ['default'] },
    // Sparse entries must not break anything
    { id: 'uuid-empty' },
  ],
  projects: [{ id: 'proj-1', name: 'Thesis <b>2026</b>', defaultStyle: 'apa7' }],
  tags: [{ id: 't1', name: 'keep', color: '#ff0000' }],
  defaultStyle: 'mla8',
  defaultLocale: 'fr-FR',
  floatButtonEnabled: true,
  autoAddToProject: true,
  theme: 'dark',
  recentStyles: ['apa', 'nature'],
  customStyles: [{ id: 'c1', name: 'My Style', template: '{author}' }],
  csl_cache_some_style: '<style/>',
};

module.exports = { LEGACY_LIBRARY };
