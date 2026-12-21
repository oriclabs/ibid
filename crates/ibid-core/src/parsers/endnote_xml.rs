use quick_xml::Reader;
use quick_xml::events::Event;

use crate::types::{CslItem, DateVariable, ItemType, Name, StringOrNumber};

#[derive(Debug, Clone)]
pub struct ParseResult {
    pub entries: Vec<CslItem>,
    pub errors: Vec<String>,
}

/// Parse EndNote XML export into CSL-JSON items
pub fn parse_endnote_xml(input: &str) -> ParseResult {
    let mut result = ParseResult { entries: Vec::new(), errors: Vec::new() };
    let mut reader = Reader::from_str(input);
    // Not trimmed: a value split over several <style> runs keeps the spaces between them.
    // Values are trimmed when they are used.
    reader.config_mut().trim_text(false);

    let mut buf = Vec::new();
    let mut in_record = false;
    let mut current_item = CslItem::default();
    // The text of the field being read. EndNote wraps values in <style> runs
    // (<title><style face="normal">A title</style></title>), so those don't reset it.
    let mut current_text = String::new();
    let mut authors: Vec<Name> = Vec::new();
    let mut entry_count = 0;
    let mut context: Vec<String> = Vec::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                match tag.as_str() {
                    "record" => {
                        in_record = true;
                        entry_count += 1;
                        current_item = CslItem { id: format!("endnote-{}", entry_count), ..Default::default() };
                        authors = Vec::new();
                    }
                    _ => {}
                }
                if tag != "style" {
                    current_text.clear();
                }
                context.push(tag);
            }
            Ok(Event::Text(ref e)) => {
                match e.unescape() {
                    Ok(t) => current_text.push_str(&t),
                    Err(_) => current_text.push_str(&String::from_utf8_lossy(e.as_ref())),
                }
            }
            Ok(Event::CData(ref e)) => {
                current_text.push_str(&String::from_utf8_lossy(e.as_ref()));
            }
            Ok(Event::End(ref e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                if tag == "style" {
                    // The style run's text belongs to the enclosing field
                    context.pop();
                    buf.clear();
                    continue;
                }
                let raw_text = std::mem::take(&mut current_text);
                let current_text = raw_text.trim().to_string();

                if in_record {
                    let parent = context.get(context.len().saturating_sub(2)).map(|s| s.as_str()).unwrap_or("");
                    match (tag.as_str(), parent) {
                        (_, _) if current_text.is_empty() && tag != "record" => {}
                        ("title", "titles") => current_item.title = Some(current_text.clone()),
                        ("secondary-title", "titles") => current_item.container_title = Some(current_text.clone()),
                        ("author", "authors") | ("author", _) => {
                            if let Some(name) = parse_endnote_name(&current_text) {
                                authors.push(name);
                            }
                        }
                        ("year", "dates") | ("year", _) => {
                            if let Ok(y) = current_text.trim().parse::<i32>() {
                                current_item.issued = Some(DateVariable {
                                    date_parts: Some(vec![vec![y]]),
                                    ..Default::default()
                                });
                            }
                        }
                        ("volume", _) => {
                            current_item.volume = Some(StringOrNumber::String(current_text.clone()));
                        }
                        ("number", _) => {
                            current_item.issue = Some(StringOrNumber::String(current_text.clone()));
                        }
                        ("pages", _) => {
                            current_item.page = Some(current_text.replace("--", "\u{2013}").replace('-', "\u{2013}"));
                        }
                        ("issn", _) => current_item.issn = Some(current_text.clone()),
                        ("isbn", _) => {
                            // EndNote files ISSNs under <isbn> too
                            if looks_like_issn(&current_text) {
                                current_item.issn = Some(current_text.clone());
                            } else {
                                current_item.isbn = Some(current_text.clone());
                            }
                        }
                        ("electronic-resource-num", _) => {
                            // Usually DOI
                            if current_text.contains("10.") {
                                current_item.doi = Some(current_text.clone());
                            }
                        }
                        ("url", "urls") | ("url", "related-urls") | ("url", _) => {
                            if current_item.url.is_none() && current_text.starts_with("http") {
                                current_item.url = Some(current_text.clone());
                            }
                        }
                        ("publisher", _) => {
                            current_item.publisher = Some(current_text.clone());
                        }
                        ("pub-location", _) => {
                            current_item.publisher_place = Some(current_text.clone());
                        }
                        ("abstract", _) => {
                            current_item.abstract_ = Some(current_text.clone());
                        }
                        ("notes", _) | ("note", _) => {
                            current_item.note = Some(current_text.clone());
                        }
                        ("keyword", "keywords") => {
                            let existing = current_item.keyword.take().unwrap_or_default();
                            current_item.keyword = Some(if existing.is_empty() {
                                current_text.clone()
                            } else {
                                format!("{}, {}", existing, current_text)
                            });
                        }
                        ("language", _) => {
                            current_item.language = Some(current_text.clone());
                        }
                        ("ref-type", _) => {
                            current_item.item_type = map_endnote_type(&current_text);
                        }
                        ("record", _) => {
                            if !authors.is_empty() {
                                current_item.author = Some(authors.clone());
                            }
                            result.entries.push(current_item.clone());
                            in_record = false;
                        }
                        _ => {}
                    }
                }

                context.pop();
            }
            Ok(Event::Eof) => break,
            Err(e) => {
                result.errors.push(format!("XML error: {}", e));
                break;
            }
            _ => {}
        }
        buf.clear();
    }

    result
}

/// A name as EndNote writes it ("Smith, John" or "John Smith"); None when there is no name
fn parse_endnote_name(name: &str) -> Option<Name> {
    let name = name.trim();
    if let Some((family, given)) = name.split_once(',') {
        let (family, given) = (family.trim(), given.trim());
        if family.is_empty() {
            return if given.is_empty() { None } else { Some(Name { literal: Some(given.to_string()), ..Default::default() }) };
        }
        return Some(Name {
            family: Some(family.to_string()),
            given: if given.is_empty() { None } else { Some(given.to_string()) },
            ..Default::default()
        });
    }
    let parts: Vec<&str> = name.split_whitespace().collect();
    match parts.as_slice() {
        [] => None,
        [one] => Some(Name { literal: Some(one.to_string()), ..Default::default() }),
        [given @ .., family] => Some(Name {
            family: Some(family.to_string()),
            given: Some(given.join(" ")),
            ..Default::default()
        }),
    }
}

/// "0028-0836", "0028-0836 (Print)", "1476468X": eight characters, the last a digit or X
fn looks_like_issn(value: &str) -> bool {
    let first = value.split(|c: char| c.is_whitespace() || c == ';' || c == ',').next().unwrap_or("");
    let compact: Vec<char> = first.chars().filter(|&c| c != '-').collect();
    let hyphen_ok = !first.contains('-') || (first.len() == 9 && first.as_bytes().get(4) == Some(&b'-'));
    hyphen_ok
        && compact.len() == 8
        && compact[..7].iter().all(|c| c.is_ascii_digit())
        && (compact[7].is_ascii_digit() || compact[7] == 'X' || compact[7] == 'x')
}

fn map_endnote_type(name: &str) -> ItemType {
    match name.trim().to_lowercase().as_str() {
        "journal article" | "0" | "17" => ItemType::ArticleJournal,
        "book" | "6" => ItemType::Book,
        "book section" | "5" => ItemType::Chapter,
        "conference paper" | "conference proceedings" | "10" | "47" => ItemType::PaperConference,
        "thesis" | "32" => ItemType::Thesis,
        "report" | "27" => ItemType::Report,
        "web page" | "12" => ItemType::Webpage,
        "newspaper article" | "23" => ItemType::ArticleNewspaper,
        "magazine article" | "19" => ItemType::ArticleMagazine,
        "patent" | "25" => ItemType::Patent,
        "film or broadcast" | "21" => ItemType::MotionPicture,
        "computer program" | "9" => ItemType::Software,
        "map" | "20" => ItemType::Map,
        "bill" | "3" => ItemType::Bill,
        "case" | "7" => ItemType::LegalCase,
        "statute" | "31" => ItemType::Legislation,
        "hearing" | "14" => ItemType::Hearing,
        "edited book" | "28" => ItemType::Book,
        "electronic article" | "43" => ItemType::ArticleJournal,
        _ => ItemType::Document,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_endnote_xml() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<xml><records><record>
  <ref-type>Journal Article</ref-type>
  <contributors><authors>
    <author>Smith, John</author>
    <author>Doe, Jane</author>
  </authors></contributors>
  <titles><title>Test Article</title>
  <secondary-title>Nature</secondary-title></titles>
  <dates><year>2024</year></dates>
  <volume>42</volume>
  <number>3</number>
  <pages>100-120</pages>
  <electronic-resource-num>10.1038/test</electronic-resource-num>
</record></records></xml>"#;

        let result = parse_endnote_xml(xml);
        assert_eq!(result.entries.len(), 1);
        assert_eq!(result.entries[0].title.as_deref(), Some("Test Article"));
        assert_eq!(result.entries[0].container_title.as_deref(), Some("Nature"));
        assert_eq!(result.entries[0].doi.as_deref(), Some("10.1038/test"));
        assert_eq!(result.entries[0].author.as_ref().unwrap().len(), 2);
    }
}
