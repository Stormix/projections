//! Reading a JavaScript or TypeScript source's text without parsing it: the module specifiers it imports, its code
//! apart from its comments and strings, and the ways it loads modules that can't be read from it.

/// A module specifier a file imports, exports from or requires.
static SPECIFIERS: std::sync::LazyLock<Option<regex::Regex>> = std::sync::LazyLock::new(|| {
    regex::Regex::new(r#"(?m)(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|(?:^|[;{}])\s*import\s*)['"]([^'"\n]+)['"]"#).ok()
});

/// An `import(…)` or `require(…)` call in code.
static CALLS: std::sync::LazyLock<Option<regex::Regex>> =
    std::sync::LazyLock::new(|| regex::Regex::new(r"\b(?:import|require)\s*\(\s*").ok());

/// What an `import(…)` or `require(…)` argument may start with that makes a file URL from a path
/// (`pathToFileURL(…)`, `new URL(…)`), which Node loads as it is, never through `node_modules`.
const FILE_URLS: [&str; 3] = ["pathToFileURL(", "url.pathToFileURL(", "new URL("];

/// A way to resolve or load a module [`specifiers`] doesn't read: `require.resolve(…)`, `import.meta.resolve(…)`, a
/// `require` made with `createRequire`, Node's module loader itself (`Module._load`, `module.require`), or another
/// Node process running a module (`fork(…)`, `process.execPath`).
static OTHER_RESOLUTION: std::sync::LazyLock<Option<regex::Regex>> = std::sync::LazyLock::new(|| {
    regex::Regex::new(
        r"\brequire\s*\.\s*resolve\b|\bimport\s*\.\s*meta\s*\.\s*resolve\b|\bcreateRequire\b|\b_resolveFilename\b|\b_load\s*\(|\bmodule\s*\.\s*require\b|\bfork\s*\(|\bexecPath\b",
    )
    .ok()
});

/// Whether `text` resolves or loads a module in a way [`specifiers`] doesn't read ([`OTHER_RESOLUTION`]), its
/// comments and strings aside.
pub(crate) fn other_resolution(text: &str) -> bool {
    OTHER_RESOLUTION.as_ref().is_none_or(|other| other.is_match(&masked(text)))
}

/// Whether `text` imports or requires a file URL it makes from a path ([`FILE_URLS`]), its comments and strings aside:
/// whatever file that is.
pub(crate) fn file_url_imports(text: &str) -> bool {
    let Some(calls) = CALLS.as_ref() else {
        return true;
    };
    let code = masked(text);
    calls
        .find_iter(&code)
        .any(|call| FILE_URLS.iter().any(|start| code[call.end()..].starts_with(start)))
}

/// Whether `text` imports or requires a module it computes (`import(name)`, `require('items-' + name)`,
/// `require(\`${x}\`)`), whose specifier can't be read from it, its comments and strings aside: only a quoted
/// specifier that is the whole first argument ([`specifiers`] reads it), or a file URL ([`file_url_imports`]), isn't.
pub(crate) fn computed_imports(text: &str) -> bool {
    let Some(calls) = CALLS.as_ref() else {
        return true;
    };
    let code = masked(text);
    calls.find_iter(&code).any(|call| {
        let argument = &code[call.end()..];
        !FILE_URLS.iter().any(|start| argument.starts_with(start)) && !whole_literal(argument)
    })
}

/// Whether `argument`, a call's arguments in masked code, starts with a quoted string that is the whole first
/// argument: what follows its closing quote ends it (`)` or `,`). A string's contents are blanked, so the next quote
/// of its kind closes it.
fn whole_literal(argument: &str) -> bool {
    let Some(quote) = argument.chars().next().filter(|quote| matches!(quote, '\'' | '"')) else {
        return false;
    };
    let rest = &argument[quote.len_utf8()..];
    rest.find(quote)
        .is_some_and(|end| rest[end + quote.len_utf8()..].trim_start().starts_with([')', ',']))
}

/// A statement only an ES module may have: a static `import` (not `import(…)`) or an `export` (`export{a}from`, `export*`
/// included), at a statement's start.
static MODULE_SYNTAX: std::sync::LazyLock<Option<regex::Regex>> =
    std::sync::LazyLock::new(|| regex::Regex::new(r#"(?m)(?:^|[;{}])\s*(?:import\s*[\w{*'"]|export[\s{*])"#).ok());

/// Whether `text`, its comments and strings aside, has a statement only an ES module may have ([`MODULE_SYNTAX`]): what
/// Node reads a `.js` file of a package whose `package.json` names no `type` as.
pub(crate) fn module_syntax(text: &str) -> bool {
    MODULE_SYNTAX.as_ref().is_some_and(|syntax| syntax.is_match(&masked(text)))
}

/// How a module specifier is loaded, which decides the `exports` condition Node resolves it with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Operation {
    /// `import … from`, `export … from` or `import '…'`: the importing file's own module system.
    Static,
    /// `import(…)`: always as an ES module.
    Dynamic,
    /// `require(…)`: always as CommonJS.
    Require,
}

/// The module specifiers `text` imports, exports from or requires, its comments and other strings aside: found in its
/// code alone ([`masked`]), and read from the strings where they stand.
pub(crate) fn specifiers(text: &str) -> Vec<String> {
    operations(text).into_iter().map(|(specifier, _)| specifier).collect()
}

/// [`specifiers`], each with how it is loaded.
pub(crate) fn operations(text: &str) -> Vec<(String, Operation)> {
    let Some(specifiers) = SPECIFIERS.as_ref() else {
        return Vec::new();
    };
    let code = masked(text);
    specifiers
        .captures_iter(&code)
        .filter_map(|found| Some((found.get(0)?.as_str(), found.get(1)?)))
        .map(|(statement, found)| {
            // A side-effect import's match starts with the `;`, `{` or `}` before it.
            let statement = statement.trim_start_matches([';', '{', '}']).trim_start();
            let operation = if statement.starts_with("require") {
                Operation::Require
            } else if statement.starts_with("import") && statement[..statement.len() - found.len()].contains('(') {
                Operation::Dynamic
            } else {
                Operation::Static
            };
            // A call's specifier is its whole first argument, never the start of one it computes (`'./lib/' + mode`).
            let computed = operation != Operation::Static && !whole_literal(&code[found.start().saturating_sub(1)..]);
            (text[found.range()].to_owned(), operation, computed)
        })
        .filter(|(specifier, _, computed)| !computed && !specifier.trim().is_empty())
        .map(|(specifier, operation, _)| (specifier, operation))
        .collect()
}

/// `text` with its comments and the contents of its strings and template literals blanked, newlines kept, at the same
/// byte offsets: an import written inside a string (`"import('./x')"`) isn't code, though one in a template literal's
/// interpolation (`${require('./x')}`) is. Regular expression literals are read as code.
fn masked(text: &str) -> String {
    views(text).0
}

/// The contents of `text`'s strings and template literals alone, everything else blanked, newlines kept: what a
/// program may pass to a shell or another program (`execSync('npx tool')`).
pub(crate) fn string_contents(text: &str) -> String {
    views(text).1
}

/// `text` as code ([`masked`]) and as the contents of its strings ([`string_contents`]), each at the same byte offsets.
fn views(text: &str) -> (String, String) {
    enum State {
        Code,
        Line,
        Block,
        Quoted(char),
    }
    fn blank(view: &mut String, character: char) {
        if character == '\n' {
            view.push('\n');
        } else {
            view.extend(std::iter::repeat_n(' ', character.len_utf8()));
        }
    }
    let (mut code, mut strings) = (String::with_capacity(text.len()), String::with_capacity(text.len()));
    // A character of code, of a string's contents, or of neither (a comment).
    let as_code = |code: &mut String, strings: &mut String, character: char| {
        code.push(character);
        blank(strings, character);
    };
    let as_string = |code: &mut String, strings: &mut String, character: char| {
        blank(code, character);
        strings.push(character);
    };
    let as_comment = |code: &mut String, strings: &mut String, character: char| {
        blank(code, character);
        blank(strings, character);
    };
    let mut state = State::Code;
    // Each template literal interpolation (`${…}`) open around the code, by how many braces are open inside it.
    let mut interpolations: Vec<usize> = Vec::new();
    let mut characters = text.chars().peekable();
    while let Some(character) = characters.next() {
        match state {
            State::Code => match (character, characters.peek()) {
                ('/', Some('/')) => {
                    state = State::Line;
                    as_comment(&mut code, &mut strings, character);
                }
                ('/', Some('*')) => {
                    state = State::Block;
                    as_comment(&mut code, &mut strings, character);
                    as_comment(&mut code, &mut strings, characters.next().unwrap_or('*'));
                }
                ('\'' | '"' | '`', _) => {
                    state = State::Quoted(character);
                    as_code(&mut code, &mut strings, character);
                }
                ('}', _) if interpolations.last() == Some(&0) => {
                    interpolations.pop();
                    state = State::Quoted('`');
                    as_code(&mut code, &mut strings, character);
                }
                ('{' | '}', _) => {
                    if let Some(open) = interpolations.last_mut() {
                        *open = if character == '{' { *open + 1 } else { *open - 1 };
                    }
                    as_code(&mut code, &mut strings, character);
                }
                _ => as_code(&mut code, &mut strings, character),
            },
            State::Line => {
                if character == '\n' {
                    state = State::Code;
                }
                as_comment(&mut code, &mut strings, character);
            }
            State::Block => {
                as_comment(&mut code, &mut strings, character);
                if character == '*' && characters.peek() == Some(&'/') {
                    as_comment(&mut code, &mut strings, characters.next().unwrap_or('/'));
                    state = State::Code;
                }
            }
            State::Quoted('`') if character == '$' && characters.peek() == Some(&'{') => {
                // An interpolation is code: an import in it loads.
                as_code(&mut code, &mut strings, character);
                as_code(&mut code, &mut strings, characters.next().unwrap_or('{'));
                interpolations.push(0);
                state = State::Code;
            }
            State::Quoted(quote) => {
                if character == '\\' {
                    as_string(&mut code, &mut strings, character);
                    if let Some(escaped) = characters.next() {
                        as_string(&mut code, &mut strings, escaped);
                    }
                } else if character == quote {
                    as_code(&mut code, &mut strings, character);
                    state = State::Code;
                } else {
                    as_string(&mut code, &mut strings, character);
                }
            }
        }
    }
    (code, strings)
}

#[cfg(test)]
mod tests {
    #[test]
    fn specifiers_are_read_from_code_not_strings_or_comments() {
        let text = concat!(
            "import { a } from './a';\n",
            "export * from \"./b\";\n",
            "// import './commented';\n",
            "/* export * from './blocked'; */\n",
            "export const example = \"import('./optional')\";\n",
            "const template = `require('./templated')`;\n",
            "const escaped = 'it\\'s from \"./quoted\"';\n",
            "const lazy = () => import('./lazy');\n",
            "const ünïcode = require('./ünïcode');\n",
        );
        assert_eq!(super::specifiers(text), ["./a", "./b", "./lazy", "./ünïcode"]);
    }

    #[test]
    fn imports_after_a_statement_and_in_an_interpolation_are_read() {
        let text = "import 'node:fs'; import 'items-label'
const x = `${require('items-kind').kind} {${({a: 1}).a}}`
";
        assert_eq!(super::specifiers(text), ["node:fs", "items-label", "items-kind"]);
        assert!(!super::computed_imports(text));
    }

    #[test]
    fn only_a_whole_quoted_specifier_or_a_file_url_is_not_computed() {
        for text in [
            "require('items-' + name)",
            "await import(name)",
            "require(`./${name}`)",
            "const x = `${require(name)}`",
        ] {
            assert!(super::computed_imports(text), "{text}");
        }
        for text in [
            "require('items-label')",
            "await import('./x.mjs', {with: {type: 'json'}})",
            "await import(pathToFileURL(join(root, 'x.mjs')).href)",
            "await import(new URL('./x.mjs', import.meta.url))",
        ] {
            assert!(!super::computed_imports(text), "{text}");
        }
        // A computed call names no specifier, not even the literal it starts with.
        assert!(super::specifiers("require('./lib/' + mode + '.js'); import('./x/' + name)").is_empty());
    }

    #[test]
    fn a_compact_export_is_module_syntax_and_exports_isnt() {
        assert!(super::module_syntax("export{serve}from './bridge.js?v=1'"));
        assert!(super::module_syntax("export*from './all.js'"));
        assert!(!super::module_syntax("exports.serve = serve"));
    }
}
