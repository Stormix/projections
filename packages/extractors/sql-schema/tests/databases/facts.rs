//! Facts: a schema as a flat, sorted map from a path (`invoices / column total / nullable`, `invoices / unique (number)`)
//! to a value, the form both sides are brought to before they're compared, and the normalizations that make a
//! database's spelling and the model's comparable.

use crate::shape::Engine;
use std::collections::BTreeMap;
use std::iter::Peekable;
use std::str::Chars;

/// What a schema says, by path. A constraint's path is its kind and what it covers, never its name, so two sides that
/// name it differently still compare; its name is a fact of its own (`<path> / name`).
#[derive(Default, Debug)]
pub struct Facts(pub BTreeMap<String, String>);

/// The suffix of a constraint's name fact. A database names every constraint and the model only those a statement
/// names, so a name the model doesn't give isn't a difference.
pub const NAME: &str = " / name";

impl Facts {
    /// Sets `path` to `value` and returns the path it took: a second item at the same path (two unnamed indexes on the
    /// same columns) takes `<path>#2`, a third `<path>#3`.
    pub fn set(&mut self, path: String, value: impl Into<String>) -> String {
        let mut unique = path.clone();
        let mut count = 1;
        while self.0.contains_key(&unique) {
            count += 1;
            unique = format!("{path}#{count}");
        }
        self.0.insert(unique.clone(), value.into());
        unique
    }
}

/// One difference: the path, and what each side has there (`None`, nothing).
#[derive(Debug, PartialEq, Eq)]
pub struct Divergence {
    pub path: String,
    pub model: Option<String>,
    pub database: Option<String>,
}

impl std::fmt::Display for Divergence {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let show = |side: &Option<String>| side.as_ref().map_or_else(|| "(none)".to_owned(), |value| format!("{value:?}"));
        write!(f, "{}: model {}, database {}", self.path, show(&self.model), show(&self.database))
    }
}

/// What separates an item's path from its parts': `invoices / column total / nullable` is part of
/// `invoices / column total`, which is part of `invoices`.
pub const PART: &str = " / ";

/// Where `model` and `database` differ, but for a name the model doesn't give, which the database made up, and for
/// the parts of an item only one of them has, which is the one difference.
pub fn diff(model: &Facts, database: &Facts) -> Vec<Divergence> {
    let mut paths: Vec<&String> = model.0.keys().chain(database.0.keys()).collect();
    paths.sort();
    paths.dedup();
    let differing: Vec<Divergence> = paths
        .into_iter()
        .filter_map(|path| {
            let (m, d) = (model.0.get(path), database.0.get(path));
            // A name the model doesn't give is one the database made up.
            let unnamed = path.ends_with(NAME) && m.is_none();
            (m != d && !unnamed).then(|| Divergence {
                path: path.clone(),
                model: m.cloned(),
                database: d.cloned(),
            })
        })
        .collect();
    let one_sided: Vec<String> = differing
        .iter()
        .filter(|d| d.model.is_none() || d.database.is_none())
        .map(|d| format!("{}{PART}", d.path))
        .collect();
    differing
        .into_iter()
        .filter(|d| !one_sided.iter().any(|item| d.path.starts_with(item.as_str())))
        .collect()
}

/// An identifier as both sides compare it, unquoted: in PostgreSQL with its case, which both sides keep as PostgreSQL
/// does (an unquoted name folded to lower case, `"Users"` as written), so `"Users"` and `users` are two; in SQLite,
/// whose names are alike whatever their case, lower-cased.
pub fn identifier(name: &str, engine: Engine) -> String {
    let unquoted = name.trim().trim_matches(['"', '`']).replace("\"\"", "\"");
    match engine {
        Engine::Postgres => unquoted,
        Engine::Sqlite => unquoted.to_lowercase(),
    }
}

/// A possibly qualified name as both sides compare it, without `engine`'s default schema (PostgreSQL's `public`,
/// SQLite's `main`), and with a part that has a dot quoted, so `"main.users"` stays one name.
pub fn qualified(name: &str, engine: Engine) -> String {
    let default = match engine {
        Engine::Postgres => "public",
        Engine::Sqlite => "main",
    };
    let parts: Vec<String> = split_name(name).iter().map(|part| identifier(part, engine)).collect();
    let parts = match parts.as_slice() {
        [schema, rest @ ..] if !rest.is_empty() && schema == default => rest,
        all => all,
    };
    let shown: Vec<String> = parts
        .iter()
        .map(|part| match part.contains('.') {
            true => format!("\"{part}\""),
            false => part.clone(),
        })
        .collect();
    shown.join(".")
}

/// A name's parts, split at the dots outside double quotes.
fn split_name(name: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let (mut quoted, mut start) = (false, 0);
    for (at, c) in name.char_indices() {
        match c {
            '"' => quoted = !quoted,
            '.' if !quoted => {
                parts.push(&name[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    parts.push(&name[start..]);
    parts
}

/// An expression that doesn't parse, compared loosely as text: lower-cased outside strings, without whitespace,
/// parentheses, brackets, identifier quotes or casts (`'a'::text`), with `x = ANY (ARRAY[...])` read as `x IN (...)`,
/// `!=` as `<>` and, in PostgreSQL, a quoted number as the number. It keeps a string (`'renamed'`) apart from a name (`"renamed"`), but
/// not `(a OR b) AND c` from `a OR (b AND c)`: [`crate::expressions`] compares those that parse.
pub fn loose(text: &str, engine: Engine) -> String {
    let mut out = String::new();
    let mut chars = text.trim().chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\'' => {
                out.push('\'');
                while let Some(inner) = chars.next() {
                    out.push(inner);
                    if inner == '\'' {
                        match chars.peek() == Some(&'\'') {
                            true => out.push(chars.next().unwrap_or('\'')),
                            false => break,
                        }
                    }
                }
            }
            ':' if chars.peek() == Some(&':') => {
                chars.next();
                skip_cast(&mut chars);
            }
            '"' | '`' | '(' | ')' | '[' | ']' => {}
            c if c.is_whitespace() => {}
            c => out.extend(c.to_lowercase()),
        }
    }
    let out = out.replace("!=", "<>").replace("=anyarray", "in").replace("<>allarray", "notin");
    // PostgreSQL quotes a negative number it casts (`'-1'::integer`); in SQLite, `'1'` is text and `1` an integer.
    match engine {
        Engine::Postgres => unquote_numbers(&out),
        Engine::Sqlite => out,
    }
}

/// Past a cast's type: `text`, `character varying(20)`, `timestamp with time zone`, `public.mood[]`.
fn skip_cast(chars: &mut Peekable<Chars<'_>>) {
    const CONTINUATIONS: [&str; 4] = ["varying", "precision", "with time zone", "without time zone"];
    while chars.peek().is_some_and(|c| c.is_whitespace()) {
        chars.next();
    }
    loop {
        while chars.peek().is_some_and(|c| c.is_alphanumeric() || matches!(c, '_' | '.' | '"')) {
            chars.next();
        }
        let rest: String = chars.clone().collect();
        let trimmed = rest.trim_start();
        let lower = trimmed.to_ascii_lowercase();
        let continuation = CONTINUATIONS
            .iter()
            .find(|word| lower.starts_with(*word) && !lower[word.len()..].starts_with(char::is_alphanumeric));
        let Some(word) = continuation else { break };
        let skip = rest.len() - trimmed.len() + word.len();
        for _ in 0..rest[..skip].chars().count() {
            chars.next();
        }
    }
    let mut skip_group = |open: char, close: char| {
        while chars.peek() == Some(&open) {
            for c in chars.by_ref() {
                if c == close {
                    break;
                }
            }
        }
    };
    skip_group('(', ')');
    skip_group('[', ']');
}

/// `'-1'` as `-1`: PostgreSQL quotes a negative number it casts.
fn unquote_numbers(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find('\'') {
        out.push_str(&rest[..at]);
        let after = &rest[at + 1..];
        let Some(end) = after.find('\'') else {
            out.push_str(&rest[at..]);
            return out;
        };
        let inner = &after[..end];
        match !inner.is_empty() && inner.parse::<f64>().is_ok() {
            true => out.push_str(inner),
            false => out.push_str(&format!("'{inner}'")),
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

/// A type as written, compared: lower-cased, with single spaces, none before an opening parenthesis and none after a
/// comma.
pub fn spelled(text: &str) -> String {
    spaced(&text.to_lowercase())
}

/// `text`'s spacing as both sides compare it: single spaces, none after a comma or before a parenthesis.
fn spaced(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace(", ", ",")
        .replace(" (", "(")
}

/// `text` lower-cased but for what's in double quotes, as PostgreSQL folds names: `"Mood"` and `mood` are two types.
fn folded(text: &str) -> String {
    let mut quoted = false;
    let mut out = String::new();
    for c in text.chars() {
        if c == '"' {
            quoted = !quoted;
        }
        match quoted {
            true => out.push(c),
            false => out.extend(c.to_lowercase()),
        }
    }
    out
}

/// A PostgreSQL type as `format_type` writes it: `int4`, `serial` and `int` are `integer`, `varchar(20)` is
/// `character varying(20)`, `timestamptz(3)` is `timestamp(3) with time zone`; an array of any dimension is one `[]`.
/// A quoted name keeps its case, so `"Mood"` is no alias and not `mood`.
pub fn postgres_type(text: &str) -> String {
    let spelled = spaced(&folded(text));
    let (base, array) = match spelled.find('[') {
        Some(at) => (spelled[..at].trim().to_owned(), true),
        None => (spelled.clone(), false),
    };
    let (name, arguments) = match (base.find('('), base.rfind(')')) {
        (Some(open), Some(close)) if open < close => {
            // `timestamp(3) with time zone`'s name is `timestamp with time zone`.
            let name = format!("{} {}", &base[..open], &base[close + 1..]);
            (
                name.split_whitespace().collect::<Vec<_>>().join(" "),
                Some(base[open + 1..close].to_owned()),
            )
        }
        _ => (base, None),
    };
    let name = qualified(&name, Engine::Postgres);
    let with = |canonical: &str| match &arguments {
        Some(arguments) => format!("{canonical}({arguments})"),
        None => canonical.to_owned(),
    };
    let sized = |canonical: &str| match &arguments {
        Some(arguments) => format!("{canonical}({arguments})"),
        None => format!("{canonical}(1)"),
    };
    let timed = |kind: &str, zone: &str| match &arguments {
        Some(arguments) => format!("{kind}({arguments}) {zone}"),
        None => format!("{kind} {zone}"),
    };
    let canonical = match name.as_str() {
        "int" | "int4" | "integer" | "serial" | "serial4" => "integer".to_owned(),
        "bigint" | "int8" | "bigserial" | "serial8" => "bigint".to_owned(),
        "smallint" | "int2" | "smallserial" | "serial2" => "smallint".to_owned(),
        "bool" | "boolean" => "boolean".to_owned(),
        "float8" | "double precision" | "double" => "double precision".to_owned(),
        "float4" | "real" => "real".to_owned(),
        "float" => match arguments.as_deref().and_then(|precision| precision.parse::<u32>().ok()) {
            Some(precision) if precision <= FLOAT4_PRECISION => "real".to_owned(),
            _ => "double precision".to_owned(),
        },
        "varchar" | "character varying" | "char varying" => with("character varying"),
        "char" | "character" | "bpchar" => sized("character"),
        // A precision alone has a scale of 0: `numeric(10)` is `numeric(10,0)`.
        "decimal" | "numeric" => match &arguments {
            Some(precision) if !precision.contains(',') => format!("numeric({precision},0)"),
            _ => with("numeric"),
        },
        "timestamptz" | "timestamp with time zone" => timed("timestamp", "with time zone"),
        "timestamp" | "timestamp without time zone" => timed("timestamp", "without time zone"),
        "timetz" | "time with time zone" => timed("time", "with time zone"),
        "time" | "time without time zone" => timed("time", "without time zone"),
        "varbit" | "bit varying" => with("bit varying"),
        "bit" => sized("bit"),
        _ => with(&name),
    };
    match array {
        true => format!("{canonical}[]"),
        false => canonical,
    }
}

/// The largest `float(p)` precision PostgreSQL stores as `real`; a larger one is `double precision`.
const FLOAT4_PRECISION: u32 = 24;

/// A referential action as both sides compare it: lower-cased, and `no action` when none is given.
pub fn action(text: Option<&str>) -> String {
    text.map_or_else(|| "no action".to_owned(), |action| action.trim().to_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn postgresql_types_compare_by_their_canonical_name() {
        assert_eq!(postgres_type("varchar(200)"), "character varying(200)");
        assert_eq!(postgres_type("TIMESTAMPTZ"), "timestamp with time zone");
        assert_eq!(postgres_type("timestamptz(3)"), "timestamp(3) with time zone");
        assert_eq!(postgres_type("timestamp(3) with time zone"), "timestamp(3) with time zone");
        assert_eq!(postgres_type("numeric(10, 2)"), "numeric(10,2)");
        assert_eq!(postgres_type("bigserial"), "bigint");
        assert_eq!(postgres_type("int[][]"), "integer[]");
        assert_eq!(postgres_type("public.mood"), "mood");
        assert_eq!(postgres_type("char"), "character(1)");
        assert_eq!(postgres_type("decimal(10)"), "numeric(10,0)");
    }
}
