//! The runner's globs built from what a repository writes (a definition's scope, build outputs, prepare keys, relevance
//! hints and configuration globs, and the `repository.declaredScope` a request carries): the `globset` crate with
//! `literal_separator`, `*` and `?` within a path segment and `**` across them.
//!
//! globset writes a glob as a regular expression, and when that expression nests deeper than its regex parser takes,
//! it panics as it compiles a single glob's matcher, rather than failing (globset 0.4.21). So these check a glob before
//! globset compiles it: [`glob`] and [`matcher`] refuse one that nests too deep, and [`or_literal`] takes it as the path
//! it names, which only that path matches.

use anyhow::{Result, bail};
use globset::{Glob, GlobBuilder, GlobMatcher};

/// The deepest that alternatives (`{a,b}`) which write something may nest in a glob. globset writes each as two nested
/// levels of a regular expression, whose parser takes 250 at most, so it compiles none nested 125 deep. A group whose
/// branches write nothing (`{}`, `{,}`) is left out of the expression, so it doesn't count. Every extractor SDK's port of
/// the runner's scope globs holds the same limit, and the `scope-globs` conformance cases check it.
pub const MAX_ALTERNATES_DEPTH: usize = 124;

/// The deepest a glob's regular expression may nest: regex-syntax's limit, which globset's regex compiler keeps. A class,
/// a repetition or a sequence inside alternatives nests a level more, so a glob within [`MAX_ALTERNATES_DEPTH`] can still
/// nest past this one (`{a{a{…},b},b}` does at 84 groups).
const MAX_EXPRESSION_NESTING: u32 = 250;

/// `glob` as the runner builds it, or why it can't: it doesn't parse, its alternatives nest deeper than
/// [`MAX_ALTERNATES_DEPTH`], or its regular expression nests deeper than globset's regex parser takes.
pub fn glob(glob: &str) -> Result<Glob> {
    let built = parsed(glob)?;
    if let Some(reason) = too_deep(&built) {
        bail!("the glob {glob} nests too deep to match: {reason}");
    }
    Ok(built)
}

/// `glob` as a matcher, or `None` when [`glob`] can't build it.
pub fn matcher(glob: &str) -> Option<GlobMatcher> {
    self::glob(glob).ok().map(|glob| glob.compile_matcher())
}

/// `glob` as [`glob`] builds it, else, when it nests too deep, the path it names, which only that path matches. A glob
/// that doesn't parse is still an error.
pub fn or_literal(glob: &str) -> Result<Glob> {
    let built = parsed(glob)?;
    if too_deep(&built).is_none() {
        Ok(built)
    } else {
        Ok(parsed(&globset::escape(glob))?)
    }
}

fn parsed(glob: &str) -> Result<Glob, globset::Error> {
    GlobBuilder::new(glob).literal_separator(true).build()
}

/// Why globset can't compile `glob`'s matcher without panicking, or past the depth every SDK holds; `None` when it can.
fn too_deep(glob: &Glob) -> Option<String> {
    let depth = alternates_depth(glob.glob());
    if depth > MAX_ALTERNATES_DEPTH {
        return Some(format!(
            "its alternatives nest {depth} deep, and may nest {MAX_ALTERNATES_DEPTH} deep at most"
        ));
    }
    let parsed = regex_syntax::ParserBuilder::new()
        .utf8(false)
        .dot_matches_new_line(true)
        .nest_limit(MAX_EXPRESSION_NESTING)
        .build()
        .parse(glob.regex());
    parsed.err().map(|_| {
        format!(
            "the regular expression it matches with would nest past {MAX_EXPRESSION_NESTING} levels, the most its \
             parser takes (a sequence, class or `*` inside alternatives nests a level more)"
        )
    })
}

/// How deep the alternatives in `glob`, a glob globset parses, nest, counting only those that write something. Read as
/// globset reads it: `{` within a class (`[{]`) or escaped (`\{`, where `\` escapes) is a literal.
fn alternates_depth(glob: &str) -> usize {
    let escapes = !std::path::is_separator('\\');
    // Each open group: the deepest group closed inside it, and whether anything in it writes.
    let mut open: Vec<(usize, bool)> = Vec::new();
    let mut deepest = 0;
    let mut characters = glob.chars();
    while let Some(character) = characters.next() {
        match character {
            '{' => {
                open.push((0, false));
                continue;
            }
            '}' => {
                let Some((inner, writes)) = open.pop() else { break };
                if !writes {
                    continue;
                }
                deepest = deepest.max(inner + 1);
                if let Some(parent) = open.last_mut() {
                    *parent = (parent.0.max(inner + 1), true);
                }
                continue;
            }
            ',' if !open.is_empty() => continue,
            '[' => skip_class(&mut characters),
            '\\' if escapes => {
                characters.next();
            }
            _ => {}
        }
        if let Some(group) = open.last_mut() {
            group.1 = true;
        }
    }
    deepest
}

/// Moves `characters` past a class's members and its closing `]`, as globset reads them: after an optional `!` or `^`,
/// its first member may be `]`.
fn skip_class(characters: &mut std::str::Chars<'_>) {
    let mut rest = characters.clone();
    let first = match rest.next() {
        Some('!' | '^') => rest.next(),
        first => first,
    };
    if first.is_some() {
        rest.by_ref().find(|&character| character == ']');
    }
    *characters = rest;
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `x` inside `depth` groups that each also hold `a`: `{a,{a,…{a,x}…}}`.
    fn nested(depth: usize) -> String {
        format!("{}x{}", "{a,".repeat(depth), "}".repeat(depth))
    }

    #[test]
    fn alternatives_nested_past_the_limit_match_only_the_path_they_name() {
        let deepest = nested(MAX_ALTERNATES_DEPTH);
        let matcher = super::matcher(&deepest).expect("a glob at the limit compiles");
        assert!(matcher.is_match("a") && matcher.is_match("x") && !matcher.is_match("y"));
        assert!(or_literal(&deepest).expect("it parses").compile_matcher().is_match("x"));

        let past = nested(MAX_ALTERNATES_DEPTH + 1);
        assert!(super::matcher(&past).is_none());
        assert!(glob(&past).is_err());
        let literal = or_literal(&past).expect("it parses").compile_matcher();
        assert!(literal.is_match(&past) && !literal.is_match("a") && !literal.is_match("x"));
        // A glob that doesn't parse is still an error.
        assert!(or_literal("broken/[a").is_err());
    }

    #[test]
    fn only_alternatives_that_write_something_count() {
        assert_eq!(alternates_depth(&nested(3)), 3);
        // Groups that write nothing are left out, however deep.
        assert_eq!(alternates_depth(&format!("{}{}x", "{".repeat(400), "}".repeat(400))), 0);
        assert!(super::matcher(&format!("{}{}x", "{".repeat(400), "}".repeat(400))).is_some());
        assert_eq!(alternates_depth("{a,{}}"), 1);
        // Braces in a class, or escaped, are literals.
        assert_eq!(alternates_depth("[{]{a,[]{}]}"), 1);
        assert_eq!(alternates_depth("[!{]x"), 0);
        if !std::path::is_separator('\\') {
            assert_eq!(alternates_depth(r"\{{a}"), 1);
        }
        // A single group past the limit writes one level per group, yet still counts.
        let single = format!("{}x{}", "{".repeat(MAX_ALTERNATES_DEPTH + 1), "}".repeat(MAX_ALTERNATES_DEPTH + 1));
        assert!(super::matcher(&single).is_none());
    }

    #[test]
    fn a_glob_whose_expression_nests_too_deep_never_reaches_globset_s_compiler() {
        // Each group also nests a sequence: within the alternatives' limit, past the expression's.
        let glob = format!("{}x{}", "{a".repeat(84), ",b}".repeat(84));
        assert!(alternates_depth(&glob) <= MAX_ALTERNATES_DEPTH);
        assert!(super::matcher(&glob).is_none());
        // Each refusal says which limit it passed.
        let error = super::glob(&glob).unwrap_err().to_string();
        assert!(error.contains("past 250 levels"), "{error}");
        let error = super::glob(&nested(MAX_ALTERNATES_DEPTH + 1)).unwrap_err().to_string();
        assert!(error.contains("nest 125 deep, and may nest 124 deep at most"), "{error}");
        assert!(super::matcher(&format!("{}x{}", "{a".repeat(83), ",b}".repeat(83))).is_some());
    }
}
