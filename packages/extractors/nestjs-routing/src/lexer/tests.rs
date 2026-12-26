use super::{Kind, tokenize};

fn texts(source: &str) -> Vec<String> {
    tokenize(source).unwrap().into_iter().map(|token| token.text).collect()
}

#[test]
fn comments_strings_templates_and_regexes_are_one_token_or_none() {
    let source = r#"
// @Get(':commented')
/* @Post('block') */
const a = "@Delete(':id')"; const b = '@Put(\'x\')';
const c = `@Patch(${route('@Get(')}) ${`nested ${'@All('}`}`;
const d = /@Get\(['"]/g.test(x) / 2;
"#;
    let tokens = tokenize(source).unwrap();
    assert!(!tokens.iter().any(|token| token.is("@")), "{tokens:?}");
    let template = tokens.iter().find(|token| token.kind == Kind::Template).unwrap();
    assert_eq!(template.value, None);
    let regex = tokens.iter().find(|token| token.kind == Kind::Regex).unwrap();
    assert_eq!(regex.text, r#"/@Get\(['"]/g"#);
    assert!(
        tokens.iter().any(|token| token.is("/")),
        "the division after the call stays a division"
    );
    let string = tokens.iter().find(|token| token.kind == Kind::Str).unwrap();
    assert_eq!(string.value.as_deref(), Some("@Delete(':id')"));
    assert_eq!(tokens.last().unwrap().line, 6);
}

#[test]
fn values_lines_and_spacing_are_recorded() {
    let tokens = tokenize("@Get( `orders/:id` )\n@Header('X-A', \"b\\u0041\")").unwrap();
    assert_eq!(tokens[3].value.as_deref(), Some("orders/:id"));
    assert!(tokens[3].spaced && !tokens[1].spaced);
    let header = tokens.iter().filter(|token| token.kind == Kind::Str).nth(1).unwrap();
    assert_eq!(header.value.as_deref(), Some("bA"));
    assert_eq!(header.line, 2);
}

#[test]
fn operators_and_numbers_are_whole() {
    assert_eq!(
        texts("a?.b ?? c => ...d === 1e-3"),
        ["a", "?.", "b", "??", "c", "=>", "...", "d", "===", "1e-3"]
    );
    assert_eq!(texts("x = a / b / c"), ["x", "=", "a", "/", "b", "/", "c"]);
    assert_eq!(texts("return /a/i"), ["return", "/a/i"]);
    assert_eq!(texts("#!/usr/bin/env node\n#private"), ["#private"]);
}

#[test]
fn what_never_ends_is_an_error_naming_its_line() {
    for (source, message) in [
        ("\n'open", "line 2: a string never ends"),
        ("`open ${a}", "line 1: a template literal never ends"),
        ("`${ open`", "a template literal"),
        ("/* open", "line 1: a comment never ends"),
    ] {
        let error = tokenize(source).unwrap_err().to_string();
        assert!(error.contains(message), "{source}: {error}");
    }
}

/// Runs `read` on a thread with the 2 MiB stack Rust's test threads get, so unbounded recursion overflows it.
fn on_small_stack<T: Send + 'static>(read: impl FnOnce() -> T + Send + 'static) -> T {
    std::thread::Builder::new()
        .stack_size(2 * 1024 * 1024)
        .spawn(read)
        .unwrap()
        .join()
        .unwrap()
}

#[test]
fn nesting_past_the_limit_is_an_error_not_a_stack_overflow() {
    let templates = format!("{}0{}", "`${".repeat(20_000), "}`".repeat(20_000));
    let error = on_small_stack(move || tokenize(&templates).map(|_| ()).unwrap_err().to_string());
    assert!(error.contains("nest deeper than 256"), "{error}");
    let arrays = format!("@Get({}{})", "[".repeat(20_000), "]".repeat(20_000));
    let error = on_small_stack(move || tokenize(&arrays).map(|_| ()).unwrap_err().to_string());
    assert!(error.contains("line 1: brackets nest deeper than 256"), "{error}");
    // Nesting within the limit reads.
    let nested = format!("@Get({}'a'{})", "[".repeat(200), "]".repeat(200));
    assert_eq!(on_small_stack(move || tokenize(&nested).map(|tokens| tokens.len()).unwrap()), 405);
}

#[test]
fn a_slash_after_a_control_head_or_in_a_substitution_starts_a_regular_expression() {
    let tokens = tokenize("if (true) /}/.test('x'); while (a) /b/g; f(x) / 2").unwrap();
    let regexes: Vec<&str> = tokens
        .iter()
        .filter(|token| token.kind == Kind::Regex)
        .map(|token| token.text.as_str())
        .collect();
    assert_eq!(regexes, ["/}/", "/b/g"]);
    assert!(
        tokens.iter().any(|token| token.is("/")),
        "a call's `)` is still followed by a division"
    );
    let tokens = tokenize("const t = `${/`/.test('x')}`; @Get() x").unwrap();
    assert_eq!(tokens.iter().filter(|token| token.kind == Kind::Template).count(), 1);
    assert!(tokens.iter().any(|token| token.is("@")));
}

#[test]
fn each_opening_bracket_knows_its_closer() {
    let tokens = tokenize("f(a, [b, {c}]) (").unwrap();
    let closers: Vec<Option<usize>> = tokens.iter().map(|token| token.closer).collect();
    assert_eq!((closers[1], closers[4], closers[7]), (Some(10), Some(6), Some(2)));
    assert_eq!(closers[12], None, "an unclosed bracket has no closer");
}

#[test]
fn a_keyword_after_a_member_access_is_no_control_head() {
    let tokens = tokenize("@Get() a() { obj.if(4) / 2; obj?.while(1) / 3; } @Get('/later') b() {}").unwrap();
    assert!(!tokens.iter().any(|token| token.kind == Kind::Regex), "{tokens:?}");
    assert_eq!(tokens.iter().filter(|token| token.is("@")).count(), 2);
}

#[test]
fn slashes_that_open_no_regular_expression_on_a_long_line_tokenize_in_linear_time() {
    // Each `/` may start a regular expression, and none closes on the line.
    // `x = ( / '[' + …` tries a regular expression at each `/`, and each try runs into the `[`'s class to the line's end.
    for unit in [
        "obj.if(4) / '['.length + ",
        "x = ( / 1 + ",
        "x = ( / '[' + ",
        "obj.return / '['.length + ",
    ] {
        let source = unit.repeat(100_000);
        let (sender, receiver) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tokenize(&source);
            let _ = sender.send(());
        });
        assert!(
            receiver.recv_timeout(std::time::Duration::from_secs(20)).is_ok(),
            "{unit}: took over 20 s"
        );
    }
}

#[test]
fn a_keyword_as_a_property_s_name_is_no_keyword_and_a_failed_regex_doesn_t_hide_a_later_one() {
    let regexes = |source: &str| -> Vec<String> {
        tokenize(source)
            .unwrap()
            .into_iter()
            .filter(|token| token.kind == Kind::Regex)
            .map(|token| token.text)
            .collect()
    };
    for access in [".", "?."] {
        let source = format!("const n = obj{access}return / '['.length; const r = /}}/; const q = /\"/;");
        assert_eq!(regexes(&source), ["/}/", "/\"/"], "{source}");
    }
    // A `/` that can't close its regular expression is a division, and the next one on the line still starts one.
    assert_eq!(regexes("x = ( / '[' + 1; const r = /}/;"), ["/}/"]);
    assert_eq!(regexes("return /a/; obj.typeof / 2; void /b/"), ["/a/", "/b/"]);
}

#[test]
fn a_template_literal_s_parts_are_its_texts_and_its_substitutions_as_written() {
    let parts = super::template(r"`${ApiPath.Rest}/a\u0062/${`${nested}`}`").unwrap();
    assert_eq!(parts.texts, ["", "/ab/", ""]);
    assert_eq!(parts.substitutions, ["ApiPath.Rest", "`${nested}`"]);
    assert_eq!(super::template("`plain`").unwrap().texts, ["plain"]);
    assert_eq!(super::template("'string'"), None);
    assert_eq!(super::template("`a` + `b`"), None);
}
