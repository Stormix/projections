//! A conservative static check for an entry point that cannot be an external module.

use serde_json::Value;

/// Whether any branch declares a TypeScript types condition, including a versioned one.
pub fn has_types_condition(value: &Value) -> bool {
    match value {
        Value::Object(fields) => fields
            .iter()
            .any(|(key, value)| key == "types" || key.starts_with("types@") || has_types_condition(value)),
        Value::Array(values) => values.iter().any(has_types_condition),
        _ => false,
    }
}

/// Whether `source` is certainly a script with no module syntax. Ambiguous syntax is kept for the compiler to judge.
pub fn certainly_not_module(source: &str) -> bool {
    let bytes = source.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            b'/' if bytes.get(at + 1) == Some(&b'/') => {
                at += 2;
                while at < bytes.len()
                    && !matches!(bytes[at], b'\n' | b'\r')
                    && !bytes[at..].starts_with(b"\xe2\x80\xa8")
                    && !bytes[at..].starts_with(b"\xe2\x80\xa9")
                {
                    at += 1;
                }
                if bytes[at..].starts_with(b"\xe2\x80\xa8") || bytes[at..].starts_with(b"\xe2\x80\xa9") {
                    at += 3;
                }
            }
            b'/' if bytes.get(at + 1) == Some(&b'*') => {
                at += 2;
                while at + 1 < bytes.len() && &bytes[at..at + 2] != b"*/" {
                    at += 1;
                }
                if at + 1 >= bytes.len() {
                    return false;
                }
                at += 2;
            }
            quote @ (b'\'' | b'"' | b'`') => {
                at += 1;
                loop {
                    match bytes.get(at) {
                        None => return false,
                        Some(b'\\') => {
                            at += 2;
                        }
                        Some(b'$') if quote == b'`' && bytes.get(at + 1) == Some(&b'{') => return false,
                        Some(byte) if *byte == quote => {
                            at += 1;
                            break;
                        }
                        _ => at += 1,
                    }
                }
            }
            byte if byte.is_ascii_alphabetic() || byte == b'_' || byte == b'$' => {
                let start = at;
                at += 1;
                while at < bytes.len() && (bytes[at].is_ascii_alphanumeric() || matches!(bytes[at], b'_' | b'$')) {
                    at += 1;
                }
                if matches!(&source[start..at], "import" | "export" | "module" | "exports" | "require") {
                    return false;
                }
            }
            // Regex literals, escaped identifiers and non-ASCII identifiers need a parser.
            b'/' | b'\\' | 0x80..=0xff => return false,
            _ => at += 1,
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::certainly_not_module;

    #[test]
    fn only_rules_out_unambiguous_scripts() {
        assert!(certainly_not_module("// private module\nthrow new Error(`imported module`);"));
        assert!(!certainly_not_module("export default 1"));
        assert!(!certainly_not_module("module.exports = 1"));
        assert!(!certainly_not_module("exports.value = 1"));
        assert!(!certainly_not_module("import './side-effect.js'"));
        assert!(!certainly_not_module("throw new Error(`${value}`)"));
        assert!(!certainly_not_module("const value = /export/"));
        assert!(!certainly_not_module("/* unterminated"));
        for line in ["\r", "\u{2028}", "\u{2029}"] {
            assert!(!certainly_not_module(&format!("// license{line}export const value = 1;")));
        }
    }
}
