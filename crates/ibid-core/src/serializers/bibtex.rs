use crate::types::{CslItem, ItemType, Name};

/// Options for BibTeX serialization
#[derive(Debug, Clone)]
pub struct BibtexOptions {
    pub include_abstract: bool,
    pub include_keywords: bool,
}

impl Default for BibtexOptions {
    fn default() -> Self {
        Self {
            include_abstract: false,
            include_keywords: true,
        }
    }
}

/// Serialize a single CSL item to BibTeX
pub fn serialize_item(item: &CslItem, opts: &BibtexOptions) -> String {
    let key = cite_key(item.citation_key.as_deref().unwrap_or(&item.id));
    serialize_item_with_key(item, opts, &key)
}

fn serialize_item_with_key(item: &CslItem, opts: &BibtexOptions, cite_key: &str) -> String {
    let entry_type = map_csl_to_bibtex_type(&item.item_type);

    let mut fields: Vec<(String, String)> = Vec::new();

    // Author
    if let Some(ref authors) = item.author {
        if !authors.is_empty() {
            fields.push(("author".into(), format_bibtex_names(authors)));
        }
    }

    // Editor
    if let Some(ref editors) = item.editor {
        if !editors.is_empty() {
            fields.push(("editor".into(), format_bibtex_names(editors)));
        }
    }

    // Title
    if let Some(ref title) = item.title {
        fields.push(("title".into(), braced(&bib_escape(title))));
    }

    // Journal / booktitle
    if let Some(ref ct) = item.container_title {
        match item.item_type {
            ItemType::Chapter | ItemType::PaperConference => {
                fields.push(("booktitle".into(), braced(&bib_escape(ct))));
            }
            _ => {
                fields.push(("journal".into(), braced(&bib_escape(ct))));
            }
        }
    }

    // Year / date
    if let Some(ref issued) = item.issued {
        if let Some(ref parts) = issued.date_parts {
            if let Some(first) = parts.first() {
                if let Some(&year) = first.first() {
                    fields.push(("year".into(), format!("{{{}}}", year)));
                }
                if let Some(&month) = first.get(1) {
                    fields.push(("month".into(), month_to_bibtex(month)));
                }
            }
        }
    }

    // Volume
    if let Some(ref v) = item.volume {
        fields.push(("volume".into(), braced(&bib_escape(&v.to_string()))));
    }

    // Number / issue
    if let Some(ref n) = item.issue {
        fields.push(("number".into(), braced(&bib_escape(&n.to_string()))));
    }

    // Pages
    if let Some(ref p) = item.page {
        let pages = p.replace('\u{2013}', "--").replace('\u{2014}', "---");
        fields.push(("pages".into(), braced(&bib_escape(&pages))));
    }

    // Publisher
    if let Some(ref pub_) = item.publisher {
        fields.push(("publisher".into(), braced(&bib_escape(pub_))));
    }

    // Address / place
    if let Some(ref place) = item.publisher_place {
        fields.push(("address".into(), braced(&bib_escape(place))));
    }

    // Edition
    if let Some(ref ed) = item.edition {
        fields.push(("edition".into(), braced(&bib_escape(&ed.to_string()))));
    }

    // DOI
    if let Some(ref doi) = item.doi {
        fields.push(("doi".into(), braced(&bib_verbatim(doi))));
    }

    // ISBN
    if let Some(ref isbn) = item.isbn {
        fields.push(("isbn".into(), braced(&bib_verbatim(isbn))));
    }

    // ISSN
    if let Some(ref issn) = item.issn {
        fields.push(("issn".into(), braced(&bib_verbatim(issn))));
    }

    // URL
    if let Some(ref url) = item.url {
        fields.push(("url".into(), braced(&bib_verbatim(url))));
    }

    // Abstract
    if opts.include_abstract {
        if let Some(ref abs) = item.abstract_ {
            fields.push(("abstract".into(), braced(&bib_escape(abs))));
        }
    }

    // Keywords
    if opts.include_keywords {
        if let Some(ref kw) = item.keyword {
            fields.push(("keywords".into(), braced(&bib_escape(kw))));
        }
    }

    // Note
    if let Some(ref note) = item.note {
        fields.push(("note".into(), braced(&bib_escape(note))));
    }

    // Series
    if let Some(ref series) = item.collection_title {
        fields.push(("series".into(), braced(&bib_escape(series))));
    }

    // Language
    if let Some(ref lang) = item.language {
        fields.push(("language".into(), braced(&bib_escape(lang))));
    }

    // Build output
    let mut out = format!("@{}{{{},\n", entry_type, cite_key);
    for (i, (key, val)) in fields.iter().enumerate() {
        out.push_str(&format!("  {} = {}", key, val));
        if i < fields.len() - 1 {
            out.push(',');
        }
        out.push('\n');
    }
    out.push('}');
    out
}

/// Serialize multiple items to BibTeX
/// Citation keys are made unique (smith2020, smith2020a, smith2020b...): LaTeX can only cite
/// one entry per key, and a library can hold two entries with the same ID.
pub fn serialize_items(items: &[CslItem], opts: &BibtexOptions) -> String {
    let mut used = std::collections::HashSet::new();
    items
        .iter()
        .map(|item| {
            let base = cite_key(item.citation_key.as_deref().unwrap_or(&item.id));
            let mut key = base.clone();
            let mut n = 0;
            while !used.insert(key.to_lowercase()) {
                key = format!("{}{}", base, suffix_letters(n));
                n += 1;
            }
            serialize_item_with_key(item, opts, &key)
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn suffix_letters(mut n: usize) -> String {
    let mut s = String::new();
    loop {
        s.insert(0, (b'a' + (n % 26) as u8) as char);
        if n < 26 { break; }
        n = n / 26 - 1;
    }
    s
}

/// A citation key BibTeX accepts: no spaces, commas, braces, quotes, # % ~ = \ or parentheses.
fn cite_key(id: &str) -> String {
    let key: String = id
        .trim()
        .chars()
        .map(|c| if c.is_whitespace() || ",{}()\"'#%~=\\".contains(c) { '_' } else { c })
        .collect();
    if key.trim_matches('_').is_empty() { "item".to_string() } else { key }
}

fn braced(s: &str) -> String {
    format!("{{{}}}", s)
}

/// BibTeX counts every brace, escaped or not, so a field is safe only if they all pair up.
fn braces_balanced(s: &str) -> bool {
    let mut depth = 0i32;
    for c in s.chars() {
        if c == '{' { depth += 1; }
        if c == '}' { depth -= 1; if depth < 0 { return false; } }
    }
    depth == 0
}

/// Escape text for a BibTeX field so the file always parses and compiles, while leaving
/// LaTeX that was meant (imported {DNA} capitals, $\\alpha$ maths, \\textit{..}) alone:
/// & % # are escaped unless already escaped; _ outside maths; $ only when unpaired. Braces are
/// kept when they pair up; when they don't, each becomes \\textbraceleft{} or
/// \\textbraceright{}, since an unbalanced brace (even an escaped one) breaks the whole file.
pub fn bib_escape(s: &str) -> String {
    let unescaped_dollars = {
        let mut n = 0;
        let mut prev = ' ';
        for c in s.chars() { if c == '$' && prev != '\\' { n += 1; } prev = c; }
        n
    };
    let maths_ok = unescaped_dollars % 2 == 0;
    let braces_ok = braces_balanced(s);
    let mut out = String::with_capacity(s.len() + 8);
    let mut prev = ' ';
    let mut in_math = false;
    for c in s.chars() {
        let escaped = prev == '\\';
        match c {
            '$' if !escaped => {
                if maths_ok { in_math = !in_math; out.push('$'); } else { out.push_str("\\$"); }
            }
            '&' | '%' | '#' if !escaped => { out.push('\\'); out.push(c); }
            '_' if !escaped && !in_math => out.push_str("\\_"),
            '{' if !braces_ok => out.push_str("\\textbraceleft{}"),
            '}' if !braces_ok => out.push_str("\\textbraceright{}"),
            '\r' | '\n' => out.push(' '),
            c if c.is_control() => {}
            _ => out.push(c),
        }
        prev = c;
    }
    // A lone backslash at the end would swallow whatever LaTeX writes after the field
    let trailing = out.chars().rev().take_while(|&c| c == '\\').count();
    if trailing % 2 == 1 {
        out.pop();
        out.push_str("\\textbackslash{}");
    }
    out
}

/// URLs and identifiers are written as they are (biblatex reads url and doi verbatim); only
/// braces, which would end the field early, are percent-encoded.
fn bib_verbatim(s: &str) -> String {
    let s: String = s.chars().filter(|c| !c.is_control()).collect();
    if braces_balanced(&s) { s } else { s.replace('{', "%7B").replace('}', "%7D") }
}

fn map_csl_to_bibtex_type(item_type: &ItemType) -> &'static str {
    match item_type {
        ItemType::ArticleJournal | ItemType::ArticleMagazine | ItemType::ArticleNewspaper => {
            "article"
        }
        ItemType::Book | ItemType::Collection => "book",
        ItemType::Chapter => "incollection",
        ItemType::PaperConference => "inproceedings",
        ItemType::Thesis => "phdthesis",
        ItemType::Report => "techreport",
        ItemType::Patent => "misc",
        ItemType::Webpage | ItemType::PostWeblog | ItemType::Post => "online",
        ItemType::Software => "software",
        ItemType::Dataset => "misc",
        ItemType::Pamphlet => "booklet",
        ItemType::Manuscript => "unpublished",
        _ => "misc",
    }
}

fn format_bibtex_names(names: &[Name]) -> String {
    let formatted: Vec<String> = names
        .iter()
        .map(|n| {
            if let Some(ref lit) = n.literal {
                return braced(&bib_escape(lit));
            }
            let family = n.family.as_deref().unwrap_or("");
            let given = n.given.as_deref().unwrap_or("");
            let particle = n.non_dropping_particle.as_deref().unwrap_or("");
            let suffix = n.suffix.as_deref().unwrap_or("");

            let family_full = if particle.is_empty() {
                family.to_string()
            } else {
                format!("{} {}", particle, family)
            };

            let (family_full, given, suffix) = (bib_escape(&family_full), bib_escape(given), bib_escape(suffix));
            if suffix.is_empty() {
                if given.is_empty() {
                    family_full
                } else {
                    format!("{}, {}", family_full, given)
                }
            } else {
                format!("{}, {}, {}", family_full, suffix, given)
            }
        })
        .collect();

    format!("{{{}}}", formatted.join(" and "))
}

fn month_to_bibtex(month: i32) -> String {
    match month {
        1 => "jan".into(),
        2 => "feb".into(),
        3 => "mar".into(),
        4 => "apr".into(),
        5 => "may".into(),
        6 => "jun".into(),
        7 => "jul".into(),
        8 => "aug".into(),
        9 => "sep".into(),
        10 => "oct".into(),
        11 => "nov".into(),
        12 => "dec".into(),
        _ => format!("{{{}}}", month),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::StringOrNumber;
    use crate::types::DateVariable;

    #[test]
    fn test_serialize_article() {
        let item = CslItem {
            id: "smith2023".into(),
            item_type: ItemType::ArticleJournal,
            title: Some("A Study of Things".into()),
            author: Some(vec![
                Name {
                    family: Some("Smith".into()),
                    given: Some("John A.".into()),
                    ..Default::default()
                },
                Name {
                    family: Some("Doe".into()),
                    given: Some("Jane".into()),
                    ..Default::default()
                },
            ]),
            container_title: Some("Nature".into()),
            issued: Some(DateVariable {
                date_parts: Some(vec![vec![2023]]),
                ..Default::default()
            }),
            volume: Some(StringOrNumber::Number(42)),
            page: Some("100\u{2013}120".into()),
            doi: Some("10.1038/nature12345".into()),
            ..Default::default()
        };

        let bib = serialize_item(&item, &BibtexOptions::default());
        assert!(bib.starts_with("@article{smith2023,"));
        assert!(bib.contains("author = {Smith, John A. and Doe, Jane}"));
        assert!(bib.contains("title = {A Study of Things}"));
        assert!(bib.contains("journal = {Nature}"));
        assert!(bib.contains("year = {2023}"));
        assert!(bib.contains("pages = {100--120}"));
        assert!(bib.contains("doi = {10.1038/nature12345}"));
    }

    #[test]
    fn test_roundtrip_bibtex() {
        let original = r#"@article{test2024,
  author = {Smith, John},
  title = {Test Article},
  journal = {Nature},
  year = {2024},
  volume = {1},
  pages = {1--10}
}"#;

        let parsed = crate::parsers::bibtex::parse_bibtex(original);
        assert_eq!(parsed.entries.len(), 1);

        let serialized = serialize_item(&parsed.entries[0].item, &BibtexOptions::default());
        assert!(serialized.contains("Smith, John"));
        assert!(serialized.contains("Test Article"));
        assert!(serialized.contains("Nature"));
        assert!(serialized.contains("2024"));
    }
}
