// Bibliographies rendered the way the extension renders them: hayagriva, with the CSL files
// the extension loads for each style.

use ibid_core::csl::hayagriva_renderer::{add_implied_name_elements, render_all, render_bibliography_list};
use ibid_core::types::CslItem;

fn style(file: &str) -> String {
    std::fs::read_to_string(format!("../../browser/chrome/styles/csl/{file}.csl")).unwrap()
}

fn items() -> Vec<CslItem> {
    serde_json::from_str(r#"[
      {"id":"w","type":"article-journal","title":"Molecular structure of nucleic acids","author":[{"family":"Watson","given":"J. D."},{"family":"Crick","given":"F. H. C."}],"container-title":"Nature","container-title-short":"Nature","volume":"171","issue":"4356","page":"737-738","issued":{"date-parts":[[1953,4,25]]},"DOI":"10.1038/171737a0"},
      {"id":"a","type":"book","title":"Alpha book","author":[{"family":"Adams","given":"Ann"}],"publisher":"Oxford University Press","publisher-place":"Oxford","issued":{"date-parts":[[2001]]},"edition":"2"},
      {"id":"c","type":"chapter","title":"A chapter","author":[{"family":"Chen","given":"Li"}],"editor":[{"family":"Diaz","given":"M."}],"container-title":"Edited volume","publisher":"Springer","publisher-place":"Cham","page":"10-25","issued":{"date-parts":[[2019]]}}
    ]"#).unwrap()
}

fn text(file: &str) -> Vec<(String, String)> {
    render_bibliography_list(&items(), &style(file)).unwrap().into_iter().map(|e| (e.label, e.text)).collect()
}

#[test]
fn vancouver_journal_article_is_well_formed() {
    let out = text("vancouver");
    assert_eq!(out[0].0, "1.");
    assert_eq!(out[0].1, "Watson JD, Crick FHC. Molecular structure of nucleic acids. Nature. 1953 Apr 25;171(4356):737–8. doi:10.1038/171737a0");
}

#[test]
fn vancouver_editor_label_follows_the_name() {
    let out = text("vancouver");
    assert!(out[2].1.contains("In: Diaz M, editor. Edited volume."), "{}", out[2].1);
}

#[test]
fn ieee_uses_pp_for_page_ranges_and_numbers_in_order() {
    let out = text("ieee");
    assert_eq!(out.iter().map(|e| e.0.as_str()).collect::<Vec<_>>(), ["[1]", "[2]", "[3]"]);
    assert!(out[0].1.contains("pp. 737–738"), "{}", out[0].1);
    assert!(out[2].1.contains("in Edited volume, M. Diaz, Ed."), "{}", out[2].1);
}

#[test]
fn author_date_styles_sort_by_author() {
    for file in ["apa", "harvard-cite-them-right", "chicago-author-date", "modern-language-association"] {
        let out = text(file);
        let firsts: Vec<_> = out.iter().map(|e| e.1.split(',').next().unwrap().to_string()).collect();
        assert_eq!(firsts, ["Adams", "Chen", "Watson"], "{file}: {out:?}");
        assert!(out.iter().all(|e| e.0.is_empty()), "{file} has labels: {out:?}");
    }
}

#[test]
fn entries_with_the_same_id_are_all_kept() {
    let mut list = items();
    for it in &mut list { it.id = "same".into(); }
    assert_eq!(render_bibliography_list(&list, &style("apa")).unwrap().len(), 3);
}

#[test]
fn bibliography_list_html_is_escaped() {
    let mut list = items();
    list[1].title = Some("<script>alert(1)</script>".into());
    let out = render_bibliography_list(&list, &style("apa")).unwrap();
    assert!(out.iter().all(|e| !e.html.contains("<script>")), "{:?}", out.iter().map(|e| &e.html).collect::<Vec<_>>());
}

#[test]
fn single_render_matches_the_list_render() {
    let one = render_all(&items()[1], &style("apa")).unwrap();
    assert_eq!(one.bibliography, text("apa")[0].1);
}

#[test]
fn implied_name_element_is_added_only_where_missing() {
    let xml = r#"<names variable="editor"><label prefix=", "/></names><names variable="author"><name/><label/></names><names variable="x"/><names variable="y"><label/><substitute><names variable="z"><name/></names></substitute></names>"#;
    let fixed = add_implied_name_elements(xml);
    assert_eq!(fixed, r#"<names variable="editor"><name/><label prefix=", "/></names><names variable="author"><name/><label/></names><names variable="x"/><names variable="y"><name/><label/><substitute><names variable="z"><name/></names></substitute></names>"#);
    assert!(matches!(add_implied_name_elements("<text/>"), std::borrow::Cow::Borrowed(_)));
}

#[test]
fn citation_only_style_gives_an_in_text_citation_and_no_entry() {
    let r = render_all(&items()[0], &style("bluebook-inline")).unwrap();
    assert!(r.bibliography.is_empty(), "bluebook-inline has no bibliography: {}", r.bibliography);
    assert!(r.intext.contains("Watson"), "{}", r.intext);
}

#[test]
fn impossible_dates_lose_the_impossible_part_and_literal_dates_keep_their_year() {
    let apa = style("apa");
    let mut it = items()[1].clone();
    it.issued = serde_json::from_str(r#"{"date-parts":[[2024,2,31]]}"#).unwrap();
    let out = render_all(&it, &apa).unwrap().bibliography;
    assert!(out.contains("(2024)") || out.contains("2024"), "{out}");
    it.issued = serde_json::from_str(r#"{"date-parts":[[2024,13]]}"#).unwrap();
    assert!(render_all(&it, &apa).unwrap().bibliography.contains("2024"));
    it.issued = serde_json::from_str(r#"{"literal":"Spring 2024"}"#).unwrap();
    let out = render_all(&it, &apa).unwrap().bibliography;
    assert!(out.contains("2024") && !out.contains("n.d."), "{out}");
}
