// Test: shared citation helpers. These load the file the extension ships, not a copy.

const { describe, it, assertEqual, assert } = require('./test-runner');
const u = require('../../browser/chrome/shared/item-utils.js');

const deepCopy = (v) => JSON.parse(JSON.stringify(v));

describe('Escaping and URL safety', () => {
  it('escapes markup from page metadata', () => {
    assertEqual(u.escapeHtml('<img src=x onerror="a()">'), '&lt;img src=x onerror=&quot;a()&quot;&gt;');
  });
  it('handles numbers and missing values', () => {
    assertEqual(u.escapeHtml(2024), '2024');
    assertEqual(u.escapeHtml(undefined), '');
  });
  it('only accepts http(s) links', () => {
    assertEqual(u.safeHttpUrl('https://a.org/x'), 'https://a.org/x');
    assertEqual(u.safeHttpUrl('javascript:alert(1)'), '');
    assertEqual(u.safeHttpUrl('file:///etc/passwd'), '');
    assertEqual(u.safeHttpUrl('9780306406157'), '');
  });
  it('rejects unsafe tag colours', () => {
    assertEqual(u.safeColor('#ff0000'), '#ff0000');
    assertEqual(u.safeColor('red;background:url(x)'), '#a1a1aa');
  });
  it('keeps local and intranet addresses away from outside services', () => {
    assert(u.isPublicWebUrl('https://www.nature.com/articles/x?a=1'));
    for (const url of ['http://localhost:3000/a', 'http://intranet/page', 'https://wiki.corp/a',
      'http://192.168.1.5/a', 'http://10.0.0.1/a', 'http://172.16.0.1/a', 'http://127.0.0.1/a', 'file:///c:/a.pdf']) {
      assert(!u.isPublicWebUrl(url), `should not be public: ${url}`);
    }
  });
});

describe('Identifier handling', () => {
  it('checks ISBN checksums', () => {
    assert(u.isValidIsbn('978-0-306-40615-7'));
    assert(u.isValidIsbn('0306406152'));
    assert(!u.isValidIsbn('9780306406158'));
    assert(!u.isValidIsbn('1234567890'));
  });
  it('classifies the identifier field', () => {
    assertEqual(u.classifyIdentifier('').kind, 'none');
    assertEqual(u.classifyIdentifier('10.1038/nature12373').kind, 'doi');
    assertEqual(u.classifyIdentifier('10.1038/nature12373?x=1').value, '10.1038/nature12373');
    assertEqual(u.classifyIdentifier('978-0-306-40615-7').kind, 'isbn');
    assertEqual(u.classifyIdentifier('ISBN: 0306406152').value, '0306406152');
    assertEqual(u.classifyIdentifier('pmid:12345').kind, 'pmid');
    assertEqual(u.classifyIdentifier('arxiv:2301.12345').url, 'https://arxiv.org/abs/2301.12345');
    assertEqual(u.classifyIdentifier('https://a.org/x').kind, 'url');
    assertEqual(u.classifyIdentifier('https://doi.org/10.1000/abc').kind, 'doi');
  });
  it('does not mistake long numbers in links for ISBNs', () => {
    assertEqual(u.findIsbnInUrl('https://x.com/someone/status/1234567890123456789'), null);
    assertEqual(u.findIsbnInUrl('https://example.com/post/1234567890'), null);
    assertEqual(u.findIsbnInUrl('https://example.com/item/9780306406158'), null, 'bad checksum');
  });
  it('finds real ISBNs in links', () => {
    assertEqual(u.findIsbnInUrl('https://openlibrary.org/isbn/9780306406157'), '9780306406157');
    assertEqual(u.findIsbnInUrl('https://www.amazon.com/dp/0306406152'), '0306406152');
  });
});

describe('Reading saved items', () => {
  it('returns normal items untouched', () => {
    const item = { id: 'a', type: 'webpage', URL: 'https://a.org' };
    assert(u.toDisplayItem(item) === item);
  });
  it('corrects an ISBN saved as a URL without changing the saved item', () => {
    const saved = { id: 'a', type: 'book', URL: '978-0-306-40615-7' };
    const before = deepCopy(saved);
    const shown = u.toDisplayItem(saved);
    assertEqual(shown.ISBN, '978-0-306-40615-7');
    assertEqual(shown.URL, undefined);
    assertEqual(JSON.stringify(saved), JSON.stringify(before));
  });
  it('accepts standard CSL type spellings without changing the saved item', () => {
    const saved = { id: 'a', type: 'motion_picture' };
    assertEqual(u.toDisplayItem(saved).type, 'motion-picture');
    assertEqual(saved.type, 'motion_picture');
  });
  it('picks a safe link to visit', () => {
    assertEqual(u.visitUrl({ URL: 'https://a.org' }), 'https://a.org');
    assertEqual(u.visitUrl({ URL: 'javascript:alert(1)', DOI: '10.1/x' }), 'https://doi.org/10.1/x');
    assertEqual(u.visitUrl({ URL: '9780306406157', _sourceUrl: 'https://shop.org/b' }), 'https://shop.org/b');
    assertEqual(u.visitUrl({ URL: 'javascript:alert(1)' }), '');
  });
  it('matches a new ISBN against one saved as a URL', () => {
    const library = [{ id: 'old', URL: '978-0-306-40615-7' }];
    assertEqual(u.findDuplicate({ ISBN: '9780306406157' }, library)?.id, 'old');
  });
  it('can ignore shared URLs when importing', () => {
    const library = [{ id: 'ch1', URL: 'https://book.org/x', title: 'Chapter One of the Book' }];
    const item = { URL: 'https://book.org/x', title: 'Chapter Two of the Book' };
    assertEqual(u.findDuplicate(item, library)?.id, 'ch1');
    assertEqual(u.findDuplicate(item, library, { matchUrl: false }), null);
  });
});

describe('Saving items', () => {
  it('keeps details the form has no field for', () => {
    const extras = u.pickExtras({
      ISBN: '9780306406157', ISSN: '1234-5678', abstract: 'Text', language: 'en', edition: '2',
      editor: [{ family: 'Ed' }], accessed: { 'date-parts': [[2026, 1, 2]] },
      _isPdf: true, title: 'Form field', URL: 'https://a.org',
    });
    assertEqual(extras.ISBN, '9780306406157');
    assertEqual(extras.abstract, 'Text');
    assertEqual(extras.editor[0].family, 'Ed');
    assertEqual(extras.accessed['date-parts'][0][2], 2);
    assertEqual(extras._isPdf, undefined);
    assertEqual(extras.title, undefined);
  });
  it('drops malformed extras that the engine would reject', () => {
    const extras = u.pickExtras({ ISBN: ['a'], editor: 'Someone', accessed: { 'date-parts': [['2026']] }, abstract: '  ' });
    assertEqual(JSON.stringify(extras), '{}');
  });

  const saved = () => ({
    id: 'keep-me', type: 'book', title: 'Old title', author: [{ family: 'Smith' }],
    publisher: 'Acme', ISBN: '9780306406157', abstract: 'Long abstract', URL: 'https://publisher.org/book',
    DOI: '10.1/x', _dateAdded: '2026-01-01', _tags: ['a'], _notes: 'my notes', _quotes: [{ text: 'q' }],
    _starred: true, _projectIds: ['p1'], custom: 'unknown field',
  });

  it('never loses fields when updating an entry', () => {
    const merged = u.mergeIntoExisting(saved(), { title: 'New title', type: 'book', author: [] }, { projectId: 'default', now: 'NOW' });
    assertEqual(merged.title, 'New title');
    assertEqual(merged.id, 'keep-me');
    assertEqual(merged.author[0].family, 'Smith', 'blank form field must not erase');
    assertEqual(merged.publisher, 'Acme');
    assertEqual(merged.ISBN, '9780306406157');
    assertEqual(merged.abstract, 'Long abstract');
    assertEqual(merged._notes, 'my notes');
    assertEqual(merged._quotes.length, 1);
    assertEqual(merged._starred, true);
    assertEqual(merged._dateAdded, '2026-01-01');
    assertEqual(merged.custom, 'unknown field');
    assertEqual(merged._dateModified, 'NOW');
  });
  it('merges tags and projects instead of replacing them', () => {
    const merged = u.mergeIntoExisting(saved(), { _tags: ['b'] }, { projectId: 'p2' });
    assertEqual(merged._tags.join(), 'a,b');
    assertEqual(merged._projectIds.join(), 'p1,p2');
  });
  it('keeps a landing page instead of a derived doi.org link', () => {
    const merged = u.mergeIntoExisting(saved(), { DOI: '10.1/x', URL: 'https://doi.org/10.1/x' }, {});
    assertEqual(merged.URL, 'https://publisher.org/book');
  });
  it('removes an identifier saved in the URL field when the user updates', () => {
    const merged = u.mergeIntoExisting({ id: 'a', URL: '9780306406157' }, { ISBN: '9780306406157' }, {});
    assertEqual(merged.ISBN, '9780306406157');
    assertEqual(merged.URL, undefined);
  });
  it('does not modify the saved entry it was given', () => {
    const entry = saved();
    const before = JSON.stringify(entry);
    u.mergeIntoExisting(entry, { title: 'New', _tags: ['z'] }, { projectId: 'p9' });
    assertEqual(JSON.stringify(entry), before);
  });
  it('gives imports a new ID only on a clash', () => {
    const taken = new Set(['smith2020']);
    let n = 0;
    const make = () => `new-${++n}`;
    assertEqual(u.uniqueId('jones2021', taken, make), 'jones2021');
    assertEqual(u.uniqueId('smith2020', taken, make), 'new-1');
    assertEqual(u.uniqueId('jones2021', taken, make), 'new-2');
    assertEqual(u.uniqueId(undefined, taken, make), 'new-3');
  });
  it('deletes only one entry when an old library has repeated IDs', () => {
    const list = [{ id: 'x', title: 'first' }, { id: 'x', title: 'second' }, { id: 'y' }];
    const after = u.removeFirstById(list, 'x');
    assertEqual(after.length, 2);
    assertEqual(after[0].title, 'second');
    assertEqual(list.length, 3);
    assertEqual(u.removeFirstById(list, 'missing').length, 3);
  });
});

describe('Restoring a backup', () => {
  it('accepts a real backup', () => {
    const check = u.validateBackup({ citations: [{ id: 'a' }], projects: [], theme: 'dark' });
    assert(check.ok);
    assertEqual(check.citationCount, 1);
  });
  it('accepts a settings-only backup', () => {
    const check = u.validateBackup({ theme: 'dark' });
    assert(check.ok);
    assertEqual(check.hasCitations, false);
  });
  it('rejects files that are not backups', () => {
    for (const data of [null, 5, 'text', [], {}, { foo: 1 }]) assert(!u.validateBackup(data).ok);
  });
  it('rejects damaged backups', () => {
    assert(!u.validateBackup({ citations: 'oops' }).ok);
    assert(!u.validateBackup({ citations: [1, null] }).ok);
    assert(!u.validateBackup({ projects: {} }).ok);
  });
});

describe('Style IDs', () => {
  it('maps saved legacy IDs to the style list', () => {
    assertEqual(u.canonicalStyleId('apa7'), 'apa');
    assertEqual(u.canonicalStyleId('mla9'), 'modern-language-association');
    assertEqual(u.canonicalStyleId('nature'), 'nature');
  });
  it('keeps MLA 8 separate from MLA 9', () => {
    assertEqual(u.canonicalStyleId('mla8'), 'mla8');
  });
});

describe('Pointing at one saved entry', () => {
  const lib = [{ id: 'smith2020', title: 'First' }, { id: 'x' }, { id: 'smith2020', title: 'Second' }, { id: 7, title: 'Numeric' }];
  it('tells entries with the same ID apart', () => {
    const refs = u.citationRefs(lib);
    assertEqual(refs[0], '0:smith2020');
    assertEqual(refs[2], '1:smith2020');
    assertEqual(u.indexOfRef(lib, refs[2]), 2);
    assertEqual(u.indexOfRef(lib, refs[0]), 0);
  });
  it('finds entries saved with a number as ID', () => {
    assertEqual(u.indexOfRef(lib, u.citationRefs(lib)[3]), 3);
  });
  it('returns -1 for an entry that is gone', () => {
    assertEqual(u.indexOfRef(lib, '2:smith2020'), -1);
    assertEqual(u.indexOfRef(lib, 'nonsense'), -1);
  });
  it('removes only the chosen positions', () => {
    const left = u.removeIndices(lib, [2]);
    assertEqual(left.length, 3);
    assertEqual(left[0].title, 'First');
  });
});

describe('Recognising a saved work in the popup', () => {
  const lib = [
    { id: 'blog', title: 'A blog post', URL: 'https://blog.example/post', _sourceUrl: 'https://blog.example/post' },
    { id: 'paper', DOI: '10.1/ABC', URL: 'https://journal.example/abc' },
  ];
  it('matches by DOI regardless of case', () => {
    assertEqual(u.findSavedMatch({ DOI: '10.1/abc' }, lib), 1);
  });
  it('matches a page by its address', () => {
    assertEqual(u.findSavedMatch({ _sourceUrl: 'https://blog.example/post' }, lib), 0);
  });
  it('does not treat a different paper cited on a saved page as that page', () => {
    assertEqual(u.findSavedMatch({ DOI: '10.9/other', _sourceUrl: 'https://blog.example/post' }, lib), -1);
  });
  it('the badge still recognises the page when identifiers do not conflict', () => {
    assertEqual(u.findSavedMatch({ DOI: '10.9/other', URL: 'https://blog.example/post' }, lib, { loose: true }), 0);
    assertEqual(u.findSavedMatch({ DOI: '10.9/other', URL: 'https://journal.example/abc' }, lib, { loose: true }), -1);
  });
  it('lists which details an update would change', () => {
    const before = { title: 'Old', author: [{ family: 'A' }], _tags: ['x'] };
    const after = { title: 'New', author: [{ family: 'A' }], _tags: ['y'] };
    const changes = u.describeChanges(before, after);
    assertEqual(changes.join(','), 'Title');
  });
});

describe('Editing a saved entry', () => {
  const saved = {
    id: 'w', type: 'motion_picture', title: 'Report on health',
    author: [{ literal: 'World Health Organization' }, { family: 'Doe', given: 'Jo', suffix: 'Jr.' }],
    issued: { 'date-parts': [[2020, 1, 1], [2020, 12, 31]] },
    DOI: '10.1/who', URL: 'https://who.example/report',
    _projectIds: ['p1', 'p2'], _tags: ['a'], _notes: 'n', extra: 'kept',
  };
  const open = () => u.editFormValues(saved);

  it('saving without changes changes nothing', () => {
    const { item, changed } = u.applyEditForm(saved, open(), open());
    assertEqual(changed.length, 0);
    assertEqual(JSON.stringify(item), JSON.stringify(saved));
  });
  it('editing the title leaves authors, URL, dates and projects alone', () => {
    const form = { ...open(), title: 'Report on world health' };
    const { item, changed } = u.applyEditForm(saved, open(), form, { now: 'T' });
    assertEqual(changed.join(','), 'title');
    assertEqual(item.title, 'Report on world health');
    assertEqual(JSON.stringify(item.author), JSON.stringify(saved.author));
    assertEqual(item.URL, saved.URL);
    assertEqual(JSON.stringify(item.issued), JSON.stringify(saved.issued));
    assertEqual(item._projectIds.join(','), 'p1,p2');
    assertEqual(item.type, 'motion_picture');
    assertEqual(item._dateModified, 'T');
  });
  it('adding an author keeps the existing names exactly', () => {
    const form = { ...open(), authors: `${open().authors}; Roe, Ann` };
    const { item } = u.applyEditForm(saved, open(), form);
    assertEqual(item.author.length, 3);
    assertEqual(item.author[0].literal, 'World Health Organization');
    assertEqual(item.author[1].suffix, 'Jr.');
    assertEqual(item.author[2].family, 'Roe');
  });
  it('braces keep an organisation name whole', () => {
    assertEqual(u.parseNameText('{Centers for Disease Control}').literal, 'Centers for Disease Control');
  });
  it('moving to another project keeps the other memberships', () => {
    const form = { ...open(), project: 'p3' };
    const { item } = u.applyEditForm(saved, open(), form);
    assertEqual(item._projectIds.join(','), 'p3,p2');
  });
  it('changing the DOI keeps the landing page', () => {
    const form = { ...open(), identifier: '10.1/who-2' };
    const { item } = u.applyEditForm(saved, open(), form);
    assertEqual(item.DOI, '10.1/who-2');
    assertEqual(item.URL, 'https://who.example/report');
  });
  it('an ISBN typed in the identifier field is saved as an ISBN', () => {
    const plain = { id: 'b', type: 'book', title: 'B' };
    const initial = u.editFormValues(plain);
    const { item } = u.applyEditForm(plain, initial, { ...initial, identifier: '978-0-306-40615-7' });
    assertEqual(item.ISBN, '978-0-306-40615-7');
    assertEqual(item.URL, undefined);
    assertEqual(item.DOI, undefined);
  });
  it('a free-text date keeps its year for formatting', () => {
    const plain = { id: 'b', title: 'B' };
    const initial = u.editFormValues(plain);
    const { item } = u.applyEditForm(plain, initial, { ...initial, date: 'Spring 2024' });
    assertEqual(item.issued['date-parts'][0][0], 2024);
    assertEqual(item.issued.raw, 'Spring 2024');
  });
  it('does not modify the saved entry it was given', () => {
    const copy = deepCopy(saved);
    u.applyEditForm(saved, open(), { ...open(), title: 'X', project: 'p9', authors: 'A, B' });
    assertEqual(JSON.stringify(saved), JSON.stringify(copy));
  });
  it('offers every source type the popup offers', () => {
    for (const t of ['dataset', 'patent', 'legislation', 'legal-case', 'article-magazine', 'motion-picture', 'broadcast']) {
      assert(u.SOURCE_TYPES.some(([v]) => v === t), `missing ${t}`);
    }
  });
});

describe('Merging duplicates', () => {
  const lib = () => [
    { id: 'bare', title: 'Paper', DOI: '10.1/x', _dateAdded: '2025-01-01', _projectIds: ['default'] },
    { id: 'other', title: 'Unrelated' },
    { id: 'rich', title: 'Paper', DOI: '10.1/x', author: [{ family: 'A' }], 'container-title': 'J', URL: 'https://j.example/x',
      _tags: ['t1'], _notes: 'my note', _quotes: [{ text: 'q1' }], _starred: true, _projectIds: ['p1'], _dateAdded: '2025-02-01' },
    { id: 'third', title: 'Paper', DOI: '10.1/x', page: '1-2', _tags: ['t2'], _notes: 'second note', _project: 'p2' },
  ];

  it('keeps the most complete entry and everything the user added to any copy', () => {
    const { citations, merged } = u.mergeDuplicates(lib(), [0, 2, 3], { now: 'T' });
    assertEqual(citations.length, 2);
    assertEqual(merged.id, 'rich');
    assertEqual(merged.page, '1-2');
    assertEqual(merged._tags.join(','), 't1,t2');
    assertEqual(merged._projectIds.join(','), 'p1,default,p2');
    assertEqual(merged._quotes.length, 1);
    assert(merged._notes.includes('my note') && merged._notes.includes('second note'));
    assertEqual(merged._starred, true);
    assertEqual(merged._dateAdded, '2025-01-01');
    assert(citations.some((c) => c.id === 'other'));
  });
  it('keeps exactly one entry when the copies share an ID', () => {
    const same = [{ id: 'k', title: 'A', DOI: '10.1/y' }, { id: 'k', title: 'A', DOI: '10.1/y', _notes: 'n' }];
    const { citations } = u.mergeDuplicates(same, [0, 1]);
    assertEqual(citations.length, 1);
    assertEqual(citations[0]._notes, 'n');
  });
  it('does not modify the library it was given', () => {
    const before = lib();
    const copy = deepCopy(before);
    u.mergeDuplicates(before, [0, 2, 3]);
    assertEqual(JSON.stringify(before), JSON.stringify(copy));
  });
  it('reports which entry a merge would keep', () => {
    assertEqual(u.mergeKeepIndex(lib(), [0, 2, 3]), 2);
  });
});

// A stand-in for chrome.storage.local, enough for the storage helpers
function fakeStorage(initial = {}) {
  let data = deepCopy(initial);
  return {
    data: () => deepCopy(data),
    local: {
      async get(keys) {
        const out = {};
        for (const k of [].concat(keys)) if (k in data) out[k] = deepCopy(data[k]);
        return out;
      },
      async set(values) { data = { ...data, ...deepCopy(values) }; },
    },
  };
}

async function withStorage(initial, fn) {
  const store = fakeStorage(initial);
  const previous = globalThis.chrome;
  globalThis.chrome = { storage: { local: store.local } };
  try { await fn(store); } finally { globalThis.chrome = previous; }
}

const asyncTests = [];
function itAsync(name, fn) { asyncTests.push([name, fn]); }

describe('Changing the library', () => {
  itAsync('applies a change to the latest saved library', () => withStorage({ citations: [{ id: 'a' }] }, async (store) => {
    const saved = await u.updateCitations((list) => [...list, { id: 'b' }]);
    assertEqual(saved.length, 2);
    assertEqual(store.data().citations.map((c) => c.id).join(','), 'a,b');
  }));
  itAsync('saves nothing when the change returns null', () => withStorage({ citations: [{ id: 'a' }] }, async (store) => {
    assertEqual(await u.updateCitations(() => null), null);
    assertEqual(store.data().citations.length, 1);
  }));
  itAsync('snapshots the library before a big change, keeping the last five', () => withStorage({
    citations: [{ id: 'a' }], projects: [{ id: 'p' }], tags: [],
  }, async (store) => {
    for (let i = 0; i < 7; i++) {
      await u.updateCitations((list) => [...list, { id: `n${i}` }], { snapshotReason: `step ${i}` });
    }
    const snaps = store.data().librarySnapshots;
    assertEqual(snaps.length, 5);
    assertEqual(snaps[0].reason, 'step 6');
    assertEqual(snaps[0].citations.length, 7); // the library as it was just before step 6
    assertEqual(snaps[0].projects[0].id, 'p');
  }));
  itAsync('does not snapshot an empty library', () => withStorage({ citations: [] }, async (store) => {
    await u.updateCitations((list) => [...list, { id: 'a' }], { snapshotReason: 'x' });
    assertEqual(store.data().librarySnapshots, undefined);
  }));
  itAsync('puts a snapshot back, keeping a copy of the current library first', () => withStorage({
    citations: [{ id: 'old' }], projects: [], tags: [],
  }, async (store) => {
    await u.updateCitations(() => [], { snapshotReason: 'Before deleting 1 citation' });
    const [snap] = await u.listSnapshots();
    await u.updateCitations((list) => [...list, { id: 'later' }]);
    await u.restoreSnapshot(snap.at);
    assertEqual(store.data().citations.map((c) => c.id).join(','), 'old');
    const after = await u.listSnapshots();
    assertEqual(after[0].reason, 'Before putting back an automatic backup');
    assertEqual(after[0].citations[0].id, 'later');
  }));
});

describe('Restoring a backup: entry shapes', () => {
  it('rejects entries the library could not display', () => {
    assert(!u.validateBackup({ citations: [{ id: 'a', title: { text: 'x' } }] }).ok);
    assert(!u.validateBackup({ citations: [{ id: 'a', author: 'Smith' }] }).ok);
    assert(!u.validateBackup({ citations: [{ id: 'a', _tags: 'x' }] }).ok);
    assert(!u.validateBackup({ citations: [{ id: 'a' }], projects: [null] }).ok);
    assert(!u.validateBackup({ citations: [{ id: 'a' }], tags: [null] }).ok);
  });
  it('accepts numbers as IDs and fields it does not know', () => {
    assert(u.validateBackup({ citations: [{ id: 7, title: 'T', futureField: { a: 1 } }], projects: [{ id: 'p', name: 'P' }], tags: [{ id: 't', name: 'x' }] }).ok);
  });
});

describe('Author names in forms', () => {
  it('shows organisations in braces so they read back whole', () => {
    const authors = [{ literal: 'World Health Organization' }, { family: 'Doe', given: 'Jo' }, { literal: 'UNESCO' }];
    const text = u.authorsToText(authors);
    assertEqual(text, '{World Health Organization}; Doe, Jo; UNESCO');
    const back = u.parseAuthorsText(text);
    assertEqual(JSON.stringify(back), JSON.stringify(authors));
  });
  it('keeps unchanged names exactly as found', () => {
    const known = [{ family: 'King', given: 'Martin Luther', suffix: 'Jr.' }];
    const back = u.parseAuthorsText(`${u.authorsToText(known)}; Roe, Ann`, known);
    assertEqual(back[0].suffix, 'Jr.');
    assertEqual(back[1].family, 'Roe');
  });
});


describe('Recovering a lost library', () => {
  const snap = { at: '2026-01-01T00:00:00.000Z', reason: 'When Ibid updated', citations: [{ id: 'a' }], projects: [{ id: 'p' }], tags: [] };
  itAsync('puts the latest copy back when the library key is missing', () => withStorage({ librarySnapshots: [snap], theme: 'dark' }, async (store) => {
    assertEqual(await u.recoverLibraryIfLost(), 'When Ibid updated');
    const d = store.data();
    assertEqual(d.citations[0].id, 'a');
    assertEqual(d.projects[0].id, 'p');
    assertEqual(d.theme, 'dark');
  }));
  itAsync('keeps a damaged library value instead of deleting it', () => withStorage({ citations: 'garbled', projects: [{ id: 'mine' }], librarySnapshots: [snap] }, async (store) => {
    await u.recoverLibraryIfLost();
    const d = store.data();
    assertEqual(d.libraryDamagedCopy, 'garbled');
    assertEqual(d.citations[0].id, 'a');
    assertEqual(d.projects[0].id, 'mine'); // valid current projects are kept
  }));
  itAsync('leaves an emptied library alone', () => withStorage({ citations: [], librarySnapshots: [snap] }, async (store) => {
    assertEqual(await u.recoverLibraryIfLost(), '');
    assertEqual(store.data().citations.length, 0);
  }));
  itAsync('does nothing without a copy', () => withStorage({}, async (store) => {
    assertEqual(await u.recoverLibraryIfLost(), '');
    assertEqual(store.data().citations, undefined);
  }));
});

describe('PubMed records (NCBI E-utilities)', () => {
  // Shapes copied from real esummary responses
  const watson = {
    uid: '13054692', title: 'Molecular structure of nucleic acids; a structure for deoxyribose nucleic acid.',
    authors: [{ name: 'WATSON JD', authtype: 'Author' }, { name: 'CRICK FH', authtype: 'Author' }],
    fulljournalname: 'Nature', source: 'Nature', volume: '171', issue: '4356', pages: '737-8',
    pubdate: '1953 Apr 25', issn: '0028-0836',
    articleids: [{ idtype: 'pubmed', value: '13054692' }, { idtype: 'doi', value: '10.1038/171737a0' }],
  };
  it('maps a record to a citation', () => {
    const c = u.pubmedSummaryToCsl(watson, '13054692');
    assertEqual(c.title, 'Molecular structure of nucleic acids; a structure for deoxyribose nucleic acid');
    assertEqual(JSON.stringify(c.author), JSON.stringify([{ family: 'Watson', given: 'J. D.' }, { family: 'Crick', given: 'F. H.' }]));
    assertEqual(c['container-title'], 'Nature');
    assertEqual(c.page, '737-738');
    assertEqual(JSON.stringify(c.issued), JSON.stringify({ 'date-parts': [[1953, 4, 25]] }));
    assertEqual(c.DOI, '10.1038/171737a0');
    assertEqual(c.PMID, '13054692');
  });
  it('handles particles, suffixes, group authors and partial dates', () => {
    assertEqual(JSON.stringify(u.pubmedName('de Azevedo WF Jr')), JSON.stringify({ family: 'de Azevedo', given: 'W. F.', suffix: 'Jr.' }));
    const c = u.pubmedSummaryToCsl({
      title: 'Guidelines.', authors: [{ name: 'WHO Working Group', authtype: 'CollectiveName' }, { name: 'Editor X', authtype: 'Editor' }],
      fulljournalname: 'Methods in molecular biology (Clifton, N.J.)', source: 'Methods Mol Biol', pubdate: '2020 Jan-Feb', pages: '149-167',
    }, '1');
    assertEqual(JSON.stringify(c.author), JSON.stringify([{ literal: 'WHO Working Group' }]));
    assertEqual(c['container-title'], 'Methods in molecular biology');
    assertEqual(c['container-title-short'], 'Methods Mol Biol');
    assertEqual(JSON.stringify(c.issued), JSON.stringify({ 'date-parts': [[2020, 1]] }));
    assertEqual(c.page, '149-167');
  });
  it('treats an error record as not found', () => {
    assertEqual(u.pubmedSummaryToCsl({ uid: '0', error: 'cannot get document summary' }, '0'), null);
    assertEqual(u.pubmedSummaryToCsl(undefined, '0'), null);
  });
});

describe('Formatted bibliography files', () => {
  const entries = [
    { label: '', text: 'Adams, A. (2001). Alpha book. Oxford.', html: 'Adams, A. (2001). <i>Alpha book</i>. Oxford.' },
    { label: '', text: 'Smith_J & <Co> (2020). *Stars* [preprint].', html: 'Smith_J &amp; &lt;Co&gt; (2020). <i>*Stars* </i>[preprint].' },
  ];
  it('text keeps the style order and labels', () => {
    const f = u.bibliographyFile([{ label: '[1]', text: 'B.', html: 'B.' }, { label: '[2]', text: 'A.', html: 'A.' }], 'text');
    assertEqual(f.data, '[1] B.\n\n[2] A.\n');
    assertEqual(f.filename, 'bibliography.txt');
  });
  it('HTML is a full document using the escaped engine HTML', () => {
    const f = u.bibliographyFile(entries, 'html');
    assert(f.data.startsWith('<!DOCTYPE html>'));
    assert(f.data.includes('<div class="csl-entry">Adams, A. (2001). <i>Alpha book</i>. Oxford.</div>'));
    assert(f.data.includes('&lt;Co&gt;') && !f.data.includes('<Co>'));
    assert(f.data.includes('text-indent: -2em'), 'author-date lists get a hanging indent');
    assertEqual(f.mime, 'text/html');
  });
  it('Markdown keeps italics and escapes text that would become markup', () => {
    const f = u.bibliographyFile(entries, 'markdown');
    assert(f.data.includes('Adams, A. (2001). *Alpha book*. Oxford.'), f.data);
    assert(f.data.includes('Smith\\_J & \\<Co\\> (2020). *\\*Stars\\**'), f.data);
    assert(f.data.includes('\\[preprint\\]'), f.data);
    assertEqual(f.filename, 'bibliography.md');
  });
  it('a numbered label is not read as a Markdown list', () => {
    const f = u.bibliographyFile([{ label: '1.', text: 'A.', html: 'A.' }], 'markdown');
    assert(f.data.includes('1\\. A.'), f.data);
  });
});

describe('Exports when the engine is unavailable (JS fallback)', () => {
  // The real module, not a copy (it's an ES module, so it's imported)
  const load = () => import(require('url').pathToFileURL(require('path').join(__dirname, '../../browser/chrome/background/fallback-parsers.js')).href);
  itAsync('BibTeX escapes special characters and keeps keys unique', async () => {
    const f = await load();
    const out = f.exportBibtex([
      { id: 'smith 2020', type: 'article-journal', title: 'Profit & Loss: 50% of #1 in snake_case', issued: { 'date-parts': [[2020]] } },
      { id: 'smith 2020', type: 'article-journal', title: 'A } stray brace', URL: 'https://e.org/a_b?x=1&y=#f' },
    ]);
    assert(out.includes('title = {Profit \\& Loss: 50\\% of \\#1 in snake\\_case}'), out);
    assert(out.includes('@article{smith_2020,') && out.includes('@article{smith_2020a,'), out);
    assert(out.includes('A \\textbraceright{} stray brace'), out);
    assert(out.includes('url = {https://e.org/a_b?x=1&y=#f}'), out);
  });
  itAsync('CSV handles numbers and stops formulas', async () => {
    const f = await load();
    const out = f.exportCsv([{ type: 'book', title: '=HYPERLINK("x")', issued: { 'date-parts': [[2020]] }, volume: 3, page: '-5' }]);
    assert(out.includes(`"'=HYPERLINK(""x"")"`), out);
    assert(out.includes(',2020,'), out);
    assert(out.includes(",'-5,"), out);
  });
  itAsync('RIS keeps each value on one line', async () => {
    const f = await load();
    const out = f.exportRis([{ type: 'book', title: 'Line one\nER  - \nTY  - JOUR' }]);
    assertEqual(out.split('\n').filter((l) => l.startsWith('ER  -')).length, 1);
  });
});

describe('Page addresses sent to outside services', () => {
  it('drop the fragment, login and tracking or session parameters', () => {
    assertEqual(u.shareableUrl('https://user:pw@example.org/a/b?id=7&utm_source=x&fbclid=1&session=abc#sec2'), 'https://example.org/a/b?id=7');
    assertEqual(u.shareableUrl('https://example.org/page?utm_medium=mail'), 'https://example.org/page');
    assertEqual(u.shareableUrl('javascript:alert(1)'), '');
  });
  it('local and reserved names are never public', () => {
    for (const url of ['http://printer.local/', 'http://wiki.corp/x', 'http://site.test/', 'http://nas.home.arpa/', 'http://abc.onion/', 'http://192.168.1.4/', 'http://intranet/']) {
      assert(!u.isPublicWebUrl(url), url);
    }
    assert(u.isPublicWebUrl('https://www.nature.com/articles/171737a0'));
  });
});

describe('Scholarly API access', () => {
  async function withBrowser({ granted, allUrlsContentScript, stored = {} }, fn) {
    const store = fakeStorage(stored);
    const previous = globalThis.chrome;
    const calls = [];
    globalThis.chrome = {
      storage: { local: store.local },
      runtime: { getManifest: () => ({ content_scripts: allUrlsContentScript ? [{ matches: ['<all_urls>'], js: ['x.js'] }] : undefined }) },
      permissions: {
        contains: async () => granted,
        request: async () => { calls.push('request'); granted = true; return true; },
        remove: async () => { calls.push('remove'); if (allUrlsContentScript) throw new Error('implied by content script'); granted = false; return true; },
      },
    };
    try { await fn(store, calls); } finally { globalThis.chrome = previous; }
  }
  itAsync('Chrome: the permission is the choice, so earlier grants keep working', () =>
    withBrowser({ granted: true, allUrlsContentScript: false }, async () => {
      assertEqual(await u.hasScholarlyAccess(), true);
    }));
  itAsync('Firefox: a permission implied by the content script is not a choice', () =>
    withBrowser({ granted: true, allUrlsContentScript: true }, async () => {
      assertEqual(await u.hasScholarlyAccess(), false);
      assertEqual(await u.requestScholarlyAccess(), true);
      assertEqual(await u.hasScholarlyAccess(), true);
    }));
  itAsync('turning access off stops lookups even where the permission cannot be removed', () =>
    withBrowser({ granted: true, allUrlsContentScript: true, stored: { scholarlyAccessOptIn: true } }, async (store, calls) => {
      await u.revokeScholarlyAccess();
      assertEqual(await u.hasScholarlyAccess(), false);
      assertEqual(store.data().scholarlyAccessOptIn, false);
      assert(calls.includes('remove'));
    }));
});

describe('Duplicate matching on import', () => {
  it('chapters of one book are not duplicates of each other or of the book', () => {
    const book = { type: 'book', title: 'The Edited Volume', ISBN: '978-0-19-953556-9' };
    const ch1 = { type: 'chapter', title: 'Chapter one on things', ISBN: '9780199535569' };
    const ch2 = { type: 'chapter', title: 'Chapter two on others', ISBN: '9780199535569' };
    assertEqual(u.findDuplicate(ch2, [book, ch1]), null);
    assertEqual(u.findDuplicate({ type: 'book', title: 'Another printing', ISBN: '9780199535569' }, [book]), book);
  });
  it('titles in any script are compared by their letters', () => {
    assertEqual(u.normalizeTitle('Café — Über Alles!'), 'cafeuberalles');
    const ru = { type: 'article-journal', title: 'Квантовая теория поля' };
    assertEqual(u.findDuplicate({ type: 'article-journal', title: 'Квантовая теория поля.' }, [ru]), ru);
    const ja = { type: 'article-journal', title: '量子場の理論' };
    assertEqual(u.findDuplicate({ type: 'article-journal', title: '量子場の理論' }, [ja]), ja);
    assertEqual(u.findDuplicate({ type: 'article-journal', title: 'Введение' }, [{ type: 'book', title: 'Введение' }]).title, 'Введение');
    assertEqual(u.findDuplicate({ title: 'Intro' }, [{ title: 'Intro' }]), null);
  });
});

describe('Dates', () => {
  it('a month or day that does not exist is left out', () => {
    assertEqual(JSON.stringify(u.validDateParts([2024, 2, 31])), '[2024,2]');
    assertEqual(JSON.stringify(u.validDateParts([2024, 2, 29])), '[2024,2,29]');
    assertEqual(JSON.stringify(u.validDateParts([2023, 2, 29])), '[2023,2]');
    assertEqual(JSON.stringify(u.validDateParts([2024, 13])), '[2024]');
    assertEqual(JSON.stringify(u.validDateParts([2024])), '[2024]');
  });
});

// Review fixes (December 2026): matching, references, dates and backups
describe('Different works are never treated as one', () => {
  // Popup forms as the popup builds them: URL is the address in the form, _sourceUrl the page
  const pageA = 'https://example.org/a', pageB = 'https://example.org/b';
  const savedA = { id: 'a', type: 'webpage', title: 'Page A', URL: pageA, _sourceUrl: pageA };
  const savedB = { id: 'b', type: 'webpage', title: 'Page B', URL: pageB, _sourceUrl: pageB };
  const formB = { type: 'webpage', title: 'Page B', URL: pageB, _sourceUrl: pageA }; // opened on A, B typed in

  it('a typed address that is not saved never falls back to the page the form was opened on', () => {
    assertEqual(u.findSavedMatch(formB, [savedA]), -1); // Add saves B as new
    assertEqual(u.findSavedMatch(formB, [savedA], { loose: true }), -1); // no Update offer for A
  });
  it('a saved work with the typed address is found, in either storage order', () => {
    assertEqual(u.findSavedMatch(formB, [savedA, savedB], { loose: true }), 1);
    assertEqual(u.findSavedMatch(formB, [savedB, savedA], { loose: true }), 0);
  });
  it("a work's own address beats another work that was only saved from that page", () => {
    const fromB = { id: 'x', type: 'article-journal', title: 'Something cited on B', URL: 'https://example.org/x', _sourceUrl: pageB };
    const form = { type: 'webpage', title: 'Page B, revised title', URL: pageB, _sourceUrl: pageB };
    assertEqual(u.findSavedMatch(form, [fromB, savedB], { loose: true }), 1);
    assertEqual(u.findSavedMatch(form, [savedB, fromB], { loose: true }), 0);
    // Only the page it was saved from in common: no match unless the title agrees
    assertEqual(u.findSavedMatch(form, [fromB], { loose: true }), -1);
    assertEqual(u.findSavedMatch({ ...form, title: fromB.title }, [fromB], { loose: true }), 0);
  });
  it('a page opened as is still finds the entry saved for it', () => {
    assertEqual(u.findSavedMatch({ type: 'webpage', title: 'Page A', URL: pageA, _sourceUrl: pageA }, [savedB, savedA], { loose: true }), 1);
    assertEqual(u.findSavedMatch({ type: 'webpage', title: 'Page A', _sourceUrl: pageA }, [savedA]), 0);
  });

  const isbn = '9780306406157';
  const keynote = { type: 'paper-conference', title: 'Opening keynote of the meeting', ISBN: isbn, 'container-title': 'Proceedings of the Meeting' };
  const first = { type: 'paper-conference', title: 'The first contributed paper', ISBN: isbn, DOI: '10.1000/first', 'container-title': 'Proceedings of the Meeting' };
  const second = { ...first, title: 'The second contributed paper', DOI: '10.1000/second' };
  it('papers in one proceedings volume are not matched by its shared ISBN', () => {
    for (const strict of [true, false]) {
      assertEqual(u.findDuplicate(first, [keynote], { strict }), null);
      assertEqual(u.findDuplicate(keynote, [first, second], { strict }), null);
    }
    assertEqual(u.findSavedMatch(first, [keynote]), -1);
    assertEqual(u.findSavedMatch(keynote, [first, second], { loose: true }), -1);
    // The same paper again is still a duplicate, by its DOI
    assertEqual(u.findDuplicate({ ...first }, [keynote, first], { strict: true }), first);
    // A whole book (or an entry with no type) is still matched by its ISBN
    assertEqual(u.findSavedMatch({ type: 'book', ISBN: isbn }, [{ type: 'book', title: 'B', ISBN: isbn }]), 0);
    assertEqual(u.isbnNamesWork({ ISBN: isbn }), true);
    assertEqual(u.isbnNamesWork(keynote), false);
  });
  it('a saved conference paper is found again by its address and title, for Add as for the badge', () => {
    const saved = { ...keynote, id: 'k', URL: 'https://meeting.example/proceedings' };
    const again = { ...keynote, URL: saved.URL, _sourceUrl: saved.URL };
    assertEqual(u.findSavedMatch(again, [saved], { loose: true }), 0);
    assertEqual(u.findSavedMatch(again, [saved]), 0);
    // Another paper at the same address is not it
    assertEqual(u.findSavedMatch({ ...again, title: 'A different paper here' }, [saved]), -1);
  });
  it('an import skips a title match only when neither record has a DOI', () => {
    const title = 'A long shared title about coastal sediment transport';
    const noDoi = { type: 'article-journal', title };
    const withDoi = { type: 'article-journal', title, DOI: '10.1/one' };
    assertEqual(u.findDuplicate(withDoi, [noDoi], { strict: true }), null);
    assertEqual(u.findDuplicate(noDoi, [withDoi], { strict: true }), null);
    assertEqual(u.findDuplicate(noDoi, [{ ...noDoi }], { strict: true })?.title, title);
    // Asking the user (the popup) still mentions the possible duplicate
    assertEqual(u.findDuplicate(noDoi, [withDoi])?.DOI, '10.1/one');
  });
  it('the address typed in the form is matched before the page it was opened from', () => {
    const a = { id: 'a', type: 'webpage', title: 'Page A', URL: 'https://example.org/a' };
    const b = { id: 'b', type: 'webpage', title: 'Page B', URL: 'https://example.org/b' };
    const form = { type: 'webpage', title: 'Page B', URL: 'https://example.org/b', _sourceUrl: 'https://example.org/a' };
    assertEqual(u.findSavedMatch(form, [a, b], { loose: true }), 1);
    assertEqual(u.findSavedMatch(form, [a, b]), 1);
  });
  it('a chapter is not matched by its book\'s shared address alone', () => {
    const ch1 = { id: 'c1', type: 'chapter', title: 'Chapter one: beginnings', URL: 'https://press.example/book', ISBN: '9780306406157' };
    const ch2 = { type: 'chapter', title: 'Chapter two: endings', URL: 'https://press.example/book', ISBN: '9780306406157' };
    assertEqual(u.findSavedMatch(ch2, [ch1], { loose: true }), -1);
    assertEqual(u.findSavedMatch({ ...ch2, title: ch1.title }, [ch1], { loose: true }), 0);
    assertEqual(u.findSavedMatch({ ...ch2, title: undefined }, [ch1], { loose: true }), -1);
  });
  const chA = { id: 'a', type: 'chapter', title: 'Methods in field ecology today', ISBN: '9780306406157', DOI: '10.1/ch1', 'container-title': 'Field Ecology' };
  it('another chapter of the same book is not the saved chapter', () => {
    const chB = { type: 'chapter', title: 'A different chapter title here', ISBN: '9780306406157', DOI: '10.1/ch2' };
    assertEqual(u.findSavedMatch(chB, [chA]), -1);
    assertEqual(u.findSavedMatch({ type: 'chapter', ISBN: '9780306406157' }, [chA], { loose: true }), -1);
  });
  it('a book still matches the saved book by ISBN, unless the DOIs differ', () => {
    const book = { id: 'b', type: 'book', title: 'Field Ecology', ISBN: '978-0-306-40615-7' };
    assertEqual(u.findSavedMatch({ type: 'book', ISBN: '9780306406157' }, [chA, book]), 1);
    assertEqual(u.findSavedMatch({ type: 'book', ISBN: '9780306406157', DOI: '10.9/x' }, [{ ...book, DOI: '10.9/y' }]), -1);
  });
  it('an import with the same title but a different DOI is not a duplicate', () => {
    const saved = { type: 'article-journal', title: 'First research paper', DOI: '10.1/one' };
    assertEqual(u.findDuplicate({ type: 'article-journal', title: 'First research paper', DOI: '10.1/two' }, [saved]), null);
    assertEqual(u.findDuplicate({ type: 'article-journal', title: 'First research paper' }, [saved]), saved);
  });
  it('chapters with the same title in different books are not duplicates', () => {
    const intro = { type: 'chapter', title: 'Introduction to the volume', 'container-title': 'Book One' };
    assertEqual(u.findDuplicate({ type: 'chapter', title: 'Introduction to the volume', 'container-title': 'Book Two' }, [intro]), null);
    assertEqual(u.findDuplicate({ type: 'chapter', title: 'Introduction to the volume', 'container-title': 'Book One' }, [intro]), intro);
  });
});

describe('A reference only acts on the entry the user picked', () => {
  it('an unchanged entry is found whatever order storage gives its fields in', () => {
    const asBuilt = { id: 'a', type: 'book', title: 'T', _starred: true, issued: { 'date-parts': [[2020]] } };
    const asStored = { _starred: true, id: 'a', issued: { 'date-parts': [[2020]] }, title: 'T', type: 'book' };
    assertEqual(u.indexOfRef([asStored], '0:a', asBuilt), 0);
    assertEqual(u.indexOfRef([asStored], '0:a', { ...asBuilt, title: 'Other' }), -1);
    assertEqual(u.indexOfRef([asStored], '0:a', { ...asBuilt, _starred: false }), -1);
    assertEqual(u.sameEntry({ a: 1, b: undefined }, { a: 1 }), true);
    assertEqual(u.describeChanges({ author: [{ given: 'A', family: 'B' }] }, { author: [{ family: 'B', given: 'A' }] }).length, 0);
  });
  it('returns -1 when the entry changed or another took its place', () => {
    const a = { id: 'same', title: 'A' };
    const b = { id: 'same', title: 'B' };
    const ref = u.citationRefs([a, b])[0];
    assertEqual(u.indexOfRef([a, b], ref, a), 0);
    assertEqual(u.indexOfRef([b], ref, a), -1); // A was deleted elsewhere: B is not deleted instead
    assertEqual(u.indexOfRef([{ ...a, title: 'A2' }, b], ref, a), -1);
    assertEqual(u.indexOfRef([b], ref), 0); // without an expected entry: position only, as before
  });
});

describe('Edit form dates', () => {
  it('keeps a date with no year as written, instead of dropping it', () => {
    const item = { id: 'x', title: 'T', issued: { 'date-parts': [[2024]] } };
    const initial = u.editFormValues(item);
    const { item: out, changed } = u.applyEditForm(item, initial, { ...initial, date: 'in press' });
    assert(changed.includes('date'));
    assertEqual(JSON.stringify(out.issued), JSON.stringify({ literal: 'in press' }));
    assertEqual(u.editFormValues(out).date, 'in press');
  });
});

function failingStorage(initial, failOn) {
  const store = fakeStorage(initial);
  const set = store.local.set;
  store.local.set = async (values) => {
    if (failOn(values)) throw new Error('QUOTA_BYTES quota exceeded');
    return set(values);
  };
  return store;
}

async function withStore(store, fn) {
  const previous = globalThis.chrome;
  globalThis.chrome = { storage: { local: store.local } };
  try { await fn(store); } finally { globalThis.chrome = previous; }
}

describe('Backups before destructive changes', () => {
  itAsync('a library with projects and tags but no citations is still backed up', () => withStorage({
    citations: [], projects: [{ id: 'p', name: 'Thesis' }], tags: [{ name: 'to-read' }],
  }, async (store) => {
    assertEqual(await u.takeSnapshot('test'), true);
    const snap = store.data().librarySnapshots[0];
    assertEqual(snap.projects[0].name, 'Thesis');
    assertEqual(snap.tags[0].name, 'to-read');
  }));
  itAsync('nothing to keep counts as safe, without writing a backup', () => withStorage({ citations: [] }, async (store) => {
    assertEqual(await u.takeSnapshot('test'), true);
    assertEqual(store.data().librarySnapshots, undefined);
  }));
  itAsync('a failed backup stops a change that asked for one', () => withStore(
    failingStorage({ citations: [{ id: 'a' }] }, (v) => 'librarySnapshots' in v),
    async (store) => {
      assertEqual(await u.takeSnapshot('test'), false);
      let error = null;
      try { await u.updateCitations(() => [], { snapshotReason: 'Before deleting 1 citation' }); } catch (err) { error = err; }
      assert(error && /nothing was changed/.test(error.message), 'should refuse');
      assertEqual(store.data().citations.length, 1);
    }));
  itAsync('putting a backup back stops if the current library cannot be backed up', () => withStore(
    failingStorage({ citations: [{ id: 'now' }], librarySnapshots: [{ at: 't1', reason: 'r', citations: [{ id: 'old' }], projects: [], tags: [] }] },
      (v) => 'librarySnapshots' in v),
    async (store) => {
      let error = null;
      try { await u.restoreSnapshot('t1'); } catch (err) { error = err; }
      assert(error, 'should refuse');
      assertEqual(store.data().citations[0].id, 'now');
    }));
});

// Run the async tests in order, then report through the shared runner
module.exports.asyncDone = (async () => {
  for (const [name, fn] of asyncTests) {
    await new Promise((resolve) => {
      fn().then(() => { it(name, () => {}); resolve(); }, (err) => { it(name, () => { throw err; }); resolve(); });
    });
  }
})();
