//! The names a statement may rebind or change.

use super::lex::{self, Kind, Line};

/// The names a statement may rebind or change, with its line: those it
/// assigns to (`a = b = …`, `a += …`, `a[0] = …`), deletes, loops over,
/// defines (`def`, `class`), imports or binds with `as`, and one whose
/// method it calls (`a.append(…)`).
pub(super) fn touched(line: &Line) -> Vec<(String, usize)> {
    let tokens = &line.tokens;
    let at = tokens[0].line;
    let names = |tokens: &[lex::Token]| -> Vec<(String, usize)> {
        tokens
            .iter()
            .filter(|t| t.kind == Kind::Name && t.text != "as")
            .map(|t| (t.text.clone(), at))
            .collect()
    };
    match tokens[0].text.as_str() {
        "del" => return names(&tokens[1..]),
        "def" | "class" => return names(&tokens[1..tokens.len().min(2)]),
        // Every name after `import`: more than it binds (`import a.b` binds only `a`), never less.
        "import" | "from" => {
            let start = tokens
                .iter()
                .position(|t| t.kind == Kind::Name && t.text == "import")
                .map_or(tokens.len(), |index| index + 1);
            return names(&tokens[start..]);
        }
        "for" | "async" => {
            let end = tokens
                .iter()
                .position(|t| t.kind == Kind::Name && t.text == "in")
                .unwrap_or(tokens.len());
            return names(&tokens[..end]);
        }
        _ => {}
    }
    // The targets before the last assignment at the statement's own depth.
    let mut depth = 0usize;
    let mut last = None;
    for (index, token) in tokens.iter().enumerate() {
        if token.kind != Kind::Op {
            continue;
        }
        match token.text.as_str() {
            "(" | "[" | "{" => depth += 1,
            ")" | "]" | "}" => depth = depth.saturating_sub(1),
            "==" | "<=" | ">=" | "!=" => {}
            text if depth == 0 && text.ends_with('=') => last = Some(index),
            _ => {}
        }
    }
    let mut touched = last.map_or_else(Vec::new, |last| names(&tokens[..last]));
    if tokens[0].kind == Kind::Name && tokens.get(1).is_some_and(|t| t.kind == Kind::Op && t.text == ".") {
        touched.push((tokens[0].text.clone(), at));
    }
    // `with … as name:` and `except … as name:`.
    for pair in tokens.windows(2) {
        if pair[0].kind == Kind::Name && pair[0].text == "as" && pair[1].kind == Kind::Name {
            touched.push((pair[1].text.clone(), at));
        }
    }
    touched
}
