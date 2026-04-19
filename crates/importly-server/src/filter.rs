use crate::error::AppError;
use jaq_all::data::{self, Runner};
use jaq_all::json::Val;

/// Apply a jaq filter to input JSON data.
///
/// Returns a Vec of serde_json::Value results produced by the filter.
pub fn apply_filter(
    input: &serde_json::Value,
    filter_str: Option<&str>,
) -> Result<Vec<serde_json::Value>, AppError> {
    match filter_str {
        Some(f) if !f.trim().is_empty() => apply_jaq_filter(input, f),
        _ => {
            // No filter: if input is an array, return each element; otherwise wrap in vec
            match input {
                serde_json::Value::Array(arr) => Ok(arr.clone()),
                other => Ok(vec![other.clone()]),
            }
        }
    }
}

fn apply_jaq_filter(
    input: &serde_json::Value,
    filter_str: &str,
) -> Result<Vec<serde_json::Value>, AppError> {
    // 1. Compile the jaq filter
    let filter = compile_filter(filter_str)?;

    // 2. Serialize input to JSON string, then parse with jaq
    let json_str =
        serde_json::to_string(input).map_err(|e| AppError::Internal(e.to_string()))?;
    let inputs = parse_json_vals(&json_str);

    // 3. Run the filter
    let runner = Runner::default();
    let vars = Default::default();
    let mut outputs: Vec<serde_json::Value> = Vec::new();

    data::run(
        &runner,
        &filter,
        vars,
        inputs,
        |e| AppError::FilterRuntime(e),
        |val_r| match val_r {
            Ok(val) => {
                let json_val = val_to_serde(&val, &runner)?;
                outputs.push(json_val);
                Ok(())
            }
            Err(err) => Err(AppError::FilterRuntime(format!("{err}"))),
        },
    )?;

    Ok(outputs)
}

fn compile_filter(code: &str) -> Result<data::Filter, AppError> {
    let defs = jaq_all::defs();
    let funs = data::base_funs();
    jaq_all::compile_with(code, defs, funs, &[]).map_err(|frs| {
        let msg = frs
            .iter()
            .map(|fr| format!("{}", jaq_all::load::FileReportsDisp::new(fr)))
            .collect::<Vec<_>>()
            .join("\n");
        AppError::FilterCompile(msg)
    })
}

fn parse_json_vals(json_str: &str) -> Box<dyn Iterator<Item = Result<Val, String>> + '_> {
    Box::new(
        jaq_all::json::read::parse_many(json_str.as_bytes())
            .map(|r| r.map_err(|e| e.to_string())),
    )
}

fn val_to_serde(val: &Val, runner: &Runner) -> Result<serde_json::Value, AppError> {
    let mut buf: Vec<u8> = Vec::new();
    jaq_all::fmts::write::write(&mut buf, &runner.writer, val)
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let s = String::from_utf8(buf).map_err(|e| AppError::Internal(e.to_string()))?;
    serde_json::from_str(s.trim()).map_err(|e| AppError::Internal(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_no_filter_array() {
        let input = serde_json::json!([1, 2, 3]);
        let result = apply_filter(&input, None).unwrap();
        assert_eq!(result, vec![serde_json::json!(1), serde_json::json!(2), serde_json::json!(3)]);
    }

    #[test]
    fn test_no_filter_object() {
        let input = serde_json::json!({"name": "test"});
        let result = apply_filter(&input, None).unwrap();
        assert_eq!(result, vec![serde_json::json!({"name": "test"})]);
    }

    #[test]
    fn test_identity_filter() {
        let input = serde_json::json!({"name": "test"});
        let result = apply_filter(&input, Some(".")).unwrap();
        assert_eq!(result.len(), 1);
        assert_eq!(result[0]["name"], "test");
    }

    #[test]
    fn test_field_selection_filter() {
        let input = serde_json::json!({"name": "Alice", "age": 30, "email": "alice@example.com"});
        let result = apply_filter(&input, Some("{ name: .name, email: .email }")).unwrap();
        assert_eq!(result.len(), 1);
        assert_eq!(result[0], serde_json::json!({"name": "Alice", "email": "alice@example.com"}));
    }

    #[test]
    fn test_array_iteration_filter() {
        let input = serde_json::json!({
            "customers": [
                {"fullName": "Alice", "contact": {"email": "alice@test.com"}},
                {"fullName": "Bob", "contact": {"email": "bob@test.com"}}
            ]
        });
        let result =
            apply_filter(&input, Some(".customers[] | { name: .fullName, email: .contact.email }"))
                .unwrap();
        assert_eq!(result.len(), 2);
        assert_eq!(result[0], serde_json::json!({"name": "Alice", "email": "alice@test.com"}));
        assert_eq!(result[1], serde_json::json!({"name": "Bob", "email": "bob@test.com"}));
    }

    #[test]
    fn test_invalid_filter() {
        let input = serde_json::json!({"a": 1});
        let result = apply_filter(&input, Some("invalid!!!filter"));
        assert!(result.is_err());
    }
}
