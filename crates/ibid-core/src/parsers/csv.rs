use crate::types::{CslItem, DateVariable, ItemType, Name, StringOrNumber};
use std::collections::HashMap;

#[derive(Debug, Clone)]
pub struct ParseResult {
    pub entries: Vec<CslItem>,
    pub errors: Vec<String>,
}

/// Column mapping: CSV header name → CSL field name
pub type ColumnMap = HashMap<String, String>;

/// Default column mapping — maps common CSV header names to CSL fields
pub fn default_column_map() -> ColumnMap {
    let mut m = HashMap::new();
    // Title variations
    for h in &["title", "Title", "TITLE", "Article Title", "Document Title", "Name"] {
        m.insert(h.to_string(), "title".to_string());
    }
    // Author variations
    for h in &["author", "Author", "AUTHORS", "authors", "Author(s)", "Creator"] {
        m.insert(h.to_string(), "author".to_string());
    }
    // Year/date variations
    for h in &["year", "Year", "YEAR", "date", "Date", "Publication Year", "Pub Year", "Publication Date"] {
        m.insert(h.to_string(), "issued".to_string());
    }
    // Journal/container
    // "container-title" is what serialize_csv writes
    for h in &["journal", "Journal", "Source", "source", "Source Title", "Publication", "Container",
               "container-title", "Container Title", "Container-Title", "Journal Title", "Publication Title"] {
        m.insert(h.to_string(), "container-title".to_string());
    }
    // Volume
    for h in &["volume", "Volume", "Vol", "vol"] {
        m.insert(h.to_string(), "volume".to_string());
    }
    // Issue
    for h in &["issue", "Issue", "Number", "number", "No", "no"] {
        m.insert(h.to_string(), "issue".to_string());
    }
    // Pages
    for h in &["pages", "Pages", "Page", "page", "Start Page", "Page Range"] {
        m.insert(h.to_string(), "page".to_string());
    }
    // DOI
    for h in &["doi", "DOI", "Doi", "Digital Object Identifier"] {
        m.insert(h.to_string(), "DOI".to_string());
    }
    // URL
    for h in &["url", "URL", "Url", "Link", "link"] {
        m.insert(h.to_string(), "URL".to_string());
    }
    // Publisher
    for h in &["publisher", "Publisher", "PUBLISHER"] {
        m.insert(h.to_string(), "publisher".to_string());
    }
    // ISBN
    for h in &["isbn", "ISBN"] {
        m.insert(h.to_string(), "ISBN".to_string());
    }
    // ISSN
    for h in &["issn", "ISSN"] {
        m.insert(h.to_string(), "ISSN".to_string());
    }
    // Abstract
    for h in &["abstract", "Abstract", "ABSTRACT", "Description"] {
        m.insert(h.to_string(), "abstract".to_string());
    }
    // Type
    for h in &["type", "Type", "Item Type", "Document Type", "Resource Type"] {
        m.insert(h.to_string(), "type".to_string());
    }
    // Keywords
    for h in &["keywords", "Keywords", "Tags", "tags", "Subjects"] {
        m.insert(h.to_string(), "keyword".to_string());
    }
    // Language
    for h in &["language", "Language", "Lang"] {
        m.insert(h.to_string(), "language".to_string());
    }
    m
}

/// Parse CSV/TSV text into CSL-JSON items
/// delimiter: ',' for CSV, '\t' for TSV
pub fn parse_csv(input: &str, delimiter: char, column_map: &ColumnMap) -> ParseResult {
    let mut result = ParseResult { entries: Vec::new(), errors: Vec::new() };

    // Records, not lines: a quoted cell (an abstract, say) can hold line breaks
    let mut records = parse_csv_records(input, delimiter).into_iter();

    // Parse header row
    let headers: Vec<String> = match records.next() {
        Some(h) => h,
        None => { result.errors.push("Empty CSV".to_string()); return result; }
    };

    // Map header indices to CSL fields
    let field_indices: Vec<(usize, String)> = headers.iter().enumerate()
        .filter_map(|(i, h)| column_map.get(h.trim().trim_start_matches('\u{FEFF}')).map(|f| (i, f.clone())))
        .collect();

    if field_indices.is_empty() {
        result.errors.push(format!(
            "No recognized columns. Found: {}. Expected: title, author, year, journal, etc.",
            headers.join(", ")
        ));
        return result;
    }

    // Parse data rows
    let mut row_num = 1;
    for values in records {
        row_num += 1;
        if values.iter().all(|v| v.trim().is_empty()) { continue; }

        let mut item = CslItem {
            id: format!("csv-{}", row_num),
            ..Default::default()
        };
        // Whether the row holds anything besides its type
        let mut has_data = false;

        for (idx, field) in &field_indices {
            let val = values.get(*idx).map(|s| unprotect_cell(s.trim())).unwrap_or("");
            if val.is_empty() { continue; }
            if field != "type" { has_data = true; }

            match field.as_str() {
                "title" => item.title = Some(val.to_string()),
                "author" => {
                    // Parse "Last, First; Last, First" or "Last, First and Last, First"
                    let authors: Vec<Name> = val.split(|c| c == ';' || (c == '&'))
                        .flat_map(|s| s.split(" and "))
                        .filter_map(parse_csv_name)
                        .collect();
                    if !authors.is_empty() { item.author = Some(authors); }
                }
                "issued" => {
                    // Try year first, then full date
                    if let Ok(y) = val.parse::<i32>() {
                        item.issued = Some(DateVariable { date_parts: Some(vec![vec![y]]), ..Default::default() });
                    } else {
                        let parts: Vec<i32> = val.split(|c: char| c == '-' || c == '/')
                            .filter_map(|p| p.trim().parse().ok())
                            .collect();
                        if !parts.is_empty() {
                            item.issued = Some(DateVariable { date_parts: Some(vec![parts]), ..Default::default() });
                        }
                    }
                }
                "container-title" => item.container_title = Some(val.to_string()),
                "volume" => item.volume = Some(StringOrNumber::String(val.to_string())),
                "issue" => item.issue = Some(StringOrNumber::String(val.to_string())),
                "page" => item.page = Some(val.to_string()),
                "DOI" => item.doi = Some(val.to_string()),
                "URL" => item.url = Some(val.to_string()),
                "publisher" => item.publisher = Some(val.to_string()),
                "ISBN" => item.isbn = Some(val.to_string()),
                "ISSN" => item.issn = Some(val.to_string()),
                "abstract" => item.abstract_ = Some(val.to_string()),
                "keyword" => item.keyword = Some(val.to_string()),
                "language" => item.language = Some(val.to_string()),
                "type" => item.item_type = parse_item_type(val),
                _ => {}
            }
        }

        // Keep any row with data: a row without a title can still have an author, DOI or URL
        if has_data {
            result.entries.push(item);
        }
    }

    result
}

/// A type label ("Journal Article") or a CSL type name ("article-journal", what serialize_csv writes)
fn parse_item_type(val: &str) -> ItemType {
    let lower = val.trim().to_lowercase();
    match lower.as_str() {
        "journal article" | "article" => ItemType::ArticleJournal,
        "book" => ItemType::Book,
        "chapter" | "book section" => ItemType::Chapter,
        "conference" | "conference paper" => ItemType::PaperConference,
        "thesis" | "dissertation" => ItemType::Thesis,
        "report" => ItemType::Report,
        "webpage" | "web page" => ItemType::Webpage,
        _ => serde_json::from_value(serde_json::Value::String(lower)).unwrap_or(ItemType::Document),
    }
}

/// One author: "Last, First", "First Last" or a single word; None for an empty segment
fn parse_csv_name(n: &str) -> Option<Name> {
    let n = n.trim();
    if let Some((f, g)) = n.split_once(',') {
        let (f, g) = (f.trim(), g.trim());
        if f.is_empty() {
            return if g.is_empty() { None } else { Some(Name { literal: Some(g.to_string()), ..Default::default() }) };
        }
        return Some(Name {
            family: Some(f.to_string()),
            given: if g.is_empty() { None } else { Some(g.to_string()) },
            ..Default::default()
        });
    }
    let parts: Vec<&str> = n.split_whitespace().collect();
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

/// serialize_csv puts an apostrophe before a cell starting with = + - @ so spreadsheets
/// don't run it as a formula; take it off again.
fn unprotect_cell(s: &str) -> &str {
    match s.strip_prefix('\'') {
        Some(rest) if matches!(rest.chars().next(), Some('=' | '+' | '-' | '@' | '\t' | '\r')) => rest,
        _ => s,
    }
}

/// Split CSV text into records of fields. Quotes are honoured across line breaks, so a
/// quoted cell can hold newlines; "" inside quotes is a literal quote. CRLF and LF both end
/// a record.
fn parse_csv_records(input: &str, delimiter: char) -> Vec<Vec<String>> {
    let mut records = Vec::new();
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut chars = input.chars().peekable();

    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    current.push('"');
                    chars.next();
                } else {
                    in_quotes = false;
                }
            } else {
                current.push(c);
            }
        } else if c == '"' {
            in_quotes = true;
        } else if c == delimiter {
            fields.push(std::mem::take(&mut current));
        } else if c == '\n' || c == '\r' {
            if c == '\r' && chars.peek() == Some(&'\n') {
                chars.next();
            }
            fields.push(std::mem::take(&mut current));
            records.push(std::mem::take(&mut fields));
        } else {
            current.push(c);
        }
    }
    if !current.is_empty() || !fields.is_empty() {
        fields.push(current);
        records.push(fields);
    }
    records
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_csv() {
        let csv = "title,author,year,journal,volume,pages,doi\n\
                    Test Article,\"Smith, John; Doe, Jane\",2024,Nature,42,100-120,10.1038/test\n\
                    Another Paper,\"Wilson, Bob\",2023,Science,380,50-55,10.1126/abc";
        let map = default_column_map();
        let result = parse_csv(csv, ',', &map);
        assert_eq!(result.entries.len(), 2);
        assert_eq!(result.entries[0].title.as_deref(), Some("Test Article"));
        assert_eq!(result.entries[0].author.as_ref().unwrap().len(), 2);
        assert_eq!(result.entries[0].doi.as_deref(), Some("10.1038/test"));
        assert_eq!(result.entries[1].title.as_deref(), Some("Another Paper"));
    }

    #[test]
    fn test_parse_tsv() {
        let tsv = "Title\tAuthor\tYear\tJournal\n\
                    Test\tSmith, John\t2024\tNature";
        let map = default_column_map();
        let result = parse_csv(tsv, '\t', &map);
        assert_eq!(result.entries.len(), 1);
        assert_eq!(result.entries[0].title.as_deref(), Some("Test"));
    }

    #[test]
    fn test_quoted_fields() {
        let csv = "title,author\n\"Title with, comma\",\"Smith, John\"";
        let map = default_column_map();
        let result = parse_csv(csv, ',', &map);
        assert_eq!(result.entries.len(), 1);
        assert_eq!(result.entries[0].title.as_deref(), Some("Title with, comma"));
    }

    #[test]
    fn test_unknown_columns() {
        let csv = "foo,bar,baz\n1,2,3";
        let map = default_column_map();
        let result = parse_csv(csv, ',', &map);
        assert_eq!(result.entries.len(), 0);
        assert!(!result.errors.is_empty());
    }
}
