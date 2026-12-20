// Regression tests for the fixes from code review 1 (items 2-5, 12-14 and the Word XML,
// warning and render-cache notes). A panic inside WebAssembly traps the whole engine, so the
// crash inputs here must come back as results.

use ibid_core::csl::hayagriva_renderer;
use ibid_core::parsers::{bibtex, csv as csv_parser, endnote_xml, medline, ris as ris_parser};
use ibid_core::serializers::{csv as csv_ser, ris as ris_ser, word_xml, yaml};
use ibid_core::types::*;
use yaml_rust2::{Yaml, YamlLoader};

fn person(family: &str, given: &str) -> Name {
    Name { family: Some(family.into()), given: Some(given.into()), ..Default::default() }
}

fn literal(name: &str) -> Name {
    Name { literal: Some(name.into()), ..Default::default() }
}

// =============================================================================
// Never panics (item 2)
// =============================================================================

#[test]
fn bibtex_non_ascii_field_name_does_not_panic() {
    for input in [
        "@article{k, é = {x}}",
        "@article{k, title é = {x}}",
        "@article{k, title = {ok}, ü = {x}, year = {2020}}",
        "@article{k, 日本 = {x}, title = {T}}",
        "@article{k, title = {T}, 😀}",
        "@é{k, title = {T}}",
        "@article é {k, title = {T}}",
        "@article{k, title = {T} é, year = {2020}}",
    ] {
        let r = bibtex::parse_bibtex(input);
        assert!(r.entries.len() + r.errors.len() <= 2, "{input}");
    }
    let r = bibtex::parse_bibtex("@article{k, é = {x}, title = {Kept}}");
    assert_eq!(r.entries.len(), 1);
    assert_eq!(r.entries[0].item.title.as_deref(), Some("Kept"));
}

#[test]
fn bibtex_survives_every_prefix_of_multibyte_input() {
    let text = "@article{k, é = {Ä}, title = {日本語 — τίτλος}, author = {Müller, Jörg and {Ünï Corp}}, year = {forthcoming}}";
    for end in 0..=text.len() {
        if !text.is_char_boundary(end) { continue; }
        let _ = bibtex::parse_bibtex(&text[..end]);
    }
}

#[test]
fn csv_empty_author_segments_do_not_panic() {
    let map = csv_parser::default_column_map();
    for authors in ["Smith, John; ", "; ;", "&", " and ", ";Smith, John;;Doe, Jane;", ",", "Smith,"] {
        let input = format!("title,author\nT,\"{authors}\"\n");
        let r = csv_parser::parse_csv(&input, ',', &map);
        assert_eq!(r.entries.len(), 1, "{authors}");
    }
    let r = csv_parser::parse_csv("title,author\nT,\"Smith, John; \"\n", ',', &map);
    let authors = r.entries[0].author.as_ref().unwrap();
    assert_eq!(authors.len(), 1);
    assert_eq!(authors[0].family.as_deref(), Some("Smith"));
    assert_eq!(authors[0].given.as_deref(), Some("John"));
}

#[test]
fn csv_unterminated_quote_does_not_panic() {
    let map = csv_parser::default_column_map();
    let r = csv_parser::parse_csv("title,author\n\"Unclosed, \"\"quote\nmore", ',', &map);
    assert!(r.entries.len() <= 1);
    let _ = csv_parser::parse_csv("\"", ',', &map);
    let _ = csv_parser::parse_csv("", ',', &map);
    let _ = csv_parser::parse_csv("\u{FEFF}title\né\r\n日本\r", ',', &map);
}

#[test]
fn endnote_whitespace_author_does_not_panic() {
    let xml = r#"<xml><records><record>
        <contributors><authors><author>&#x20;</author><author> , </author><author>Smith, John</author></authors></contributors>
        <titles><title>T</title></titles>
    </record></records></xml>"#;
    let r = endnote_xml::parse_endnote_xml(xml);
    assert_eq!(r.entries.len(), 1);
    let authors = r.entries[0].author.as_ref().unwrap();
    assert_eq!(authors.len(), 1);
    assert_eq!(authors[0].family.as_deref(), Some("Smith"));
}

#[test]
fn parsers_survive_junk() {
    let junk = ["", "\u{0}", "@", "{", "}", "\"", "<", "<record>", "é", "日本語", "\r\n\r\n", "PMID- ", "TY  - "];
    let map = csv_parser::default_column_map();
    for j in junk {
        let _ = bibtex::parse_bibtex(j);
        let _ = csv_parser::parse_csv(j, ',', &map);
        let _ = csv_parser::parse_csv(j, '\t', &map);
        let _ = endnote_xml::parse_endnote_xml(j);
        let _ = medline::parse_medline(j);
        let _ = ris_parser::parse_ris(j);
    }
    for name in ["", " ", "é", "日本 語", "de", "de Azevedo", "A B C D E F", "Smith J III", "x Jr"] {
        let _ = medline::parse_medline(&format!("PMID- 1\nAU  - {name}\n"));
    }
}

// =============================================================================
// EndNote XML <style> runs and ISSN routing (item 4)
// =============================================================================

const ENDNOTE_STYLED: &str = r#"<?xml version="1.0" encoding="UTF-8" ?>
<xml><records><record>
<database name="My Library.enl" path="C:\My Library.enl">My Library.enl</database>
<ref-type name="Journal Article">17</ref-type>
<contributors><authors>
  <author><style face="normal" font="default" size="100%">Smith, John</style></author>
  <author><style face="normal" font="default" size="100%">Doe, Jane</style></author>
</authors></contributors>
<titles>
  <title><style face="normal" font="default" size="100%">Effects of </style><style face="italic" font="default" size="100%">E. coli</style><style face="normal" font="default" size="100%"> on soil &amp; water</style></title>
  <secondary-title><style face="normal" font="default" size="100%">Nature</style></secondary-title>
</titles>
<pages><style face="normal" font="default" size="100%">100-120</style></pages>
<volume><style face="normal" font="default" size="100%">42</style></volume>
<dates><year><style face="normal" font="default" size="100%">2024</style></year></dates>
<isbn><style face="normal" font="default" size="100%">1978-0836</style></isbn>
<electronic-resource-num><style face="normal" font="default" size="100%"><![CDATA[10.1038/test]]></style></electronic-resource-num>
<urls><related-urls><url><style face="normal" font="default" size="100%">https://example.org/a</style></url></related-urls></urls>
</record></records></xml>"#;

#[test]
fn endnote_reads_values_inside_style_runs() {
    let r = endnote_xml::parse_endnote_xml(ENDNOTE_STYLED);
    assert!(r.errors.is_empty(), "{:?}", r.errors);
    assert_eq!(r.entries.len(), 1);
    let item = &r.entries[0];
    assert_eq!(item.item_type, ItemType::ArticleJournal);
    assert_eq!(item.title.as_deref(), Some("Effects of E. coli on soil & water"));
    assert_eq!(item.container_title.as_deref(), Some("Nature"));
    let authors = item.author.as_ref().unwrap();
    assert_eq!(authors.len(), 2);
    assert_eq!(authors[0].family.as_deref(), Some("Smith"));
    assert_eq!(authors[1].given.as_deref(), Some("Jane"));
    assert_eq!(item.issued.as_ref().unwrap().date_parts.as_ref().unwrap()[0], vec![2024]);
    assert_eq!(item.volume.as_ref().map(|v| v.to_string()).as_deref(), Some("42"));
    assert_eq!(item.doi.as_deref(), Some("10.1038/test"));
    assert_eq!(item.url.as_deref(), Some("https://example.org/a"));
    // 1978-0836 contains "978" but is an ISSN
    assert_eq!(item.issn.as_deref(), Some("1978-0836"));
    assert_eq!(item.isbn, None);
}

#[test]
fn endnote_isbn_and_issn_routing() {
    let one = |v: &str| {
        let xml = format!("<xml><records><record><titles><title>T</title></titles><isbn>{v}</isbn></record></records></xml>");
        let r = endnote_xml::parse_endnote_xml(&xml);
        (r.entries[0].isbn.clone(), r.entries[0].issn.clone())
    };
    assert_eq!(one("0028-0836"), (None, Some("0028-0836".into())));
    assert_eq!(one("0028-0836 (Print)"), (None, Some("0028-0836 (Print)".into())));
    assert_eq!(one("1476-468X"), (None, Some("1476-468X".into())));
    assert_eq!(one("0306406152"), (Some("0306406152".into()), None));
    assert_eq!(one("978-0-306-40615-7"), (Some("978-0-306-40615-7".into()), None));
    assert_eq!(one("0-306-40615-2"), (Some("0-306-40615-2".into()), None));
}

// =============================================================================
// YAML export is valid YAML (item 3)
// =============================================================================

fn yaml_items() -> Vec<CslItem> {
    vec![
        CslItem {
            id: "a".into(),
            item_type: ItemType::ArticleJournal,
            title: Some("Title: with \"quotes\"\nand a line break".into()),
            author: Some(vec![
                person("Smith", "John"),
                Name { given: Some("Only".into()), ..Default::default() },
                Name { family: Some("Beethoven".into()), given: Some("Ludwig".into()), non_dropping_particle: Some("van".into()), suffix: Some("Jr.".into()), ..Default::default() },
                literal("World Health Organization"),
                Name::default(),
            ]),
            issued: Some(DateVariable { date_parts: Some(vec![vec![2024, 3]]), ..Default::default() }),
            doi: Some("10.1/x".into()),
            ..Default::default()
        },
        CslItem {
            id: "b".into(),
            title: Some("Second".into()),
            author: Some(vec![]),
            issued: Some(DateVariable { literal: Some("forthcoming".into()), ..Default::default() }),
            ..Default::default()
        },
    ]
}

#[test]
fn yaml_export_parses_back() {
    let out = yaml::serialize_yaml(&yaml_items());
    assert!(!out.contains("\", given"), "{out}");
    assert!(!out.contains("- , "), "{out}");
    let docs = YamlLoader::load_from_str(&out).unwrap_or_else(|e| panic!("invalid YAML: {e}\n{out}"));
    let refs = docs[0]["references"].as_vec().expect("references list");
    assert_eq!(refs.len(), 2);

    let a = &refs[0];
    assert_eq!(a["id"].as_str(), Some("a"));
    assert_eq!(a["title"].as_str(), Some("Title: with \"quotes\"\nand a line break"));
    let authors = a["author"].as_vec().unwrap();
    assert_eq!(authors.len(), 5);
    assert_eq!(authors[0]["family"].as_str(), Some("Smith"));
    assert_eq!(authors[0]["given"].as_str(), Some("John"));
    assert_eq!(authors[1]["family"], Yaml::BadValue);
    assert_eq!(authors[1]["given"].as_str(), Some("Only"));
    assert_eq!(authors[2]["non-dropping-particle"].as_str(), Some("van"));
    assert_eq!(authors[2]["suffix"].as_str(), Some("Jr."));
    assert_eq!(authors[3]["literal"].as_str(), Some("World Health Organization"));
    assert!(authors[4].as_hash().is_some_and(|h| h.is_empty()));
    assert_eq!(a["issued"].as_str(), Some("2024-3"));
    assert_eq!(a["DOI"].as_str(), Some("10.1/x"));

    let b = &refs[1];
    assert_eq!(b["issued"].as_str(), Some("forthcoming"));
    assert_eq!(b["author"], Yaml::BadValue);
}

// =============================================================================
// RIS export: no record injection (item 5)
// =============================================================================

#[test]
fn ris_values_stay_on_one_line() {
    let item = CslItem {
        id: "x".into(),
        item_type: ItemType::ArticleJournal,
        title: Some("Real\r\nTI  - Forged title".into()),
        author: Some(vec![person("Smith\nAU  - Evil", "John")]),
        abstract_: Some("First paragraph.\n\nER  - \nTY  - JOUR\nTI  - Injected record\nER  - \nLast\u{2028}line\ttab".into()),
        note: Some("note\rwith\u{0}control".into()),
        container_title: Some("Journal\u{85}Name".into()),
        ..Default::default()
    };
    let out = ris_ser::serialize_items(&[item.clone(), item]);
    for line in out.lines() {
        assert!(line.len() >= 5 && line.as_bytes()[2..5] == *b"  -", "bad line: {line:?}");
    }
    assert_eq!(out.lines().filter(|l| l.starts_with("TY  -")).count(), 2);
    assert_eq!(out.lines().filter(|l| l.starts_with("ER  -")).count(), 2);
    assert_eq!(out.lines().filter(|l| l.starts_with("TI  -")).count(), 2);

    let back = ris_parser::parse_ris(&out);
    assert_eq!(back.entries.len(), 2);
    let it = &back.entries[0].item;
    assert_eq!(it.title.as_deref(), Some("Real TI  - Forged title"));
    assert_eq!(it.author.as_ref().unwrap().len(), 1);
    let abs = it.abstract_.as_deref().unwrap();
    assert!(abs.starts_with("First paragraph. ER  -  TY  - JOUR"), "{abs}");
    assert!(abs.ends_with("Last line tab"), "{abs}");
}

#[test]
fn ris_round_trip() {
    let item = CslItem {
        id: "r".into(),
        item_type: ItemType::ArticleJournal,
        title: Some("A title".into()),
        author: Some(vec![person("Smith", "John"), person("Doe", "Jane")]),
        container_title: Some("Nature".into()),
        issued: Some(DateVariable { date_parts: Some(vec![vec![2024, 3, 15]]), ..Default::default() }),
        doi: Some("10.1038/test".into()),
        abstract_: Some("Line one\nline two".into()),
        ..Default::default()
    };
    let back = ris_parser::parse_ris(&ris_ser::serialize_item(&item));
    assert_eq!(back.entries.len(), 1);
    let it = &back.entries[0].item;
    assert_eq!(it.title, item.title);
    assert_eq!(it.container_title, item.container_title);
    assert_eq!(it.doi, item.doi);
    assert_eq!(it.abstract_.as_deref(), Some("Line one line two"));
    assert_eq!(it.author.as_ref().unwrap()[1].family.as_deref(), Some("Doe"));
}

// =============================================================================
// BibTeX parser (item 12)
// =============================================================================

#[test]
fn bibtex_url_and_doi_are_verbatim() {
    let bib = r"@misc{k, title = {Pages 1--2 --- and more}, url = {https://uni.edu/~prof/a--b.pdf}, doi = {10.1000/a--b~c}}";
    let r = bibtex::parse_bibtex(bib);
    let item = &r.entries[0].item;
    assert_eq!(item.url.as_deref(), Some("https://uni.edu/~prof/a--b.pdf"));
    assert_eq!(item.doi.as_deref(), Some("10.1000/a--b~c"));
    assert_eq!(item.title.as_deref(), Some("Pages 1\u{2013}2 \u{2014} and more"));
}

#[test]
fn bibtex_howpublished_url() {
    let r = bibtex::parse_bibtex(r"@misc{k, title = {T}, howpublished = {\url{https://example.org/~me}}}");
    assert_eq!(r.entries[0].item.url.as_deref(), Some("https://example.org/~me"));
}

#[test]
fn bibtex_em_dash() {
    let r = bibtex::parse_bibtex("@book{k, title = {Before---after}}");
    assert_eq!(r.entries[0].item.title.as_deref(), Some("Before\u{2014}after"));
}

#[test]
fn bibtex_braced_corporate_authors_stay_whole() {
    let r = bibtex::parse_bibtex(
        "@report{k, title = {T}, author = {{World Health Organization} and {Smith and Sons} and Doe, Jane and Ludwig van Beethoven}}",
    );
    let authors = r.entries[0].item.author.as_ref().unwrap();
    assert_eq!(authors.len(), 4, "{authors:?}");
    assert_eq!(authors[0].literal.as_deref(), Some("World Health Organization"));
    assert_eq!(authors[0].family, None);
    assert_eq!(authors[1].literal.as_deref(), Some("Smith and Sons"));
    assert_eq!(authors[2].family.as_deref(), Some("Doe"));
    assert_eq!(authors[2].given.as_deref(), Some("Jane"));
    assert_eq!(authors[3].family.as_deref(), Some("Beethoven"));
    assert_eq!(authors[3].non_dropping_particle.as_deref(), Some("van"));
}

#[test]
fn bibtex_braced_parts_of_names() {
    let r = bibtex::parse_bibtex("@article{k, title = {T}, author = {{Smith}, John and {Barnes, Noble}, Jane and Jean {de La} Fontaine}}");
    let a = r.entries[0].item.author.as_ref().unwrap();
    assert_eq!(a.len(), 3, "{a:?}");
    assert_eq!(a[0].family.as_deref(), Some("Smith"));
    assert_eq!(a[0].given.as_deref(), Some("John"));
    assert_eq!(a[1].family.as_deref(), Some("Barnes, Noble"));
    assert_eq!(a[1].given.as_deref(), Some("Jane"));
    assert_eq!(a[2].family.as_deref(), Some("Fontaine"));
}

#[test]
fn bibtex_non_numeric_year_is_a_literal_date() {
    let r = bibtex::parse_bibtex("@article{k, title = {T}, year = {forthcoming}}");
    let issued = r.entries[0].item.issued.as_ref().unwrap();
    assert_eq!(issued.date_parts, None);
    assert_eq!(issued.literal.as_deref(), Some("forthcoming"));

    // Numeric years are unchanged
    let r = bibtex::parse_bibtex("@article{k, title = {T}, year = {2023}, month = mar}");
    let issued = r.entries[0].item.issued.as_ref().unwrap();
    assert_eq!(issued.date_parts.as_ref().unwrap()[0], vec![2023, 3]);
    assert_eq!(issued.literal, None);
    let json = serde_json::to_value(&r.entries[0].item.issued).unwrap();
    assert_eq!(json, serde_json::json!({ "date-parts": [[2023, 3]] }));
}

// =============================================================================
// CSV round trip (item 13)
// =============================================================================

#[test]
fn csv_round_trip() {
    let items = vec![
        CslItem {
            id: "a".into(),
            item_type: ItemType::PaperConference,
            title: Some("A paper, with a comma".into()),
            author: Some(vec![person("Smith", "John"), person("Doe", "Jane")]),
            issued: Some(DateVariable { date_parts: Some(vec![vec![2021]]), ..Default::default() }),
            container_title: Some("Proceedings of Things".into()),
            page: Some("1-10".into()),
            doi: Some("10.1/a".into()),
            abstract_: Some("Line one.\nLine \"two\".\r\nLine three.".into()),
            ..Default::default()
        },
        CslItem {
            id: "b".into(),
            item_type: ItemType::Chapter,
            title: Some("-starts with a dash".into()),
            container_title: Some("A Book".into()),
            ..Default::default()
        },
        CslItem {
            id: "c".into(),
            item_type: ItemType::Webpage,
            url: Some("https://example.org".into()),
            ..Default::default()
        },
    ];
    for delim in [',', '\t'] {
        let out = csv_ser::serialize_csv(&items, delim, true);
        let back = csv_parser::parse_csv(&out, delim, &csv_parser::default_column_map());
        assert!(back.errors.is_empty(), "{:?}", back.errors);
        assert_eq!(back.entries.len(), 3, "{out}");

        let a = &back.entries[0];
        assert_eq!(a.item_type, ItemType::PaperConference);
        assert_eq!(a.title, items[0].title);
        assert_eq!(a.container_title, items[0].container_title);
        assert_eq!(a.abstract_, items[0].abstract_);
        assert_eq!(a.doi, items[0].doi);
        assert_eq!(a.page, items[0].page);
        assert_eq!(a.issued.as_ref().unwrap().date_parts, Some(vec![vec![2021]]));
        let authors = a.author.as_ref().unwrap();
        assert_eq!(authors.len(), 2);
        assert_eq!(authors[1].family.as_deref(), Some("Doe"));
        assert_eq!(authors[1].given.as_deref(), Some("Jane"));

        let b = &back.entries[1];
        assert_eq!(b.item_type, ItemType::Chapter);
        assert_eq!(b.title.as_deref(), Some("-starts with a dash"));
        assert_eq!(b.container_title.as_deref(), Some("A Book"));

        // No title, but a URL: kept
        let c = &back.entries[2];
        assert_eq!(c.item_type, ItemType::Webpage);
        assert_eq!(c.url.as_deref(), Some("https://example.org"));
    }
}

#[test]
fn csv_csl_type_names() {
    let map = csv_parser::default_column_map();
    for (val, ty) in [
        ("article-journal", ItemType::ArticleJournal),
        ("paper-conference", ItemType::PaperConference),
        ("chapter", ItemType::Chapter),
        ("book", ItemType::Book),
        ("webpage", ItemType::Webpage),
        ("article-newspaper", ItemType::ArticleNewspaper),
        ("Journal Article", ItemType::ArticleJournal),
        ("something else", ItemType::Document),
    ] {
        let r = csv_parser::parse_csv(&format!("type,title\n{val},T\n"), ',', &map);
        assert_eq!(r.entries[0].item_type, ty, "{val}");
    }
}

#[test]
fn csv_rows_without_title_are_kept_when_they_have_data() {
    let map = csv_parser::default_column_map();
    let r = csv_parser::parse_csv("type,title,author,DOI\narticle-journal,,\"Smith, John\",\nbook,,,10.1/x\nbook,,,\n,,,\n", ',', &map);
    assert_eq!(r.entries.len(), 2);
    assert_eq!(r.entries[0].author.as_ref().unwrap()[0].family.as_deref(), Some("Smith"));
    assert_eq!(r.entries[1].doi.as_deref(), Some("10.1/x"));
}

#[test]
fn csv_multiline_quoted_cell() {
    let map = csv_parser::default_column_map();
    let r = csv_parser::parse_csv("title,abstract,year\r\n\"T\",\"para one\r\n\r\npara two\",2020\r\nSecond,,2021\r\n", ',', &map);
    assert_eq!(r.entries.len(), 2);
    assert_eq!(r.entries[0].abstract_.as_deref(), Some("para one\r\n\r\npara two"));
    assert_eq!(r.entries[1].title.as_deref(), Some("Second"));
}

// =============================================================================
// MEDLINE multi-word family names (item 14)
// =============================================================================

fn medline_author(au: &str) -> Name {
    let r = medline::parse_medline(&format!("PMID- 1\nTI  - T\nAU  - {au}\n"));
    r.entries[0].author.as_ref().unwrap()[0].clone()
}

#[test]
fn medline_multi_word_family_names() {
    let n = medline_author("de Azevedo WF");
    assert_eq!(n.family.as_deref(), Some("de Azevedo"));
    assert_eq!(n.given.as_deref(), Some("W. F."));

    let n = medline_author("van der Berg J");
    assert_eq!(n.family.as_deref(), Some("van der Berg"));
    assert_eq!(n.given.as_deref(), Some("J."));

    let n = medline_author("Smith JA");
    assert_eq!(n.family.as_deref(), Some("Smith"));
    assert_eq!(n.given.as_deref(), Some("J. A."));

    let n = medline_author("Kennedy JF Jr");
    assert_eq!(n.family.as_deref(), Some("Kennedy"));
    assert_eq!(n.given.as_deref(), Some("J. F."));
    assert_eq!(n.suffix.as_deref(), Some("Jr"));

    let n = medline_author("Aristotle");
    assert_eq!(n.literal.as_deref(), Some("Aristotle"));
    assert_eq!(n.family, None);
}

// =============================================================================
// Word XML (Low)
// =============================================================================

#[test]
fn word_xml_no_empty_author_block() {
    let items = vec![
        CslItem { id: "a".into(), title: Some("T".into()), author: Some(vec![]), ..Default::default() },
        CslItem { id: "b".into(), title: Some("T".into()), author: Some(vec![Name::default()]), ..Default::default() },
    ];
    let xml = word_xml::serialize_word_xml(&items);
    assert!(!xml.contains("<b:Author>"), "{xml}");
    assert!(!xml.contains("<b:Person>"), "{xml}");
}

#[test]
fn word_xml_container_title_element_by_type() {
    let with = |ty: ItemType| {
        word_xml::serialize_word_xml(&[CslItem {
            id: "x".into(),
            item_type: ty,
            container_title: Some("C".into()),
            author: Some(vec![person("Smith", "John")]),
            ..Default::default()
        }])
    };
    assert!(with(ItemType::ArticleJournal).contains("<b:JournalName>C</b:JournalName>"));
    assert!(with(ItemType::Chapter).contains("<b:BookTitle>C</b:BookTitle>"));
    assert!(with(ItemType::PaperConference).contains("<b:ConferenceName>C</b:ConferenceName>"));
    assert!(with(ItemType::ArticleNewspaper).contains("<b:PeriodicalTitle>C</b:PeriodicalTitle>"));
    assert!(with(ItemType::Webpage).contains("<b:InternetSiteTitle>C</b:InternetSiteTitle>"));
    let chapter = with(ItemType::Chapter);
    assert!(!chapter.contains("JournalName"));
    assert!(chapter.contains("<b:Last>Smith</b:Last>"));
}

// =============================================================================
// Render caching (Low): repeated renders and style switches give the same output
// =============================================================================

#[test]
fn cached_styles_render_the_same() {
    let apa = std::fs::read_to_string("../../browser/chrome/styles/csl/apa7.csl").expect("apa7 style");
    let mla = std::fs::read_to_string("../../browser/chrome/styles/csl/mla9.csl").expect("mla9 style");
    let item = CslItem {
        id: "c".into(),
        item_type: ItemType::ArticleJournal,
        title: Some("Caching".into()),
        author: Some(vec![person("Smith", "John")]),
        container_title: Some("Journal".into()),
        issued: Some(DateVariable { date_parts: Some(vec![vec![2020]]), ..Default::default() }),
        ..Default::default()
    };
    let first_apa = hayagriva_renderer::render_all(&item, &apa).unwrap();
    let first_mla = hayagriva_renderer::render_all(&item, &mla).unwrap();
    assert_ne!(first_apa.bibliography, first_mla.bibliography);
    for _ in 0..3 {
        let a = hayagriva_renderer::render_all(&item, &apa).unwrap();
        let m = hayagriva_renderer::render_all(&item, &mla).unwrap();
        assert_eq!(a.bibliography, first_apa.bibliography);
        assert_eq!(a.intext, first_apa.intext);
        assert_eq!(m.bibliography, first_mla.bibliography);
    }
    // A broken style is still an error, not a cached success
    assert!(hayagriva_renderer::render_all(&item, "<style>").is_err());
    assert!(hayagriva_renderer::render_all(&item, "<style>").is_err());
}

#[test]
fn bibtex_and_separates_names_in_any_case() {
    let r = bibtex::parse_bibtex(
        "@article{k, title = {T}, author = {Lovelace, Ada AND Smith, John And Doe, Jane and {Black and Decker}}}",
    );
    let item = &r.entries[0].item;
    let names = item.author.as_ref().expect("authors");
    assert_eq!(names.len(), 4, "{names:?}");
    assert_eq!((names[1].family.as_deref(), names[1].given.as_deref()), (Some("Smith"), Some("John")));
    assert_eq!((names[2].family.as_deref(), names[2].given.as_deref()), (Some("Doe"), Some("Jane")));
    // Inside braces "and" is part of the name
    assert_eq!(names[3].literal.as_deref(), Some("Black and Decker"));
    // A name that merely contains the letters is not split
    let r = bibtex::parse_bibtex("@book{k, title = {T}, author = {Sandy Anderson}}");
    assert_eq!(r.entries[0].item.author.as_ref().unwrap().len(), 1);
}
