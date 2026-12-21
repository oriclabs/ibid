use crate::types::CslItem;

/// Export items as YAML (for Hugo, Jekyll, etc.)
pub fn serialize_yaml(items: &[CslItem]) -> String {
    let mut out = String::from("references:\n");

    for item in items {
        out.push_str(&format!("  - id: \"{}\"\n", yaml_escape(&item.id)));
        let type_str = serde_json::to_string(&item.item_type).unwrap_or_default().trim_matches('"').to_string();
        out.push_str(&format!("    type: \"{}\"\n", type_str));

        if let Some(ref title) = item.title {
            out.push_str(&format!("    title: \"{}\"\n", yaml_escape(title)));
        }

        if let Some(ref authors) = item.author {
            if !authors.is_empty() {
                out.push_str("    author:\n");
                for a in authors {
                    // One key per line, the first after the dash and the rest under it
                    let keys: Vec<(&str, &str)> = [
                        ("literal", a.literal.as_deref()),
                        ("family", a.family.as_deref()),
                        ("given", a.given.as_deref()),
                        ("non-dropping-particle", a.non_dropping_particle.as_deref()),
                        ("dropping-particle", a.dropping_particle.as_deref()),
                        ("suffix", a.suffix.as_deref()),
                    ]
                    .into_iter()
                    .filter_map(|(k, v)| v.map(|v| (k, v)))
                    .collect();
                    // A literal name stands alone
                    let keys: Vec<(&str, &str)> = if a.literal.is_some() { keys.into_iter().take(1).collect() } else { keys };
                    if keys.is_empty() {
                        out.push_str("      - {}\n");
                        continue;
                    }
                    for (i, (k, v)) in keys.iter().enumerate() {
                        let lead = if i == 0 { "      - " } else { "        " };
                        out.push_str(&format!("{}{}: \"{}\"\n", lead, k, yaml_escape(v)));
                    }
                }
            }
        }

        if let Some(ref issued) = item.issued {
            let first = issued.date_parts.as_ref().and_then(|p| p.first()).filter(|p| !p.is_empty());
            if let Some(first) = first {
                let date_str = first.iter().map(|p| p.to_string()).collect::<Vec<_>>().join("-");
                out.push_str(&format!("    issued: \"{}\"\n", date_str));
            } else if let Some(ref lit) = issued.literal {
                out.push_str(&format!("    issued: \"{}\"\n", yaml_escape(lit)));
            }
        }

        if let Some(ref ct) = item.container_title { out.push_str(&format!("    container-title: \"{}\"\n", yaml_escape(ct))); }
        if let Some(ref v) = item.volume { out.push_str(&format!("    volume: \"{}\"\n", yaml_escape(&v.to_string()))); }
        if let Some(ref i) = item.issue { out.push_str(&format!("    issue: \"{}\"\n", yaml_escape(&i.to_string()))); }
        if let Some(ref p) = item.page { out.push_str(&format!("    page: \"{}\"\n", yaml_escape(p))); }
        if let Some(ref doi) = item.doi { out.push_str(&format!("    DOI: \"{}\"\n", yaml_escape(doi))); }
        if let Some(ref url) = item.url { out.push_str(&format!("    URL: \"{}\"\n", yaml_escape(url))); }
        if let Some(ref pub_) = item.publisher { out.push_str(&format!("    publisher: \"{}\"\n", yaml_escape(pub_))); }
        if let Some(ref isbn) = item.isbn { out.push_str(&format!("    ISBN: \"{}\"\n", yaml_escape(isbn))); }

        out.push('\n');
    }

    out
}

/// Escape for a YAML double-quoted string: backslash, quote, and every control or line
/// separator character, which would otherwise end the line or corrupt the file.
fn yaml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{2028}' => out.push_str("\\L"),
            '\u{2029}' => out.push_str("\\P"),
            c if c.is_control() => out.push_str(&format!("\\x{:02x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::*;

    #[test]
    fn test_yaml_output() {
        let items = vec![CslItem {
            id: "test".into(),
            item_type: ItemType::ArticleJournal,
            title: Some("Test Article".into()),
            author: Some(vec![Name { family: Some("Smith".into()), given: Some("John".into()), ..Default::default() }]),
            issued: Some(DateVariable { date_parts: Some(vec![vec![2024, 3]]), ..Default::default() }),
            doi: Some("10.1038/test".into()),
            ..Default::default()
        }];
        let yaml = serialize_yaml(&items);
        assert!(yaml.contains("references:"));
        assert!(yaml.contains("title: \"Test Article\""));
        assert!(yaml.contains("family: \"Smith\""));
        assert!(yaml.contains("issued: \"2024-3\""));
        assert!(yaml.contains("DOI: \"10.1038/test\""));
    }
}
