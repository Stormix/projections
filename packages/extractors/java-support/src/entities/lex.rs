//! The tokens of a Java or Kotlin source that the entity check reads: its names and punctuation, without its
//! whitespace, comments and literals. A Kotlin name quoted in backticks (`` `Persisted` ``) is the name it quotes, and
//! a Kotlin label's `@` (`outer@`, `break@outer`), right after a name, is left out, so it never reads as an annotation.

/// The source's names and punctuation, one character each, without its whitespace, comments and literals: Java's and
/// Kotlin's comments (Kotlin's nest), strings, text blocks, raw strings and characters.
pub(super) fn tokens(source: &str, kotlin: bool) -> Vec<&str> {
    let bytes = source.as_bytes();
    let mut found = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        let rest = &source[at..];
        let character = rest.chars().next().unwrap_or_default();
        if rest.starts_with("//") {
            at += rest.find('\n').unwrap_or(rest.len());
        } else if rest.starts_with("/*") {
            at += block_comment(rest, kotlin);
        } else if let Some(block) = rest.strip_prefix("\"\"\"") {
            at += block.find("\"\"\"").map_or(rest.len(), |end| end + 6);
        } else if character == '"' || character == '\'' {
            at += quoted(rest, character);
        } else if kotlin
            && character == '@'
            && source[..at].ends_with(|before: char| before.is_alphanumeric() || matches!(before, '_' | '$' | '`'))
        {
            at += 1;
        } else if kotlin && character == '`' {
            // A quoted name ends at its closing backtick, on its line.
            let end = rest[1..].find(['`', '\n']).map_or(rest.len(), |end| end + 1);
            found.push(&rest[1..end]);
            at += (end + 1).min(rest.len());
        } else if character.is_alphanumeric() || character == '_' || character == '$' {
            let end = rest
                .find(|next: char| !(next.is_alphanumeric() || next == '_' || next == '$'))
                .unwrap_or(rest.len());
            found.push(&rest[..end]);
            at += end;
        } else {
            if !character.is_whitespace() {
                found.push(&rest[..character.len_utf8()]);
            }
            at += character.len_utf8();
        }
    }
    found
}

/// The length of the block comment `rest` starts with, through its end, or the rest when it doesn't end: Kotlin's
/// nest.
fn block_comment(rest: &str, kotlin: bool) -> usize {
    let mut depth = 0;
    let mut at = 0;
    while at < rest.len() {
        if rest[at..].starts_with("/*") && (depth == 0 || kotlin) {
            depth += 1;
            at += 2;
        } else if rest[at..].starts_with("*/") {
            depth -= 1;
            at += 2;
            if depth == 0 {
                return at;
            }
        } else {
            at += rest[at..].chars().next().map_or(1, char::len_utf8);
        }
    }
    rest.len()
}

/// The length of the string or character literal `rest` starts with, opened by `quote`, through its closing quote, or
/// to the end of its line when it isn't closed.
fn quoted(rest: &str, quote: char) -> usize {
    let mut characters = rest.char_indices().skip(1);
    while let Some((at, character)) = characters.next() {
        if character == '\\' {
            characters.next();
        } else if character == quote {
            return at + 1;
        } else if character == '\n' {
            return at;
        }
    }
    rest.len()
}
