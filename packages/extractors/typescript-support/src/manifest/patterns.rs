//! Node's subpath patterns (`"./*": "./src/*.ts"`) as the extractor matches them against files (`patterns.ts`): every
//! `*` in a pattern stands for the same text, which may span directories, and tests and tooling under it aren't API.

use super::rules::{ends_with_any, holds, rules};

/// The text the `*`s of `pattern` stand for in `file`, both `/`-separated, if it matches (`patternMatch`).
pub fn pattern_match<'a>(pattern: &str, file: &'a str) -> Option<&'a str> {
    let pieces: Vec<&str> = pattern.split('*').collect();
    if pieces.len() < 2 {
        return None;
    }
    let (first, last) = (pieces[0], pieces[pieces.len() - 1]);
    let fixed: usize = pieces.iter().map(|piece| piece.len()).sum();
    if file.len() <= fixed || !file.starts_with(first) || !file.ends_with(last) {
        return None;
    }
    let extra = file.len() - fixed;
    if !extra.is_multiple_of(pieces.len() - 1) {
        return None;
    }
    let star = file.get(first.len()..first.len() + extra / (pieces.len() - 1))?;
    (pieces.join(star) == file).then_some(star)
}

/// Whether a file a pattern matched is one the package exposes (`exposed`): not a test, nor in a tests or tooling
/// directory below the directory the pattern's fixed start names.
pub fn exposed(pattern: &str, file: &str) -> bool {
    let start = &pattern[..pattern.find('*').unwrap_or(pattern.len())];
    let below = file.get(start.rfind('/').map_or(0, |slash| slash + 1)..).unwrap_or(file);
    let mut directories: Vec<&str> = below.split('/').collect();
    let name = directories.pop().unwrap_or(file);
    let patterns = &rules().patterns;
    let test = patterns.test_infixes.iter().any(|infix| name.contains(infix.as_str()))
        || directories.iter().any(|directory| holds(&patterns.tooling, directory));
    !test
}

/// Whether a path is a declaration file (`one.d.ts`).
pub fn declaration(path: &str) -> bool {
    ends_with_any(path, &rules().extensions.declaration)
}

/// The module a declaration file declares (`one.d.ts` declares `one.js`), if it is one (`declared`).
fn declared(file: &str) -> Option<String> {
    rules()
        .patterns
        .declares
        .iter()
        .find_map(|(declaration, module)| file.strip_suffix(declaration.as_str()).map(|stem| format!("{stem}{module}")))
}

/// The text the `*`s of `pattern` stand for in `file` when the package exposes it through the pattern (`patternStar`),
/// as TypeScript resolves the specifiers the pattern maps: a declaration file through the module it declares
/// (`types/*` reaches `types/one.d.ts` as `one.js`, `lib/*.js` as `one`), unless the pattern is one of declarations
/// (`*.d.ts`), so a pattern of sources (`*.ts`) doesn't catch one.
pub fn pattern_star(pattern: &str, file: &str) -> Option<String> {
    if !exposed(pattern, file) {
        return None;
    }
    if declaration(file) && !declaration(pattern) {
        let module = declared(file)?;
        return pattern_match(pattern, &module).map(str::to_owned);
    }
    pattern_match(pattern, file).map(str::to_owned)
}

/// The files of `files` a pattern exposes, each with the text its `*`s stand for, in the files' order
/// (`patternMatches`). Where a module and its declaration both match with the same text, the declaration alone: it is
/// what TypeScript resolves the specifier to.
pub fn pattern_matches<'a>(pattern: &str, files: impl IntoIterator<Item = &'a str>) -> Vec<(String, &'a str)> {
    let matched: Vec<(String, &str)> = files
        .into_iter()
        .filter_map(|file| pattern_star(pattern, file).map(|star| (star, file)))
        .collect();
    let declared: Vec<String> = matched
        .iter()
        .filter(|(_, file)| declaration(file))
        .map(|(star, _)| star.clone())
        .collect();
    matched
        .into_iter()
        .filter(|(star, file)| declaration(file) || !declared.contains(star))
        .collect()
}

/// The subpaths a pattern export (`./features/*` to `src/features/*.ts`) has among `files`, each with its file: the
/// subpath's one `*` replaced with the text the pattern's stand for, of the files the package exposes. A subpath
/// without exactly one `*` has none (the extractor asks for `inputs.entrypoints`).
pub fn expand<'a>(subpath: &str, pattern: &str, files: impl IntoIterator<Item = &'a str>) -> Vec<(String, String)> {
    if subpath.matches('*').count() != 1 {
        return Vec::new();
    }
    pattern_matches(pattern, files)
        .into_iter()
        .map(|(star, file)| (subpath.replacen('*', &star, 1), file.to_owned()))
        .collect()
}

/// The key of `keys` (subpaths such as `./types/*`, or `inputs.entrypoints` keys) that Node resolves the concrete
/// `subpath` through, if any (`subpathKey`): the subpath itself when it is a key, else the pattern key with exactly one
/// `*` matching it whose text before the `*` is longest, then the longest such key. Only that key's target counts, so a
/// more specific `"./types/internal/*": null` excludes what `"./types/*"` would otherwise reach.
pub fn subpath_key<'a>(keys: impl IntoIterator<Item = &'a str>, subpath: &str) -> Option<&'a str> {
    let mut best: Option<&'a str> = None;
    for key in keys {
        if key == subpath && !subpath.contains('*') {
            return Some(key);
        }
        let Some(star) = key.find('*').filter(|star| key.rfind('*') == Some(*star)) else {
            continue;
        };
        let (head, tail) = (&key[..star], &key[star + 1..]);
        if subpath.len() < key.len() || !subpath.starts_with(head) || !subpath.ends_with(tail) {
            continue;
        }
        if best.is_none_or(|other| more_specific(key, other)) {
            best = Some(key);
        }
    }
    best
}

/// Whether pattern key `key` is more specific than pattern key `other`, as Node orders them: longer before the `*`,
/// then longer.
fn more_specific(key: &str, other: &str) -> bool {
    let (base, other_base) = (key.find('*'), other.find('*'));
    if base == other_base {
        key.len() > other.len()
    } else {
        base > other_base
    }
}
