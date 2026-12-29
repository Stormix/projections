//! A cheap check for a computed global prefix, which `projections explore` makes without Node (`nestjs-routes` reads
//! routes with its TypeScript library, in Node): a `setGlobalPrefix(`
//! member call, outside comments and string and template literals, whose first argument isn't a string literal (or a
//! template literal without substitutions) on its own. It reads the text, not the program, so it can't tell which
//! object the call is on: NestJS's own `setGlobalPrefix(prefix) { this.config.setGlobalPrefix(prefix) }`, which
//! configures no application, counts as computed too.

/// The method whose computed argument needs `inputs.globalPrefix`.
const METHOD: &str = "setGlobalPrefix";

/// The token before the one being read, past whitespace and comments: what tells a regular expression's `/` from a
/// division's, and a member's name from a bare one.
#[derive(Clone, PartialEq, Eq)]
enum Last {
    /// The start of the source.
    Start,
    /// A punctuator, such as `(`, `=` or `.`.
    Punct(char),
    /// A name or number, and whether it follows a `.`, as a member's name does.
    Word { word: String, member: bool },
    /// A `)`, and whether it closes a control statement's head (`if (…)`), after which a statement starts.
    Close { control: bool },
    /// A value: a literal, a `]` or a `}`.
    Value,
}

/// The words after which an expression, so a regular expression, may start.
const EXPRESSION_KEYWORDS: [&str; 14] = [
    "return",
    "typeof",
    "case",
    "do",
    "else",
    "in",
    "of",
    "new",
    "delete",
    "void",
    "throw",
    "yield",
    "await",
    "instanceof",
];

/// The words whose parenthesized head a statement follows.
const CONTROL_KEYWORDS: [&str; 4] = ["if", "while", "for", "with"];

/// Whether `c` can be part of a name.
fn identifier(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '$' | '#')
}

/// Whether a `/` after `last` starts a regular expression rather than dividing: at the start, after an operator or an
/// opening bracket, after a keyword such as `return` (not a member named like one, `obj.return`), or after a control
/// statement's head.
fn regex_may_start(last: &Last) -> bool {
    match last {
        Last::Start => true,
        Last::Punct(c) => "(,=:[!&|?{};+-*%<>~^".contains(*c),
        Last::Word { word, member } => !member && EXPRESSION_KEYWORDS.contains(&word.as_str()),
        Last::Close { control } => *control,
        Last::Value => false,
    }
}

/// Whether `source` holds a `setGlobalPrefix(` member call, in code, whose first argument isn't a lone literal.
pub(super) fn computed_global_prefix(source: &str) -> bool {
    let chars: Vec<char> = source.chars().collect();
    let mut last = Last::Start;
    // For each `(` open, whether it opens a control statement's head.
    let mut heads: Vec<bool> = Vec::new();
    let mut at = 0;
    while at < chars.len() {
        let c = chars[at];
        if c.is_whitespace() || (c == '/' && matches!(chars.get(at + 1), Some('/' | '*'))) {
            at = past_trivia(&chars, at);
        } else if matches!(c, '\'' | '"' | '`') {
            at = literal_end(&chars, at);
            last = Last::Value;
        } else if c == '/'
            && regex_may_start(&last)
            && let Some(end) = regex_end(&chars, at)
        {
            // A regular expression's body is no code: a quote in it (`/"/`) opens no string.
            at = end + 1;
            last = Last::Value;
        } else if identifier(c) {
            let start = at;
            while chars.get(at).is_some_and(|&c| identifier(c)) {
                at += 1;
            }
            let word: String = chars[start..at].iter().collect();
            let member = last == Last::Punct('.');
            if member && word == METHOD && !literal_argument(&chars, at) {
                return true;
            }
            last = Last::Word { word, member };
        } else {
            last = match c {
                '(' => {
                    heads.push(matches!(&last, Last::Word { word, member: false } if CONTROL_KEYWORDS.contains(&word.as_str())));
                    Last::Punct('(')
                }
                ')' => Last::Close {
                    control: heads.pop().unwrap_or(false),
                },
                ']' | '}' => Last::Value,
                _ => Last::Punct(c),
            };
            at += 1;
        }
    }
    false
}

/// Where the string or template literal starting with the quote at `at` ends: past its closing quote, or the source's
/// end. A template's substitutions are read as its text.
fn literal_end(chars: &[char], at: usize) -> usize {
    let quote = chars[at];
    let mut index = at + 1;
    while let Some(&c) = chars.get(index) {
        if c == '\\' {
            index += 2;
            continue;
        }
        index += 1;
        if c == quote {
            break;
        }
    }
    index.min(chars.len())
}

/// Where the regular expression starting with the `/` at `at` ends, its flags included: its closing `/`, outside an
/// escape and a `[…]` class, on the same line. `None` when none closes it there, so the `/` divides after all.
fn regex_end(chars: &[char], at: usize) -> Option<usize> {
    let mut index = at + 1;
    let mut class = false;
    while let Some(&c) = chars.get(index) {
        match c {
            '\n' | '\r' => return None,
            '\\' => index += 1,
            '[' => class = true,
            ']' => class = false,
            '/' if !class => {
                while chars.get(index + 1).is_some_and(|c| c.is_ascii_alphabetic()) {
                    index += 1;
                }
                return Some(index);
            }
            _ => {}
        }
        index += 1;
    }
    None
}

/// Where the code from `at` on starts, past whitespace and line and block comments.
fn past_trivia(chars: &[char], mut at: usize) -> usize {
    loop {
        match (chars.get(at), chars.get(at + 1)) {
            (Some(c), _) if c.is_whitespace() => at += 1,
            (Some('/'), Some('/')) => {
                while chars.get(at).is_some_and(|&c| c != '\n') {
                    at += 1;
                }
            }
            (Some('/'), Some('*')) => {
                at += 2;
                while at < chars.len() && !(chars[at] == '*' && chars.get(at + 1) == Some(&'/')) {
                    at += 1;
                }
                at += 2;
            }
            _ => return at,
        }
    }
}

/// Whether the call whose method's name ends at `from` has a string literal (or a template literal without
/// substitutions) as its whole first argument: a `,` or `)` follows it, past comments. False for a call that isn't one
/// (no `(`).
fn literal_argument(chars: &[char], from: usize) -> bool {
    let open = past_trivia(chars, from);
    if chars.get(open) != Some(&'(') {
        return true;
    }
    let start = past_trivia(chars, open + 1);
    let Some(&quote) = chars.get(start).filter(|c| matches!(c, '\'' | '"' | '`')) else {
        return false;
    };
    let mut at = start + 1;
    while let Some(&c) = chars.get(at) {
        match c {
            '\\' => at += 1,
            '$' if quote == '`' && chars.get(at + 1) == Some(&'{') => return false,
            c if c == quote => return matches!(chars.get(past_trivia(chars, at + 1)), Some(',' | ')')),
            _ => {}
        }
        at += 1;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::computed_global_prefix;

    #[test]
    fn a_prefix_that_isn_t_a_lone_literal_is_computed() {
        for (source, computed) in [
            ("app.setGlobalPrefix(config.get('prefix'), {exclude: ['/']})", true),
            ("app.setGlobalPrefix('api' + suffix)", true),
            ("app.setGlobalPrefix(`api/${version}`)", true),
            ("app?.setGlobalPrefix(prefix)", true),
            ("app.setGlobalPrefix('api', {exclude: ['/']})", false),
            ("app.setGlobalPrefix( `api` )", false),
            ("app.setGlobalPrefix(\"api\\\"s\")", false),
            (
                "// app.setGlobalPrefix(config.value)\nconst text = 'app.setGlobalPrefix(value)'",
                false,
            ),
            (
                "/* app.setGlobalPrefix(value) */ const text = `app.setGlobalPrefix(${value})`",
                false,
            ),
            ("app.setGlobalPrefixes(prefix); setGlobalPrefix(prefix)", false),
            // Whitespace, line breaks and comments around the member's dot and inside the call are trivia.
            ("app. setGlobalPrefix(process.env.PREFIX)", true),
            ("app\n  .setGlobalPrefix(process.env.PREFIX)", true),
            ("app /* the app */ . /* its prefix */ setGlobalPrefix(prefix)", true),
            ("app.setGlobalPrefix /* prefix */ (prefix)", true),
            ("app.setGlobalPrefix(// the prefix\n  prefix)", true),
            ("app.setGlobalPrefix(/* prefix */ 'api')", false),
            ("app.setGlobalPrefix('api' /* prefix */)", false),
            ("app.setGlobalPrefix(\n  // the prefix\n  'api', // and none excluded\n)", false),
            ("'a.' + setGlobalPrefix(prefix)", false),
            // A regular expression's quote opens no string, and a division is no regular expression.
            ("const quote = /\"/; app.setGlobalPrefix(process.env.PREFIX);", true),
            ("const quote = /'[\"/]'/g; app.setGlobalPrefix(process.env.PREFIX);", true),
            ("function f() { return /`/.test(x) } app.setGlobalPrefix(prefix)", true),
            ("const half = total / 2; const s = 'app.setGlobalPrefix(prefix)'; x / 3", false),
            ("const half = a / b; app.setGlobalPrefix('api')", false),
            // After a control statement's head a regular expression starts; after a member named as a keyword, a
            // division does, comments and line breaks between them or not.
            ("if (ready) /\"/.test(value); app.setGlobalPrefix(prefix);", true),
            ("while (more) /* next */ /'/.exec(text); app.setGlobalPrefix(prefix);", true),
            ("const n = obj.return / 2; app.setGlobalPrefix(prefix); const r = /x/;", true),
            (
                "const n = obj\n  .return // half\n  / 2; app.setGlobalPrefix(prefix); const r = /x/;",
                true,
            ),
            ("return /* a quote */ /\"/.test(x) || app.setGlobalPrefix(prefix)", true),
            ("f(a) / 2; const s = \"app.setGlobalPrefix(prefix)\"; g(b) / 3", false),
        ] {
            assert_eq!(computed_global_prefix(source), computed, "{source}");
        }
    }

    #[test]
    fn nest_s_own_forwarding_call_counts_as_computed() {
        // The check reads text, not which object a call is on: NestJS's implementation of the method, forwarding it to
        // its configuration, reads as a computed prefix.
        let framework = "export class NestApplication {\n  setGlobalPrefix(prefix: string): this {\n    this.config.setGlobalPrefix(prefix);\n    return this;\n  }\n}\n";
        assert!(computed_global_prefix(framework));
    }
}
