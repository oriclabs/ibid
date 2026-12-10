// Test: parsers never panic on non-ASCII text in the bytes they slice.
// A panic inside WebAssembly traps the whole engine, so these must return results, not crash.

use ibid_core::parsers::{medline, ris};

#[test]
fn test_ris_value_without_space_after_dash() {
    let input = "TY  - JOUR\nTI  -Übersicht der Methoden\nAU  - Müller, Jörg\nER  - \n";
    let r = ris::parse_ris(input);
    assert_eq!(r.entries.len(), 1);
    assert_eq!(r.entries[0].item.title.as_deref(), Some("Übersicht der Methoden"));
}

#[test]
fn test_ris_non_ascii_tag_area_is_not_a_tag() {
    let input = "TY  - JOUR\nTI  - Title\né  - not a tag\n中文  - also not a tag\nER  - \n";
    let r = ris::parse_ris(input);
    assert_eq!(r.entries.len(), 1);
}

#[test]
fn test_medline_non_ascii_line_start() {
    let input = "PMID- 12345\nTI  - A title\ncafé au lait\nAU  - Müller J\n日本語のテキスト\n";
    let r = medline::parse_medline(input);
    assert_eq!(r.entries.len(), 1);
}

#[test]
fn test_parsers_survive_every_prefix_of_multibyte_text() {
    // Cut a line full of multi-byte characters at every length, so slicing at fixed byte
    // offsets lands inside a character somewhere.
    let text = "TI  -ÄÖÜ日本語😀 τίτλος";
    for end in 0..=text.len() {
        if !text.is_char_boundary(end) { continue; }
        let line = &text[..end];
        let _ = ris::parse_ris(&format!("TY  - JOUR\n{line}\nER  - \n"));
        let _ = medline::parse_medline(&format!("PMID- 1\n{line}\n"));
        let _ = medline::parse_medline(&format!("PMID- 1\nAB{}\n", &line.get(2..).unwrap_or("")));
    }
}

// ---------------------------------------------------------------------------
// Exports must stay valid files whatever the saved text contains
// ---------------------------------------------------------------------------

use ibid_core::serializers::{bibtex, csv, word_xml, yaml};
use ibid_core::types::{CslItem, ItemType, Name, StringOrNumber};

fn item(id: &str, title: &str) -> CslItem {
    CslItem { id: id.into(), item_type: ItemType::ArticleJournal, title: Some(title.into()), ..Default::default() }
}

/// What BibTeX itself needs: every field's braces pair up
fn bib_braces_pair(s: &str) -> bool {
    let mut d = 0i32;
    for c in s.chars() { if c == '{' { d += 1 } if c == '}' { d -= 1; if d < 0 { return false } } }
    d == 0
}

#[test]
fn test_bibtex_escapes_special_characters() {
    let out = bibtex::serialize_item(&item("a", "Profit & Loss: 50% of #1 in snake_case"), &bibtex::BibtexOptions::default());
    assert!(out.contains(r"Profit \& Loss: 50\% of \#1 in snake\_case"), "{out}");
}

#[test]
fn test_bibtex_keeps_intended_latex() {
    let opts = bibtex::BibtexOptions::default();
    let out = bibtex::serialize_item(&item("a", r"The {DNA} of $\alpha_1$ helices \& more"), &opts);
    assert!(out.contains(r"The {DNA} of $\alpha_1$ helices \& more"), "{out}");
}

#[test]
fn test_bibtex_unbalanced_braces_cannot_break_the_file() {
    let opts = bibtex::BibtexOptions::default();
    for title in ["A } closing brace", "An { opening brace", r"Escaped \{ brace", "Trailing backslash \\", "Price $5"] {
        let out = bibtex::serialize_item(&item("a", title), &opts);
        assert!(bib_braces_pair(&out), "unbalanced output for {title:?}: {out}");
        assert!(!out.contains("\\}\n") && !out.ends_with("\\}"), "field end escaped for {title:?}: {out}");
    }
}

#[test]
fn test_bibtex_keys_are_valid_and_unique() {
    let items = vec![item("smith 2020", "One"), item("smith 2020", "Two"), item("", "Three"), item("a,b{c}", "Four")];
    let out = bibtex::serialize_items(&items, &bibtex::BibtexOptions::default());
    assert!(out.contains("@article{smith_2020,"), "{out}");
    assert!(out.contains("@article{smith_2020a,"), "{out}");
    assert!(out.contains("@article{item,"), "{out}");
    assert!(out.contains("@article{a_b_c_,"), "{out}");
}

#[test]
fn test_bibtex_url_kept_verbatim() {
    let mut it = item("a", "T");
    it.url = Some("https://example.org/a_b?x=1%20&y=#frag".into());
    let out = bibtex::serialize_item(&it, &bibtex::BibtexOptions::default());
    assert!(out.contains("url = {https://example.org/a_b?x=1%20&y=#frag}"), "{out}");
}

#[test]
fn test_csv_cells_cannot_become_formulas() {
    let mut it = item("a", "=HYPERLINK(\"http://evil\",\"x\")");
    it.author = Some(vec![Name { literal: Some("@SUM(1+1)".into()), ..Default::default() }]);
    it.page = Some("-5".into());
    let out = csv::serialize_csv(&[it], ',', false);
    assert!(out.starts_with("article-journal,\"'=HYPERLINK"), "{out}");
    assert!(out.contains("'@SUM(1+1)"), "{out}");
    assert!(out.contains(",'-5,"), "{out}");
}

#[test]
fn test_csv_quotes_carriage_returns() {
    let out = csv::serialize_csv(&[item("a", "Line one\rline two")], ',', false);
    assert!(out.contains("\"Line one\rline two\""), "{out:?}");
}

#[test]
fn test_word_xml_and_yaml_escape_every_field() {
    let mut it = item("a", "Title\u{0007} with <tags> & \"quotes\"\nand a newline");
    it.volume = Some(StringOrNumber::String("<b>4</b>".into()));
    it.issue = Some(StringOrNumber::String("2\" injected: true".into()));
    let xml = word_xml::serialize_word_xml(&[it.clone()]);
    assert!(!xml.contains('\u{0007}'), "{xml}");
    assert!(xml.contains("<b:Volume>&lt;b&gt;4&lt;/b&gt;</b:Volume>"), "{xml}");
    let y = yaml::serialize_yaml(&[it]);
    assert!(y.contains(r#"issue: "2\" injected: true""#), "{y}");
    assert!(y.contains(r"Title\x07 with"), "{y}");
    assert!(y.contains(r"and a newline"), "{y}");
    assert!(!y.contains("\"quotes\"\n"), "{y}");
}

#[test]
fn test_bibtex_export_reads_back_the_same() {
    use ibid_core::parsers::bibtex as bib_in;
    let titles = ["Profit & Loss: 50% of #1", "snake_case and $5 prices", "A } stray brace"];
    for title in titles {
        let out = bibtex::serialize_item(&item("k", title), &bibtex::BibtexOptions::default());
        let back = bib_in::parse_bibtex(&out);
        assert_eq!(back.entries.len(), 1, "{out}");
        assert_eq!(back.entries[0].item.title.as_deref(), Some(title), "{out}");
    }
}
