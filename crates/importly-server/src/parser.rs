use serde_json::Value;
use std::collections::BTreeSet;

use crate::error::AppError;

/// Supported input formats.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DataFormat {
    Json,
    Csv,
    Xml,
    Yaml,
}

impl std::fmt::Display for DataFormat {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DataFormat::Json => write!(f, "json"),
            DataFormat::Csv => write!(f, "csv"),
            DataFormat::Xml => write!(f, "xml"),
            DataFormat::Yaml => write!(f, "yaml"),
        }
    }
}

/// Detect the format of a text payload.
pub fn detect_format(text: &str) -> DataFormat {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return DataFormat::Json;
    }
    // JSON: starts with [ or {
    if trimmed.starts_with('[') || trimmed.starts_with('{') {
        return DataFormat::Json;
    }
    // XML: starts with <
    if trimmed.starts_with('<') {
        return DataFormat::Xml;
    }
    // YAML: contains "---" header or key: value patterns without commas typical of CSV
    if trimmed.starts_with("---")
        || (trimmed.contains(':')
            && !trimmed.lines().next().unwrap_or("").contains(','))
    {
        return DataFormat::Yaml;
    }
    // Default to CSV for tabular/comma-delimited content
    DataFormat::Csv
}

/// Parse text in the given format into a JSON Value (always an array of objects).
pub fn parse_data(text: &str, format: DataFormat) -> Result<Value, AppError> {
    match format {
        DataFormat::Json => parse_json(text),
        DataFormat::Csv => parse_csv(text),
        DataFormat::Xml => parse_xml(text),
        DataFormat::Yaml => parse_yaml(text),
    }
}

fn parse_json(text: &str) -> Result<Value, AppError> {
    let val: Value = serde_json::from_str(text)
        .map_err(|e| AppError::BadRequest(format!("Invalid JSON: {e}")))?;
    // Wrap non-array in array
    match val {
        Value::Array(_) => Ok(val),
        _ => Ok(Value::Array(vec![val])),
    }
}

fn parse_csv(text: &str) -> Result<Value, AppError> {
    let mut rdr = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .from_reader(text.as_bytes());

    let headers: Vec<String> = rdr
        .headers()
        .map_err(|e| AppError::BadRequest(format!("CSV header error: {e}")))?
        .iter()
        .map(|h| h.trim().to_string())
        .collect();

    let mut records = Vec::new();
    for result in rdr.records() {
        let record = result.map_err(|e| AppError::BadRequest(format!("CSV row error: {e}")))?;
        let mut obj = serde_json::Map::new();
        for (i, field) in record.iter().enumerate() {
            let key = headers.get(i).cloned().unwrap_or_else(|| format!("col{i}"));
            // Try to parse as number or boolean, else string
            let val = if let Ok(n) = field.parse::<i64>() {
                Value::Number(n.into())
            } else if let Ok(n) = field.parse::<f64>() {
                Value::Number(serde_json::Number::from_f64(n).unwrap_or_else(|| 0.into()))
            } else if field.eq_ignore_ascii_case("true") {
                Value::Bool(true)
            } else if field.eq_ignore_ascii_case("false") {
                Value::Bool(false)
            } else {
                Value::String(field.to_string())
            };
            obj.insert(key, val);
        }
        records.push(Value::Object(obj));
    }
    Ok(Value::Array(records))
}

fn parse_xml(text: &str) -> Result<Value, AppError> {
    // Simple XML→JSON: find repeated child elements under root, each becomes an object.
    // Uses quick_xml event reader for robustness.
    use quick_xml::events::Event;
    use quick_xml::Reader;

    let mut reader = Reader::from_str(text);

    // Find root element
    let mut root_found = false;
    loop {
        match reader.read_event() {
            Ok(Event::Start(_)) => {
                root_found = true;
                break;
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(AppError::BadRequest(format!("XML parse error: {e}"))),
            _ => {}
        }
    }

    if !root_found {
        return Err(AppError::BadRequest("XML: no root element found".into()));
    }

    // Parse child elements as records
    let mut records: Vec<Value> = Vec::new();
    let mut depth = 0u32;
    let mut current_obj: Option<serde_json::Map<String, Value>> = None;
    let mut current_key: Option<String> = None;
    let mut text_buf = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                if depth == 0 {
                    // Start of a record element
                    current_obj = Some(serde_json::Map::new());
                    depth = 1;
                } else if depth == 1 {
                    // Start of a field element
                    current_key = Some(tag);
                    text_buf.clear();
                    depth = 2;
                } else {
                    depth += 1;
                }
            }
            Ok(Event::Text(e)) => {
                if current_key.is_some() {
                    let t = e.unescape().unwrap_or_default();
                    text_buf.push_str(&t);
                }
            }
            Ok(Event::End(_)) => {
                if depth == 2 {
                    // End of field
                    if let (Some(obj), Some(key)) = (current_obj.as_mut(), current_key.take()) {
                        obj.insert(key, Value::String(text_buf.clone()));
                    }
                    depth = 1;
                } else if depth == 1 {
                    // End of record
                    if let Some(obj) = current_obj.take() {
                        records.push(Value::Object(obj));
                    }
                    depth = 0;
                } else if depth == 0 {
                    // End of root
                    break;
                } else {
                    depth -= 1;
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(AppError::BadRequest(format!("XML parse error: {e}"))),
            _ => {}
        }
    }

    Ok(Value::Array(records))
}

fn parse_yaml(text: &str) -> Result<Value, AppError> {
    let val: serde_yaml::Value = serde_yaml::from_str(text)
        .map_err(|e| AppError::BadRequest(format!("Invalid YAML: {e}")))?;
    let json_val: Value = serde_json::to_value(val)
        .map_err(|e| AppError::Internal(format!("YAML→JSON conversion error: {e}")))?;
    match json_val {
        Value::Array(_) => Ok(json_val),
        _ => Ok(Value::Array(vec![json_val])),
    }
}

/// A field descriptor extracted from data.
#[derive(Debug, Clone, serde::Serialize)]
pub struct FieldInfo {
    pub name: String,
    pub field_type: String,
    pub sample: Option<String>,
}

/// Extract schema (field names + types) from an array of JSON objects.
pub fn extract_schema(data: &Value) -> Vec<FieldInfo> {
    let records = match data {
        Value::Array(arr) => arr.as_slice(),
        _ => return vec![],
    };

    // Collect all keys across all records, with type info from first occurrence
    let mut seen = BTreeSet::new();
    let mut fields = Vec::new();

    for record in records.iter().take(100) {
        if let Value::Object(map) = record {
            for (key, val) in map {
                if seen.insert(key.clone()) {
                    let field_type = match val {
                        Value::String(_) => "string",
                        Value::Number(_) => "number",
                        Value::Bool(_) => "boolean",
                        Value::Array(_) => "array",
                        Value::Object(_) => "object",
                        Value::Null => "null",
                    };
                    let sample = match val {
                        Value::String(s) => Some(truncate(s, 60)),
                        Value::Number(n) => Some(n.to_string()),
                        Value::Bool(b) => Some(b.to_string()),
                        Value::Null => None,
                        _ => Some(truncate(&val.to_string(), 60)),
                    };
                    fields.push(FieldInfo {
                        name: key.clone(),
                        field_type: field_type.to_string(),
                        sample,
                    });
                }
            }
        }
    }

    fields
}

fn truncate(s: &str, max: usize) -> String {
    if s.len() <= max {
        s.to_string()
    } else {
        format!("{}…", &s[..max])
    }
}

/// Generate a jaq filter expression from a list of field mappings.
///
/// Each mapping is (source_path, target_field). Source paths use dot notation
/// (e.g., "contact.email" becomes `.contact.email` in jaq).
pub fn generate_filter_from_mappings(
    mappings: &[(String, String)],
    is_array: bool,
) -> String {
    if mappings.is_empty() {
        return ".".to_string();
    }

    let fields: Vec<String> = mappings
        .iter()
        .map(|(src, tgt)| {
            let jaq_path = if src.contains('.') {
                src.split('.').map(|p| format!(".{p}")).collect::<String>()
            } else {
                format!(".{src}")
            };
            format!("  {tgt}: {jaq_path}")
        })
        .collect();

    let body = format!("{{\n{}\n}}", fields.join(",\n"));

    if is_array {
        format!(".[] | {body}")
    } else {
        body
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detect_json() {
        assert_eq!(detect_format(r#"[{"a":1}]"#), DataFormat::Json);
        assert_eq!(detect_format(r#"{"a":1}"#), DataFormat::Json);
    }

    #[test]
    fn detect_csv() {
        assert_eq!(detect_format("name,email\nAlice,a@b.com"), DataFormat::Csv);
    }

    #[test]
    fn detect_xml() {
        assert_eq!(detect_format("<root><item/></root>"), DataFormat::Xml);
    }

    #[test]
    fn detect_yaml() {
        assert_eq!(detect_format("---\n- name: Alice"), DataFormat::Yaml);
        assert_eq!(detect_format("name: Alice\nemail: a@b.com"), DataFormat::Yaml);
    }

    #[test]
    fn parse_csv_basic() {
        let csv = "name,email,age\nAlice,alice@test.com,30\nBob,bob@test.com,25";
        let result = parse_csv(csv).unwrap();
        let arr = result.as_array().unwrap();
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0]["name"], "Alice");
        assert_eq!(arr[0]["age"], 30);
    }

    #[test]
    fn parse_xml_basic() {
        let xml = "<root><item><name>Alice</name><email>a@b.com</email></item><item><name>Bob</name><email>b@b.com</email></item></root>";
        let result = parse_xml(xml).unwrap();
        let arr = result.as_array().unwrap();
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0]["name"], "Alice");
        assert_eq!(arr[1]["email"], "b@b.com");
    }

    #[test]
    fn parse_yaml_basic() {
        let yaml = "- name: Alice\n  email: a@b.com\n- name: Bob\n  email: b@b.com";
        let result = parse_yaml(yaml).unwrap();
        let arr = result.as_array().unwrap();
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0]["name"], "Alice");
    }

    #[test]
    fn schema_extraction() {
        let data = serde_json::json!([
            {"name": "Alice", "email": "a@b.com", "age": 30},
            {"name": "Bob", "email": "b@b.com", "extra": true}
        ]);
        let schema = extract_schema(&data);
        assert_eq!(schema.len(), 4);
        assert_eq!(schema[0].name, "age");  // BTreeSet orders alphabetically
        assert_eq!(schema[0].field_type, "number");
    }

    #[test]
    fn generate_filter_simple() {
        let mappings = vec![
            ("fullName".to_string(), "name".to_string()),
            ("contact.email".to_string(), "email".to_string()),
        ];
        let filter = generate_filter_from_mappings(&mappings, true);
        assert!(filter.starts_with(".[] | {"));
        assert!(filter.contains("name: .fullName"));
        assert!(filter.contains("email: .contact.email"));
    }
}
