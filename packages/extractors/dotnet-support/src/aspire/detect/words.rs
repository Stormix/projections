//! The comments, strings, character literals, identifiers, numbers and operators of C# source, as the library's lexer
//! reads them.

use super::{Kind, OPERATORS, line_end};

/// When a comment starts at `index`: the index after it.
pub(super) fn comment(chars: &[char], index: usize) -> Option<usize> {
    if chars[index] != '/' {
        return None;
    }
    match chars.get(index + 1) {
        Some('/') => Some(line_end(chars, index)),
        Some('*') => {
            let close = (index + 2..chars.len()).find(|at| chars[*at] == '*' && chars.get(at + 1) == Some(&'/'));
            Some(close.map_or(chars.len(), |close| close + 2))
        }
        _ => None,
    }
}

/// When a string starts at `index`: its opening quote, how many `$` and whether `@` precede it.
pub(super) fn string_prefix(chars: &[char], index: usize) -> Option<(usize, usize, bool)> {
    let prefix = chars[index..].iter().take_while(|c| **c == '$' || **c == '@').count();
    let quote = index + prefix;
    if chars.get(quote) != Some(&'"') {
        return None;
    }
    let marks = &chars[index..quote];
    Some((quote, marks.iter().filter(|c| **c == '$').count(), marks.contains(&'@')))
}

/// The index after the string whose opening quote is at `quote`.
pub(super) fn string(chars: &[char], quote: usize, interpolated: usize, verbatim: bool) -> usize {
    let mut quotes = 0;
    while chars.get(quote + quotes) == Some(&'"') {
        quotes += 1;
    }
    if quotes >= 3 && !verbatim {
        // A raw string: it ends at the same run of quotes.
        let mut index = quote + quotes;
        while index < chars.len() {
            if chars[index] == '"' && (0..quotes).all(|offset| chars.get(index + offset) == Some(&'"')) {
                return index + quotes;
            }
            index += 1;
        }
        return chars.len();
    }
    if quotes == 2 && !verbatim {
        // `""`: the empty string.
        return quote + 2;
    }
    let mut index = quote + 1;
    let mut depth = 0usize;
    while index < chars.len() {
        let character = chars[index];
        if character == '\n' && !verbatim && depth == 0 {
            // An unterminated regular string ends at its line.
            return index;
        }
        if depth > 0 {
            match character {
                '{' => depth += 1,
                '}' => depth -= 1,
                '"' => {
                    // A string inside a hole.
                    index = string(chars, index, 0, false);
                    continue;
                }
                _ => {}
            }
            index += 1;
            continue;
        }
        if interpolated > 0 && character == '{' {
            if chars.get(index + 1) == Some(&'{') {
                index += 2;
                continue;
            }
            depth = 1;
            index += 1;
            continue;
        }
        if interpolated > 0 && character == '}' && chars.get(index + 1) == Some(&'}') {
            index += 2;
            continue;
        }
        if verbatim {
            if character == '"' {
                if chars.get(index + 1) == Some(&'"') {
                    index += 2;
                    continue;
                }
                return index + 1;
            }
        } else {
            if character == '\\' {
                index = escape_end(chars, index + 1);
                continue;
            }
            if character == '"' {
                return index + 1;
            }
        }
        index += 1;
    }
    chars.len()
}

/// The index after the escape sequence after a `\` at `at`: C#'s simple escapes, `\x` with one to four hex digits,
/// `\u` with four and `\U` with eight.
fn escape_end(chars: &[char], at: usize) -> usize {
    let Some(&kind) = chars.get(at) else {
        return at;
    };
    let most = match kind {
        'x' | 'u' => 4,
        'U' => 8,
        _ => return at + 1,
    };
    at + 1 + chars[at + 1..].iter().take(most).take_while(|c| c.is_ascii_hexdigit()).count()
}

/// The character literal, identifier, number or operator at `index`: its kind, where its text starts (an identifier's
/// after its `@`) and the index after it.
pub(super) fn word(chars: &[char], index: usize) -> (Kind, usize, usize) {
    let character = chars[index];
    if character == '\'' {
        let mut end = index + 1;
        while end < chars.len() && chars[end] != '\'' && chars[end] != '\n' {
            end += if chars[end] == '\\' { 2 } else { 1 };
        }
        return (Kind::Other, index, (end + 1).min(chars.len()));
    }
    let identifier = |c: &char| c.is_alphanumeric() || *c == '_';
    let verbatim = character == '@' && chars.get(index + 1).is_some_and(|c| c.is_alphabetic() || *c == '_');
    if character.is_alphabetic() || character == '_' || verbatim {
        let begin = index + usize::from(verbatim);
        let end = begin + chars[begin..].iter().take_while(|c| identifier(c)).count();
        return (Kind::Ident, begin, end);
    }
    if character.is_ascii_digit() {
        let mut end = index;
        while end < chars.len() && (identifier(&chars[end]) || (chars[end] == '.' && chars.get(end + 1).is_some_and(char::is_ascii_digit)))
        {
            end += 1;
        }
        return (Kind::Other, index, end);
    }
    let operator = OPERATORS.iter().find(|operator| {
        let length = operator.chars().count();
        index + length <= chars.len() && chars[index..index + length].iter().copied().eq(operator.chars())
    });
    (Kind::Other, index, index + operator.map_or(1, |operator| operator.chars().count()))
}
