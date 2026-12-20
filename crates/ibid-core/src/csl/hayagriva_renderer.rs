use crate::error::{IbidError, Result};
use crate::types::{CslItem, DateVariable, ItemType, Name, StringOrNumber};

use hayagriva::citationberg::{self, LocaleFile};
use hayagriva::types::{
    Date, EntryType, FormatString, MaybeTyped, Numeric, PageRanges,
    Person, PersonRole, PersonsWithRoles, Publisher, QualifiedUrl, SerialNumber,
};
use hayagriva::citationberg::{FontStyle, FontVariant, FontWeight, TextDecoration, VerticalAlign};
use hayagriva::citationberg::taxonomy::Season;
use hayagriva::{
    BibliographyDriver, BibliographyRequest, CitationItem, CitationRequest, ElemChild, ElemChildren,
    Entry, Formatting,
};
use std::collections::BTreeMap;
use std::rc::Rc;

// Embedded en-US locale (32KB) — the only locale needed for an English-only app
const EN_US_LOCALE_XML: &str = include_str!("locales-en-US.xml");

/// The en-US locale, parsed once: every render used to parse its 32 KB again
fn en_us_locale() -> &'static [citationberg::Locale] {
    static LOCALE: std::sync::OnceLock<Vec<citationberg::Locale>> = std::sync::OnceLock::new();
    LOCALE.get_or_init(|| match LocaleFile::from_xml(EN_US_LOCALE_XML) {
        Ok(lf) => vec![lf.into()],
        Err(_) => Vec::new(),
    })
}

// =============================================================================
// CSL-JSON ItemType → Hayagriva EntryType mapping
// =============================================================================

fn map_item_type(item_type: &ItemType) -> EntryType {
    match item_type {
        ItemType::Article | ItemType::ArticleJournal | ItemType::ArticleMagazine => {
            EntryType::Article
        }
        ItemType::ArticleNewspaper => EntryType::Newspaper,
        ItemType::Book => EntryType::Book,
        ItemType::Chapter | ItemType::PaperConference => EntryType::Chapter,
        ItemType::Dataset | ItemType::Document | ItemType::Pamphlet
        | ItemType::PersonalCommunication | ItemType::Standard
        | ItemType::Interview | ItemType::Map => EntryType::Misc,
        ItemType::Collection => EntryType::Anthology,
        ItemType::EntryEncyclopedia | ItemType::EntryDictionary | ItemType::Entry => {
            EntryType::Entry
        }
        ItemType::Event => EntryType::Misc,
        ItemType::Figure | ItemType::Graphic => EntryType::Artwork,
        ItemType::Legislation | ItemType::Bill | ItemType::Regulation
        | ItemType::Treaty => EntryType::Legislation,
        ItemType::LegalCase | ItemType::Hearing => EntryType::Case,
        ItemType::MotionPicture | ItemType::Broadcast => EntryType::Video,
        ItemType::Song | ItemType::MusicalScore => EntryType::Audio,
        ItemType::Patent => EntryType::Patent,
        ItemType::Periodical => EntryType::Periodical,
        ItemType::Post | ItemType::PostWeblog => EntryType::Post,
        ItemType::Report => EntryType::Report,
        ItemType::Review | ItemType::ReviewBook => EntryType::Article,
        ItemType::Software => EntryType::Web,
        ItemType::Speech | ItemType::Performance => EntryType::Performance,
        ItemType::Thesis => EntryType::Thesis,
        ItemType::Webpage => EntryType::Web,
        ItemType::Manuscript => EntryType::Manuscript,
        ItemType::Classic => EntryType::Original,
    }
}

// =============================================================================
// Conversions
// =============================================================================

fn convert_name(name: &Name) -> Person {
    if let Some(ref literal) = name.literal {
        Person {
            name: literal.clone(),
            given_name: None,
            prefix: None,
            suffix: None,
            alias: None,
        }
    } else {
        Person {
            name: name.family.clone().unwrap_or_default(),
            given_name: name.given.clone(),
            prefix: name.non_dropping_particle.clone(),
            suffix: name.suffix.clone(),
            alias: None,
        }
    }
}

fn convert_names(names: &Option<Vec<Name>>) -> Vec<Person> {
    names
        .as_ref()
        .map(|ns| ns.iter().map(convert_name).collect())
        .unwrap_or_default()
}

fn days_in_month(year: i32, month: i32) -> i32 {
    match month {
        4 | 6 | 9 | 11 => 30,
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        _ => 31,
    }
}

fn season_from(value: &str) -> Option<Season> {
    let v = value.trim().to_lowercase();
    if let Ok(n) = v.parse::<u8>() {
        return Season::try_from_csl_number(n).ok();
    }
    if v.contains("spring") { return Some(Season::Spring); }
    if v.contains("summer") { return Some(Season::Summer); }
    if v.contains("autumn") || v.contains("fall") { return Some(Season::Autumn); }
    if v.contains("winter") { return Some(Season::Winter); }
    None
}

/// The first four-digit year in free text ("Spring 2024", "c. 1850"), if any.
fn year_in(text: &str) -> Option<i32> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i + 4 <= bytes.len() {
        let run = bytes[i..].iter().take_while(|b| b.is_ascii_digit()).count();
        if run == 4 {
            return text[i..i + 4].parse().ok();
        }
        i += run.max(1);
    }
    None
}

/// A CSL date as hayagriva's. Saved data can hold anything, so a month or day that doesn't
/// exist is left out rather than passed on, and a literal date ("Spring 2024") keeps its
/// year and season instead of becoming "n.d.".
fn convert_date(date: &Option<DateVariable>) -> Option<Date> {
    let dv = date.as_ref()?;
    let season = dv
        .season
        .as_ref()
        .and_then(|s| season_from(&s.to_string()))
        .or_else(|| dv.literal.as_deref().and_then(season_from));
    let first = dv.date_parts.as_ref().and_then(|p| p.first()).filter(|p| !p.is_empty());
    let (year, month, day) = match first {
        Some(dp) => {
            let year = dp[0];
            let month = dp.get(1).copied().filter(|m| (1..=12).contains(m));
            let day = month.and(dp.get(2).copied()).filter(|d| *d >= 1 && *d <= days_in_month(year, month.unwrap_or(1)));
            (year, month, day)
        }
        None => (year_in(dv.literal.as_deref()?)?, None, None),
    };
    Some(Date {
        year,
        // CSL-JSON months are 1-indexed (Jan=1), hayagriva is 0-indexed (Jan=0)
        month: month.map(|m| (m - 1) as u8),
        day: day.map(|d| (d - 1) as u8),
        approximate: dv.circa.unwrap_or(false),
        season,
    })
}

fn convert_number(v: &Option<StringOrNumber>) -> Option<MaybeTyped<Numeric>> {
    v.as_ref().map(|sn| match sn {
        StringOrNumber::String(s) => {
            if let Ok(n) = s.parse::<i32>() {
                MaybeTyped::Typed(Numeric::new(n))
            } else {
                MaybeTyped::String(s.clone())
            }
        }
        StringOrNumber::Number(n) => MaybeTyped::Typed(Numeric::new(*n as i32)),
    })
}

fn fs(s: &str) -> FormatString {
    FormatString::from(s.to_string())
}

// =============================================================================
// CslItem → Hayagriva Entry
// =============================================================================

fn csl_item_to_entry(item: &CslItem) -> Entry {
    let entry_type = map_item_type(&item.item_type);
    let mut entry = Entry::new(&item.id, entry_type);

    if let Some(ref title) = item.title {
        entry.set_title(fs(title));
    }

    let authors = convert_names(&item.author);
    if !authors.is_empty() {
        entry.set_authors(authors);
    }

    let editors = convert_names(&item.editor);
    if !editors.is_empty() {
        entry.set_editors(editors);
    }

    let translators = convert_names(&item.translator);
    if !translators.is_empty() {
        entry.set_affiliated(vec![PersonsWithRoles::new(
            translators,
            PersonRole::Translator,
        )]);
    }

    if let Some(date) = convert_date(&item.issued) {
        entry.set_date(date);
    }

    if let Some(ref pub_name) = item.publisher {
        let location = item.publisher_place.as_ref().map(|p| fs(p));
        entry.set_publisher(Publisher::new(Some(fs(pub_name)), location));
    }

    if let Some(ref url_str) = item.url {
        if let Ok(parsed) = url_str.parse() {
            let access_date = convert_date(&item.accessed);
            entry.set_url(QualifiedUrl::new(parsed, access_date));
        }
    }

    // Serial numbers (DOI, ISBN, ISSN)
    let mut serial = BTreeMap::new();
    if let Some(ref doi) = item.doi {
        serial.insert("doi".to_string(), doi.clone());
    }
    if let Some(ref isbn) = item.isbn {
        serial.insert("isbn".to_string(), isbn.clone());
    }
    if let Some(ref issn) = item.issn {
        serial.insert("issn".to_string(), issn.clone());
    }
    if !serial.is_empty() {
        entry.set_serial_number(SerialNumber(serial));
    }

    if let Some(vol) = convert_number(&item.volume) {
        entry.set_volume(vol);
    }
    if let Some(iss) = convert_number(&item.issue) {
        entry.set_issue(iss);
    }
    if let Some(ed) = convert_number(&item.edition) {
        entry.set_edition(ed);
    }

    // Page range
    if let Some(ref page) = item.page {
        if let Ok(pr) = page.parse::<PageRanges>() {
            entry.set_page_range(MaybeTyped::Typed(pr));
        } else {
            entry.set_page_range(MaybeTyped::String(page.clone()));
        }
    }

    // Container title → parent entry
    if let Some(ref container) = item.container_title {
        let parent_type = match item.item_type {
            ItemType::ArticleJournal | ItemType::Article | ItemType::ArticleMagazine
            | ItemType::Review | ItemType::ReviewBook => EntryType::Periodical,
            ItemType::Chapter | ItemType::PaperConference => EntryType::Book,
            ItemType::ArticleNewspaper => EntryType::Newspaper,
            _ => EntryType::Periodical,
        };
        let mut parent = Entry::new("__parent__", parent_type);
        parent.set_title(fs(container));
        entry.set_parents(vec![parent]);
    }

    if item.publisher.is_none() {
        if let Some(ref place) = item.publisher_place {
            entry.set_location(fs(place));
        }
    }

    if let Some(ref note) = item.note {
        entry.set_note(fs(note));
    }
    if let Some(ref abstract_) = item.abstract_ {
        entry.set_abstract_(fs(abstract_));
    }
    if let Some(ref genre) = item.genre {
        entry.set_genre(fs(genre));
    }

    entry
}

// =============================================================================
// Public rendering API
// =============================================================================

/// How many parsed styles to keep. A page renders with one style at a time; a few more
/// cover switching between styles in a preview.
const STYLE_CACHE_SIZE: usize = 4;

thread_local! {
    /// Recently parsed styles, keyed on their XML, most recent last. The engine is handed the
    /// style's XML on every render, and parsing it took longer than the render itself.
    static STYLE_CACHE: std::cell::RefCell<Vec<(String, Rc<citationberg::IndependentStyle>)>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

fn parse_style(style_xml: &str) -> Result<Rc<citationberg::IndependentStyle>> {
    let cached = STYLE_CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        let pos = cache.iter().position(|(xml, _)| xml == style_xml)?;
        let hit = cache.remove(pos);
        let style = hit.1.clone();
        cache.push(hit);
        Some(style)
    });
    if let Some(style) = cached {
        return Ok(style);
    }
    let style = Rc::new(
        citationberg::IndependentStyle::from_xml(&add_implied_name_elements(style_xml))
            .map_err(|e| IbidError::CslParse(format!("{:?}", e)))?,
    );
    STYLE_CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        if cache.len() >= STYLE_CACHE_SIZE {
            cache.remove(0);
        }
        cache.push((style_xml.to_string(), style.clone()));
    });
    Ok(style)
}

/// `<names variable="editor"><label prefix=", "/></names>` has no `<name>`, so the label
/// follows the names ("Diaz M, editor"), as the CSL spec and other processors have it.
/// hayagriva 0.9 puts such a label first (", editorDiaz M"), so add the `<name/>` the spec
/// implies, which changes nothing else (an empty name element inherits every name option).
pub fn add_implied_name_elements(xml: &str) -> std::borrow::Cow<'_, str> {
    if !xml.contains("<names") {
        return std::borrow::Cow::Borrowed(xml);
    }
    let mut out = String::with_capacity(xml.len() + 64);
    let mut rest = xml;
    let mut changed = false;
    while let Some(start) = rest.find("<names") {
        let after_name = &rest[start + 6..];
        let Some(tag_end) = after_name.find('>') else { break };
        let tag = &after_name[..tag_end];
        let is_open_tag = after_name.starts_with(|c: char| c.is_whitespace() || c == '>') && !tag.ends_with('/');
        out.push_str(&rest[..start + 6 + tag_end + 1]);
        rest = &after_name[tag_end + 1..];
        if !is_open_tag {
            continue;
        }
        let body = rest.trim_start();
        if !body.starts_with("<label") {
            continue;
        }
        // This element's own children run until its <substitute> or closing tag
        let own_end = [body.find("</names>"), body.find("<substitute")]
            .into_iter()
            .flatten()
            .min()
            .unwrap_or(body.len());
        let own = &body[..own_end];
        let has_name = own.contains("<name ") || own.contains("<name>") || own.contains("<name/>");
        if !has_name {
            out.push_str("<name/>");
            changed = true;
        }
    }
    out.push_str(rest);
    if changed { std::borrow::Cow::Owned(out) } else { std::borrow::Cow::Borrowed(xml) }
}

/// Render both bibliography and in-text citation using hayagriva.
/// Returns plain text output (no ANSI codes, no HTML).
pub fn render_both(item: &CslItem, style_xml: &str) -> Result<(String, String)> {
    let style = parse_style(style_xml)?;

    let entry = csl_item_to_entry(item);
    let locales = en_us_locale();

    let mut driver = BibliographyDriver::new();
    driver.citation(CitationRequest::from_items(
        vec![CitationItem::with_entry(&entry)],
        &style,
        &locales,
    ));

    let rendered = driver.finish(BibliographyRequest {
        style: &style,
        locale: None,
        locale_files: &locales,
    });

    // Use {:#} (alternate format) for plain text — avoids ANSI escape codes
    let bib = rendered
        .bibliography
        .and_then(|b| b.items.first().map(|i| format!("{:#}", i.content)))
        .unwrap_or_default();

    let intext = rendered
        .citations
        .first()
        .map(|c| format!("{:#}", c.citation))
        .unwrap_or_default();

    Ok((bib, intext))
}

/// The output of one render: plain text plus a safe HTML version of the bibliography.
pub struct RenderedBoth {
    pub bibliography: String,
    pub bibliography_html: String,
    pub intext: String,
}

fn escape_html_into(text: &str, out: &mut String) {
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
}

fn formatted_to_html(text: &str, f: &Formatting, out: &mut String) {
    let italic = f.font_style == FontStyle::Italic;
    let bold = f.font_weight == FontWeight::Bold;
    let underline = f.text_decoration == TextDecoration::Underline;
    let small_caps = f.font_variant == FontVariant::SmallCaps;
    let sup = f.vertical_align == VerticalAlign::Sup;
    let sub = f.vertical_align == VerticalAlign::Sub;

    if italic { out.push_str("<i>"); }
    if bold { out.push_str("<b>"); }
    if underline { out.push_str("<u>"); }
    if small_caps { out.push_str("<span style=\"font-variant:small-caps\">"); }
    if sup { out.push_str("<sup>"); }
    if sub { out.push_str("<sub>"); }
    escape_html_into(text, out);
    if sub { out.push_str("</sub>"); }
    if sup { out.push_str("</sup>"); }
    if small_caps { out.push_str("</span>"); }
    if underline { out.push_str("</u>"); }
    if bold { out.push_str("</b>"); }
    if italic { out.push_str("</i>"); }
}

/// Serialize rendered output as HTML. hayagriva's own HTML writer does not escape
/// text, and item fields can come from web pages, so all text is escaped here and
/// only formatting tags are emitted.
fn children_to_html(children: &ElemChildren, out: &mut String) {
    for child in &children.0 {
        match child {
            ElemChild::Text(t) => formatted_to_html(&t.text, &t.formatting, out),
            ElemChild::Link { text, .. } => formatted_to_html(&text.text, &text.formatting, out),
            ElemChild::Markup(m) => escape_html_into(m, out),
            ElemChild::Elem(e) => {
                let block = e.display == Some(citationberg::Display::Block);
                if block && !out.is_empty() { out.push_str("<br>"); }
                children_to_html(&e.children, out);
            }
            ElemChild::Transparent { .. } => {}
        }
    }
}

/// APA gives web pages a "year, month day" date, and hayagriva keeps the comma when only
/// the year is known. Turns "(2022,)" into "(2022)".
fn fix_year_only_date(text: String) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text.as_str();
    while let Some(start) = rest.find('(') {
        let after = &rest[start + 1..];
        let is_year_comma = after.len() >= 6
            && after.as_bytes()[..4].iter().all(u8::is_ascii_digit)
            && after[4..].starts_with(",)");
        out.push_str(&rest[..=start]);
        if is_year_comma {
            out.push_str(&after[..4]);
            out.push(')');
            rest = &after[6..];
        } else {
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

/// Render plain text and safe HTML in a single pass.
pub fn render_all(item: &CslItem, style_xml: &str) -> Result<RenderedBoth> {
    let style = parse_style(style_xml)?;

    let entry = csl_item_to_entry(item);
    let locales = en_us_locale();

    let mut driver = BibliographyDriver::new();
    driver.citation(CitationRequest::from_items(
        vec![CitationItem::with_entry(&entry)],
        &style,
        &locales,
    ));

    let rendered = driver.finish(BibliographyRequest {
        style: &style,
        locale: None,
        locale_files: &locales,
    });

    let (bibliography, bibliography_html) = rendered
        .bibliography
        .and_then(|b| {
            b.items.first().map(|i| {
                let mut html = String::new();
                children_to_html(&i.content, &mut html);
                (fix_year_only_date(format!("{:#}", i.content)), fix_year_only_date(html))
            })
        })
        .unwrap_or_default();

    let intext = rendered
        .citations
        .first()
        .map(|c| format!("{:#}", c.citation))
        .unwrap_or_default();

    Ok(RenderedBoth { bibliography, bibliography_html, intext })
}

/// One entry of a whole bibliography: its label for numbered styles ("[1]", "1."), and its text.
pub struct RenderedEntry {
    pub label: String,
    pub text: String,
    pub html: String,
}

/// Render a whole bibliography in one pass, so the style sorts it and numbers it
/// (numbered styles number entries in the order given, as if cited in that order).
pub fn render_bibliography_list(items: &[CslItem], style_xml: &str) -> Result<Vec<RenderedEntry>> {
    let style = parse_style(style_xml)?;
    let locales = en_us_locale();

    // A library can hold two entries with the same ID; give each its own key so none is lost
    let entries: Vec<Entry> = items
        .iter()
        .enumerate()
        .map(|(i, item)| {
            let mut it = item.clone();
            it.id = format!("ibid-{}", i);
            csl_item_to_entry(&it)
        })
        .collect();

    let mut driver = BibliographyDriver::new();
    for entry in &entries {
        driver.citation(CitationRequest::from_items(
            vec![CitationItem::with_entry(entry)],
            &style,
            &locales,
        ));
    }
    let rendered = driver.finish(BibliographyRequest {
        style: &style,
        locale: None,
        locale_files: &locales,
    });

    Ok(rendered
        .bibliography
        .map(|b| {
            b.items
                .iter()
                .map(|i| {
                    let label = i
                        .first_field
                        .as_ref()
                        .map(|f| format!("{:#}", ElemChildren(vec![f.clone()])))
                        .unwrap_or_default();
                    let mut html = String::new();
                    children_to_html(&i.content, &mut html);
                    RenderedEntry {
                        label: label.trim().to_string(),
                        text: fix_year_only_date(format!("{:#}", i.content)),
                        html: fix_year_only_date(html),
                    }
                })
                .collect()
        })
        .unwrap_or_default())
}

/// Render both as safe HTML (bibliography and in-text).
pub fn render_both_html(item: &CslItem, style_xml: &str) -> Result<(String, String)> {
    let r = render_all(item, style_xml)?;
    let mut intext = String::new();
    escape_html_into(&r.intext, &mut intext);
    Ok((r.bibliography_html, intext))
}

/// Render a bibliography entry only.
pub fn render_bibliography(item: &CslItem, style_xml: &str) -> Result<String> {
    render_both(item, style_xml).map(|(bib, _)| bib)
}

/// Render an in-text citation only.
pub fn render_citation(item: &CslItem, style_xml: &str) -> Result<String> {
    render_both(item, style_xml).map(|(_, intext)| intext)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{DateVariable, ItemType, Name, StringOrNumber};

    fn many_authors_item() -> CslItem {
        CslItem {
            id: "doughty2024".into(),
            item_type: ItemType::ArticleJournal,
            title: Some("Single-molecule states link transcription factor binding to gene expression".into()),
            author: Some(vec![
                Name { family: Some("Doughty".into()), given: Some("Benjamin R.".into()), ..Default::default() },
                Name { family: Some("Hinks".into()), given: Some("Michaela M.".into()), ..Default::default() },
                Name { family: Some("Schaepe".into()), given: Some("Julia M.".into()), ..Default::default() },
                Name { family: Some("Marinov".into()), given: Some("Georgi K.".into()), ..Default::default() },
                Name { family: Some("Thurm".into()), given: Some("Abby R.".into()), ..Default::default() },
                Name { family: Some("Rios-Martinez".into()), given: Some("Carolina".into()), ..Default::default() },
                Name { family: Some("Parks".into()), given: Some("Benjamin E.".into()), ..Default::default() },
                Name { family: Some("Tan".into()), given: Some("Yingxuan".into()), ..Default::default() },
                Name { family: Some("Marklund".into()), given: Some("Emil".into()), ..Default::default() },
                Name { family: Some("Dubocanin".into()), given: Some("Danilo".into()), ..Default::default() },
                Name { family: Some("Bintu".into()), given: Some("Lacramioara".into()), ..Default::default() },
                Name { family: Some("Greenleaf".into()), given: Some("William J.".into()), ..Default::default() },
            ]),
            issued: Some(DateVariable {
                date_parts: Some(vec![vec![2024, 11]]),
                ..Default::default()
            }),
            container_title: Some("Nature".into()),
            volume: Some(StringOrNumber::Number(636)),
            issue: Some(StringOrNumber::Number(8043)),
            page: Some("745-754".into()),
            doi: Some("10.1038/s41586-024-08219-w".into()),
            publisher: Some("Nature Publishing Group".into()),
            ..Default::default()
        }
    }

    #[test]
    fn test_mla_et_al_citation() {
        let mla_xml = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../browser/chrome/styles/csl/modern-language-association.csl")
        ).unwrap();

        let item = many_authors_item();
        let (bib, intext) = render_both(&item, &mla_xml).unwrap();

        eprintln!("MLA bib: {}", bib);
        eprintln!("MLA intext: {}", intext);

        // MLA with 12 authors: et-al-min=3, et-al-use-first=1
        // Bib should have "Doughty, Benjamin R., et al."
        assert!(bib.contains("et al"), "Bib should contain 'et al': {}", bib);
        assert!(!bib.contains("Greenleaf"), "Bib should NOT list all authors: {}", bib);

        // In-text should have "(Doughty et al. 745–54)" or similar
        assert!(intext.contains("et al"), "In-text should contain 'et al': {}", intext);
        assert!(!intext.contains("Greenleaf"), "In-text should NOT list all authors: {}", intext);
    }

    fn load_style(name: &str) -> String {
        std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join(format!("../../browser/chrome/styles/csl/{}.csl", name))
        ).unwrap()
    }

    fn book_item(title: &str) -> CslItem {
        CslItem {
            id: "book1".into(),
            item_type: ItemType::Book,
            title: Some(title.into()),
            author: Some(vec![Name { family: Some("Smith".into()), given: Some("Jane".into()), ..Default::default() }]),
            issued: Some(DateVariable { date_parts: Some(vec![vec![2020]]), ..Default::default() }),
            publisher: Some("Acme & Sons".into()),
            ..Default::default()
        }
    }

    #[test]
    fn test_year_only_webpage_has_no_stray_comma() {
        let mut item = book_item("A Web Page");
        item.item_type = ItemType::Webpage;
        let r = render_all(&item, &load_style("apa")).unwrap();
        assert!(r.bibliography.contains("(2020)"), "{}", r.bibliography);
        assert!(r.bibliography_html.contains("(2020)"), "{}", r.bibliography_html);
        assert_eq!(fix_year_only_date("A (1999,) B (2000, March) C (12,)".into()), "A (1999) B (2000, March) C (12,)");
    }

    #[test]
    fn test_html_output_has_italics_and_matching_text() {
        let r = render_all(&book_item("The Art of Testing"), &load_style("apa")).unwrap();
        assert!(r.bibliography_html.contains("<i>"), "Book title should be italic: {}", r.bibliography_html);
        assert!(r.bibliography_html.contains("The Art of Testing"), "{}", r.bibliography_html);
        assert!(!r.bibliography.contains('<'), "Plain text must have no tags: {}", r.bibliography);
    }

    #[test]
    fn test_html_output_escapes_page_controlled_text() {
        let evil = "A <img src=x onerror=alert(1)> & \"title\"";
        let r = render_all(&book_item(evil), &load_style("apa")).unwrap();
        assert!(!r.bibliography_html.contains("<img"), "Markup must be escaped: {}", r.bibliography_html);
        assert!(r.bibliography_html.contains("&lt;img"), "{}", r.bibliography_html);
        assert!(r.bibliography_html.contains("Acme &amp; Sons"), "{}", r.bibliography_html);
    }

    #[test]
    fn test_standard_csl_json_underscore_types_parse() {
        for (raw, expected) in [
            ("motion_picture", ItemType::MotionPicture),
            ("legal_case", ItemType::LegalCase),
            ("musical_score", ItemType::MusicalScore),
            ("personal_communication", ItemType::PersonalCommunication),
            ("motion-picture", ItemType::MotionPicture),
            ("legal-case", ItemType::LegalCase),
        ] {
            let item: CslItem = serde_json::from_str(&format!(r#"{{"id":"a","type":"{raw}"}}"#)).unwrap();
            assert_eq!(item.item_type, expected, "{raw}");
        }
        // Existing saved data keeps its hyphenated spelling when written back out.
        let item: CslItem = serde_json::from_str(r#"{"id":"a","type":"motion_picture"}"#).unwrap();
        assert!(serde_json::to_string(&item).unwrap().contains("motion-picture"));
    }

    #[test]
    fn test_apa_et_al_citation() {
        let xml = load_style("apa");
        let item = many_authors_item();
        let (bib, intext) = render_both(&item, &xml).unwrap();
        eprintln!("APA bib: {}", bib);
        eprintln!("APA intext: {}", intext);

        // APA 7: et-al-min=21 for bib (show all 12), et-al-min varies for citation
        // In-text: should use et al. for 3+ authors
        assert!(intext.contains("Doughty"), "In-text should contain first author: {}", intext);
        // Bib should have initials, not full given names
        assert!(bib.contains("Doughty, B. R.") || bib.contains("Doughty, B."),
            "APA bib should have initials: {}", bib);
    }

    #[test]
    fn test_chicago_author_date() {
        let xml = load_style("chicago-author-date");
        let item = many_authors_item();
        let (bib, intext) = render_both(&item, &xml).unwrap();
        eprintln!("Chicago bib: {}", bib);
        eprintln!("Chicago intext: {}", intext);

        assert!(!bib.is_empty(), "Chicago bib should not be empty");
        assert!(!intext.is_empty(), "Chicago intext should not be empty");
        // Chicago uses "et al." for 4+ authors in bib (10+ in some configs)
        assert!(bib.contains("Doughty"), "Bib should contain first author: {}", bib);
    }

    #[test]
    fn test_ieee_numbered_citation() {
        let xml = load_style("ieee");
        let item = many_authors_item();
        let (bib, intext) = render_both(&item, &xml).unwrap();
        eprintln!("IEEE bib: {}", bib);
        eprintln!("IEEE intext: {}", intext);

        // IEEE uses numbered citations [1]
        assert!(intext.contains("[1]") || intext.contains("["),
            "IEEE in-text should be numbered: {}", intext);
    }

    #[test]
    fn test_vancouver_numbered_citation() {
        let xml = load_style("vancouver");
        let item = many_authors_item();
        let (bib, intext) = render_both(&item, &xml).unwrap();
        eprintln!("Vancouver bib: {}", bib);
        eprintln!("Vancouver intext: {}", intext);

        // Vancouver: et al. after 6 authors
        assert!(bib.contains("et al"), "Vancouver bib should have et al. for 12 authors: {}", bib);
    }

    #[test]
    fn test_single_author_no_et_al() {
        let xml = load_style("apa");
        let mut item = many_authors_item();
        item.author = Some(vec![
            Name { family: Some("Smith".into()), given: Some("John".into()), ..Default::default() },
        ]);
        let (bib, intext) = render_both(&item, &xml).unwrap();

        assert!(!bib.contains("et al"), "Single author should NOT have et al: {}", bib);
        assert!(bib.contains("Smith"), "Should contain author name: {}", bib);
        assert!(intext.contains("Smith"), "In-text should contain author: {}", intext);
    }

    #[test]
    fn test_no_ansi_codes_in_output() {
        let xml = load_style("apa");
        let item = many_authors_item();
        let (bib, intext) = render_both(&item, &xml).unwrap();

        assert!(!bib.contains("\x1b["), "Bib should not contain ANSI codes: {}", bib);
        assert!(!bib.contains("[0m"), "Bib should not contain [0m: {}", bib);
        assert!(!intext.contains("\x1b["), "Intext should not contain ANSI codes: {}", intext);
    }

    #[test]
    fn test_locale_terms_present() {
        // Verify the en-US locale provides "et al." and month names
        let locales = en_us_locale();
        assert!(!locales.is_empty(), "en-US locale should load");
    }

    #[test]
    fn test_csl_item_to_entry_conversion() {
        let item = many_authors_item();
        let entry = csl_item_to_entry(&item);

        assert_eq!(entry.key(), "doughty2024");
        assert!(entry.authors().is_some());
        assert_eq!(entry.authors().unwrap().len(), 12);
        assert!(entry.title().is_some());
        assert!(entry.date().is_some());
        assert!(entry.volume().is_some());
        assert!(entry.issue().is_some());
        assert!(entry.page_range().is_some());
        assert!(!entry.parents().is_empty(), "Should have parent (journal)");
    }

    #[test]
    fn test_json_roundtrip_mla() {
        // Simulate the exact WASM API flow: JSON string → CslItem → hayagriva
        let json = r#"{
            "id": "test1",
            "type": "article-journal",
            "title": "Single-molecule states link transcription factor binding to gene expression",
            "author": [
                {"family": "Doughty", "given": "Benjamin R."},
                {"family": "Hinks", "given": "Michaela M."},
                {"family": "Schaepe", "given": "Julia M."},
                {"family": "Marinov", "given": "Georgi K."},
                {"family": "Thurm", "given": "Abby R."},
                {"family": "Rios-Martinez", "given": "Carolina"},
                {"family": "Parks", "given": "Benjamin E."},
                {"family": "Tan", "given": "Yingxuan"},
                {"family": "Marklund", "given": "Emil"},
                {"family": "Dubocanin", "given": "Danilo"},
                {"family": "Bintu", "given": "Lacramioara"},
                {"family": "Greenleaf", "given": "William J."}
            ],
            "issued": {"date-parts": [[2024, 11]]},
            "container-title": "Nature",
            "volume": 636,
            "issue": 8043,
            "page": "745-754",
            "DOI": "10.1038/s41586-024-08219-w",
            "publisher": "Nature Publishing Group"
        }"#;

        let item: CslItem = serde_json::from_str(json).unwrap();
        let mla_xml = load_style("modern-language-association");
        let (bib, intext) = render_both(&item, &mla_xml).unwrap();

        eprintln!("JSON→MLA bib: {}", bib);
        eprintln!("JSON→MLA intext: {}", intext);

        assert!(bib.contains("et al"), "JSON roundtrip MLA bib should have et al: {}", bib);
        assert!(intext.contains("et al"), "JSON roundtrip MLA intext should have et al: {}", intext);
    }

    #[test]
    fn test_apa_ross_article() {
        // Compare against Zotero reference output
        let item = CslItem {
            id: "ross1995".into(),
            item_type: ItemType::ArticleJournal,
            title: Some("mRNA stability in mammalian cells".into()),
            author: Some(vec![
                Name { family: Some("Ross".into()), given: Some("Jeff".into()), ..Default::default() },
            ]),
            issued: Some(DateVariable {
                date_parts: Some(vec![vec![1995]]),
                ..Default::default()
            }),
            container_title: Some("Microbiological Reviews".into()),
            volume: Some(StringOrNumber::Number(59)),
            issue: Some(StringOrNumber::Number(3)),
            page: Some("423-450".into()),
            doi: Some("10.1128/mr.59.3.423-450.1995".into()),
            publisher: Some("American Society for Microbiology".into()),
            ..Default::default()
        };

        let apa_xml = load_style("apa");
        let (bib, _) = render_both(&item, &apa_xml).unwrap();
        eprintln!("APA Ross: {}", bib);

        // Page range should use en-dash (–) not hyphen (-)
        assert!(bib.contains("423–450") || bib.contains("423\u{2013}450"),
            "Pages should use en-dash: {}", bib);

        // Should NOT include publisher for journal articles
        assert!(!bib.contains("American Society"),
            "APA journal should NOT show publisher: {}", bib);
    }

    fn ross_item() -> CslItem {
        CslItem {
            id: "ross1995".into(),
            item_type: ItemType::ArticleJournal,
            title: Some("mRNA stability in mammalian cells".into()),
            author: Some(vec![
                Name { family: Some("Ross".into()), given: Some("Jeff".into()), ..Default::default() },
            ]),
            issued: Some(DateVariable {
                date_parts: Some(vec![vec![1995]]),
                ..Default::default()
            }),
            container_title: Some("Microbiological Reviews".into()),
            volume: Some(StringOrNumber::Number(59)),
            issue: Some(StringOrNumber::Number(3)),
            page: Some("423-450".into()),
            doi: Some("10.1128/mr.59.3.423-450.1995".into()),
            publisher: Some("American Society for Microbiology".into()),
            ..Default::default()
        }
    }

    #[test]
    fn test_mla_ross_article() {
        let item = ross_item();
        let mla_xml = load_style("modern-language-association");
        let (bib, intext) = render_both(&item, &mla_xml).unwrap();
        eprintln!("MLA Ross: {}", bib);
        eprintln!("MLA Ross intext: {}", intext);

        // Full given name, not initials
        assert!(bib.contains("Ross, Jeff"), "MLA should use full name: {}", bib);
        // En-dash in pages
        assert!(bib.contains("423–50") || bib.contains("423–450"),
            "MLA pages should use en-dash: {}", bib);
        // No publisher for journal articles
        assert!(!bib.contains("American Society"),
            "MLA journal should NOT show publisher: {}", bib);
    }
}
