//! Expressions (checks, defaults, generated columns, index predicates and expressions) as both sides compare them:
//! parsed, then printed with every operation in parentheses, so grouping that changes the meaning stays and grouping
//! that doesn't (PostgreSQL's parentheses around each operation it deparses) goes. The casts PostgreSQL adds are
//! dropped where they keep the value, judged by the column's type ([`coercion`]); arithmetic is written in the kind of
//! number it's done in ([`as_kind`]). PostgreSQL's `x = ANY (ARRAY[...])` is `x IN (...)` and its `x >= a AND x <= b`
//! stands for `BETWEEN`, a quoted number is the number, and names are lower-cased; a string (`'renamed'`) stays apart
//! from a name (`"renamed"`). Text that doesn't parse falls back to [`loose`].

use crate::facts::{loose, postgres_type};
use crate::shape::Engine;
use projections_extractor_sql_ddl::sqlparser::ast::{
    BinaryOperator, DataType, Expr, FunctionArg, FunctionArgExpr, FunctionArguments, Ident, InTarget, UnaryOperator, Value,
};
use projections_extractor_sql_ddl::sqlparser::dialect::{Dialect, PostgreSqlDialect, SQLiteDialect};
use projections_extractor_sql_ddl::sqlparser::parser::Parser;
use projections_extractor_sql_ddl::sqlparser::tokenizer::Token;
use std::collections::BTreeMap;

/// One expression on a table with columns of `types`, compared.
pub fn canonical(text: &str, engine: Engine, types: &Types) -> String {
    let dialect: Box<dyn Dialect> = match engine {
        Engine::Postgres => Box::new(PostgreSqlDialect {}),
        Engine::Sqlite => Box::new(SQLiteDialect {}),
    };
    let parsed = Parser::new(dialect.as_ref()).try_with_sql(text).and_then(|mut parser| {
        let expression = parser.parse_expr()?;
        match parser.peek_token().token {
            Token::EOF => Ok(Some(expression)),
            _ => Ok(None),
        }
    });
    match parsed {
        Ok(Some(expression)) => print(
            &expression,
            Scope {
                engine,
                types,
                typed: false,
                exact: false,
            },
        ),
        _ => loose(text, engine),
    }
}

/// An index's column list (`lower(email), id`), each item compared.
pub fn canonical_list(text: &str, engine: Engine, types: &Types) -> String {
    split_top_level(text)
        .iter()
        .map(|item| {
            let (expression, order) = ordering(item);
            format!("{}{order}", canonical(expression, engine, types))
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// An index item's expression and its order, as both sides compare it: ` desc` when descending, and where its NULLs
/// go only when that isn't the direction's own (last ascending, first descending). `(a - b) DESC NULLS FIRST` is
/// `(a - b)` and ` desc`.
fn ordering(item: &str) -> (&str, String) {
    let mut rest = item.trim();
    let mut strip = |word: &str| {
        let upper = rest.to_ascii_uppercase();
        let found = upper.ends_with(word) && upper[..upper.len() - word.len()].ends_with(char::is_whitespace);
        if found {
            rest = rest[..rest.len() - word.len()].trim_end();
        }
        found
    };
    let nulls = match (strip("FIRST"), strip("LAST")) {
        (true, _) => Some(true),
        (_, true) => Some(false),
        _ => None,
    };
    if nulls.is_some() {
        strip("NULLS");
    }
    let descending = strip("DESC");
    if !descending {
        strip("ASC");
    }
    (rest, order(descending, nulls))
}

/// An index column's order as both sides compare it: ` desc` when descending, and where its NULLs go only when that
/// isn't the direction's own (last ascending, first descending, where `nulls_first` is `None`).
pub fn order(descending: bool, nulls_first: Option<bool>) -> String {
    let nulls_first = nulls_first.unwrap_or(descending);
    let mut order = String::new();
    if descending {
        order.push_str(" desc");
    }
    if nulls_first != descending {
        order.push_str(if nulls_first { " nulls first" } else { " nulls last" });
    }
    order
}

/// An index column's order as the model records it (`DESC`, `desc nulls last`), compared ([`order`]).
pub fn written_order(written: &str) -> String {
    ordering(&format!("column {written}")).1
}

/// `text` split at its commas outside parentheses, brackets (`ARRAY[a, b]`) and quotes.
fn split_top_level(text: &str) -> Vec<&str> {
    let mut items = Vec::new();
    let (mut depth, mut quote, mut start) = (0usize, None::<char>, 0);
    for (at, c) in text.char_indices() {
        match (quote, c) {
            (Some(open), c) if c == open => quote = None,
            (Some(_), _) => {}
            (None, '\'' | '"') => quote = Some(c),
            (None, '(' | '[') => depth += 1,
            (None, ')' | ']') => depth = depth.saturating_sub(1),
            (None, ',') if depth == 0 => {
                items.push(text[start..at].trim());
                start = at + 1;
            }
            _ => {}
        }
    }
    items.push(text[start..].trim());
    items
}

/// The name `ident` stands for: in PostgreSQL, folded to lower case unless it's quoted (`"Flag"` and `flag` are two
/// columns); in SQLite, lower-cased, since its names are alike whatever their case.
fn folded(ident: &Ident, engine: Engine) -> String {
    match (engine, ident.quote_style) {
        (Engine::Postgres, Some(_)) => ident.value.clone(),
        _ => ident.value.to_lowercase(),
    }
}

/// A name ([`folded`]), always quoted, whether it's written quoted or not: so a column named `null` (`"null"`) is
/// never the keyword `NULL`, which SQLite treats apart (`CHECK ("null" > 0)` rejects -1, `CHECK (NULL > 0)` doesn't).
fn name(ident: &Ident, engine: Engine) -> String {
    format!("\"{}\"", folded(ident, engine).replace('"', "\"\""))
}

/// Each column's type, by its name as [`crate::facts::identifier`] compares it: the table an expression is on, so a cast of a column can be told apart
/// from the one PostgreSQL adds ([`coercion`]).
pub type Types = BTreeMap<String, String>;

/// Where an expression is printed: its engine, its table's columns, whether its kind of number counts, as an operand of
/// arithmetic does (`a::numeric / b` divides fractionally, `a / b` doesn't), and whether its exact type counts, as an
/// argument of a function that takes any type does ([`ANY_TYPE`]: `pg_typeof('1'::bigint)` isn't
/// `pg_typeof('1'::integer)`).
#[derive(Clone, Copy)]
struct Scope<'a> {
    engine: Engine,
    types: &'a Types,
    typed: bool,
    exact: bool,
}

impl Scope<'_> {
    /// The scope of a part: an operand of arithmetic where `typed`, and nothing else.
    fn within(self, typed: bool) -> Self {
        Scope {
            typed,
            exact: false,
            ..self
        }
    }

    /// The scope of an argument of a function that takes any type.
    fn exactly(self) -> Self {
        Scope {
            typed: true,
            exact: true,
            ..self
        }
    }
}

/// A type without its modifiers: `character varying(20)` is `character varying`, `timestamp(3) with time zone` is
/// `timestamp with time zone`.
fn plain(data_type: &str) -> String {
    let canonical = postgres_type(data_type);
    let unmodified = match (canonical.find('('), canonical.find(')')) {
        (Some(open), Some(close)) if open < close => format!("{} {}", &canonical[..open], &canonical[close + 1..]),
        _ => canonical,
    };
    unmodified.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Whether a value of type `from` keeps its value as a `to` (PostgreSQL's own coercions, to compare or call with it):
/// a string as `text`, an integer as `numeric`, a date as a timestamp. Arrays only as arrays, element by element.
fn widens(from: &str, to: &str, array: bool) -> bool {
    const STRINGS: [&str; 5] = ["text", "character varying", "character", "bpchar", "name"];
    const EXACT: [&str; 4] = ["smallint", "integer", "bigint", "numeric"];
    // Not `bigint`: a double holds 53 bits, so 2^53 + 1 would compare equal to 2^53.
    const FLOATING: [&str; 4] = ["smallint", "integer", "real", "double precision"];
    const TIMES: [&str; 2] = ["date", "timestamp without time zone"];
    if from.ends_with("[]") != array {
        return false;
    }
    let from = plain(from.trim_end_matches("[]"));
    let from = from.as_str();
    match to {
        "text" | "character varying" | "bpchar" => STRINGS.contains(&from),
        // A `name` holds 63 bytes: a cast to one truncates.
        "name" => from == "name",
        "numeric" => EXACT.contains(&from),
        "double precision" => FLOATING.contains(&from),
        "timestamp without time zone" => TIMES.contains(&from),
        "timestamp with time zone" => TIMES.contains(&from) || from == to,
        _ => false,
    }
}

/// The type of the column `expression` names, when it names one of its table's.
fn column_type(expression: &Expr, scope: Scope) -> Option<String> {
    let ident = match expression {
        Expr::Identifier(ident) => ident,
        Expr::CompoundIdentifier(parts) => parts.last()?,
        _ => return None,
    };
    scope
        .types
        .get(&folded(ident, scope.engine))
        .map(|data_type| postgres_type(data_type))
}

/// Whether a PostgreSQL cast of `operand` is a coercion PostgreSQL adds as it deparses, which is dropped: a cast of a
/// string (`'a'::text`, `'2020-01-01'::date`, how it writes a constant of a type), and where its type doesn't count
/// ([`Scope`]), a cast of a
/// number, of an array of constants, or of a column whose own type keeps its value as the target ([`widens`]):
/// `(status)::text` on a `varchar`, `(amount)::numeric` on an `integer`. A cast with modifiers (`::char(1)`,
/// `::numeric(5,2)`) can change the value, so it stays and is compared, as does any other cast (`value::integer`,
/// `(a)::numeric / b`, which [`arithmetic`] reads) and every cast in SQLite (`CAST('1' AS INTEGER)` is an integer).
fn coercion(operand: &Expr, data_type: &DataType, scope: Scope) -> bool {
    // `char` and `bit` alone are one long: a cast to one truncates.
    const SIZED: [&str; 3] = ["char", "character", "bit"];
    // The types PostgreSQL casts an operand to on its own, to compare or combine it.
    const IMPLICIT: [&str; 9] = [
        "text",
        "character varying",
        "bpchar",
        "name",
        "numeric",
        "double precision",
        "timestamp with time zone",
        "timestamp without time zone",
        "regclass",
    ];
    let written = data_type.to_string().to_lowercase();
    if scope.engine != Engine::Postgres || written.contains('(') || SIZED.contains(&written.as_str()) {
        return false;
    }
    let array = written.ends_with("[]");
    let element = written.trim_end_matches("[]");
    let target = if IMPLICIT.contains(&element) {
        element.to_owned()
    } else {
        postgres_type(element)
    };
    match operand {
        // Where the exact type counts, only the cast PostgreSQL gives a string of no type (`pg_typeof('x')`).
        Expr::Value(value) if matches!(value.value, Value::SingleQuotedString(_)) => !scope.exact || (target == "text" && !array),
        // A NULL is one of any type (`ELSE NULL::text`, which PostgreSQL gives a CASE without an ELSE).
        Expr::Value(value) if matches!(value.value, Value::Null) => !scope.exact,
        _ if scope.typed || !IMPLICIT.contains(&target.as_str()) => false,
        Expr::Value(value) => !array && matches!(&value.value, Value::Number(number, _) if exact(number, &target)),
        Expr::Array(items) => array && items.elem.iter().all(|item| matches!(bare(item, scope), Expr::Value(_))),
        _ => column_type(operand, scope).is_some_and(|from| widens(&from, &target, array)),
    }
}

/// The bits a `double precision` holds a whole number in exactly.
const DOUBLE_MANTISSA_BITS: u32 = 53;
/// The most digits after the point [`exact`] reads; a number with more is kept as written.
const MOST_FRACTION_DIGITS: usize = 50;

/// Whether the number written `number` keeps its value as a `target`: any as a `numeric`; as a `double precision`, one
/// a double holds exactly (`1.5`, `9007199254740992`, not `0.1` or `9007199254740993`).
fn exact(number: &str, target: &str) -> bool {
    match target {
        "numeric" => true,
        "double precision" => exact_double(number),
        _ => false,
    }
}

/// Whether a double holds `number` exactly: a decimal `n / 10^k` is `(n / 5^k) / 2^k`, exact when `5^k` divides `n`
/// and what's left, without its factors of two, fits the mantissa.
fn exact_double(number: &str) -> bool {
    if number.contains(['e', 'E']) {
        return false;
    }
    let (whole, fraction) = number.split_once('.').unwrap_or((number, ""));
    let fraction = fraction.trim_end_matches('0');
    let Ok(digits) = format!("{whole}{fraction}").parse::<u128>() else {
        return false;
    };
    if fraction.len() > MOST_FRACTION_DIGITS {
        return false;
    }
    let fives = 5u128.checked_pow(fraction.len() as u32);
    let Some(mut mantissa) = fives.filter(|fives| digits % fives == 0).map(|fives| digits / fives) else {
        return false;
    };
    while mantissa > 0 && mantissa % 2 == 0 {
        mantissa /= 2;
    }
    mantissa <= 1u128 << DOUBLE_MANTISSA_BITS
}

/// A number's kind, in the order PostgreSQL widens one to combine two (`integer + numeric` is `numeric`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Kind {
    Integer,
    Numeric,
    Real,
    Double,
}

impl Kind {
    fn of(data_type: &str) -> Option<Kind> {
        match plain(data_type).as_str() {
            "smallint" | "integer" | "bigint" => Some(Kind::Integer),
            "numeric" => Some(Kind::Numeric),
            "real" => Some(Kind::Real),
            "double precision" => Some(Kind::Double),
            _ => None,
        }
    }

    /// A number constant's: `1` is an integer, `1.5` and `1e3` numeric.
    fn written(number: &str) -> Kind {
        match number.contains(['.', 'e', 'E']) {
            true => Kind::Numeric,
            false => Kind::Integer,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Kind::Integer => "integer",
            Kind::Numeric => "numeric",
            Kind::Real => "real",
            Kind::Double => "double precision",
        }
    }

    /// The kind arithmetic on `self` and `other` is done in: the wider, and `double precision` for any two that aren't
    /// alike where either is floating (PostgreSQL prefers it: `real + integer` is a `double precision`).
    fn with(self, other: Kind) -> Kind {
        match (self, other) {
            (one, two) if one == two => one,
            (Kind::Real | Kind::Double, _) | (_, Kind::Real | Kind::Double) => Kind::Double,
            (one, two) => one.max(two),
        }
    }
}

/// The kind of number `expression` is, when its type is known: a number, a column of a number's type, a cast to one,
/// or arithmetic on two such.
fn kind(expression: &Expr, scope: Scope) -> Option<Kind> {
    // SQLite's declared types don't make a value a number (`'abc'` in an INTEGER column stays text), so it has none.
    if scope.engine != Engine::Postgres {
        return None;
    }
    match expression {
        Expr::Nested(inner) => kind(inner, scope),
        Expr::Cast { data_type, .. } => Kind::of(&data_type.to_string()),
        Expr::Value(value) => match &value.value {
            Value::Number(number, _) => Some(Kind::written(number)),
            _ => None,
        },
        Expr::UnaryOp {
            op: UnaryOperator::Minus | UnaryOperator::Plus,
            expr,
        } => kind(expr, scope),
        Expr::BinaryOp { left, op, right } if arithmetic(op) => Some(kind(left, scope)?.with(kind(right, scope)?)),
        _ => column_type(expression, scope).and_then(|data_type| Kind::of(&data_type)),
    }
}

fn comparison(op: &BinaryOperator) -> bool {
    use BinaryOperator::{Eq, Gt, GtEq, Lt, LtEq, NotEq};
    matches!(op, Eq | NotEq | Lt | LtEq | Gt | GtEq)
}

/// The kind of number two compared operands are compared in, when both are numbers and that's wider than an integer:
/// PostgreSQL casts each to it (`big > 1::double precision` is `(big)::double precision > (1)::double precision`).
fn compared(left: &Expr, right: &Expr, scope: Scope) -> Option<Kind> {
    let kind = kind(left, scope)?.with(kind(right, scope)?);
    (kind > Kind::Integer).then_some(kind)
}

/// `value [NOT] [I]LIKE pattern`, however it's written: PostgreSQL stores it as `~~` (`~~*`, `!~~`, `!~~*`) and an
/// ESCAPE as `like_escape(pattern, escape)`.
fn like(value: &Expr, pattern: &Expr, escape: Option<&Expr>, insensitive: bool, negated: bool, scope: Scope) -> String {
    let outside = scope.within(false);
    let op = match (insensitive, negated) {
        (false, false) => "like",
        (false, true) => "not like",
        (true, false) => "ilike",
        (true, true) => "not ilike",
    };
    let (written, escape) = (print(pattern, outside), escape.map(|escape| print(escape, outside)));
    let pattern = match (escape, scope.engine) {
        (Some(escape), Engine::Postgres) => format!("like_escape({written}, {escape})"),
        (Some(escape), Engine::Sqlite) => format!("{written} escape {escape}"),
        (None, _) => written,
    };
    binary(&print(value, outside), op, &pattern)
}

/// `left op right`, a comparison: in the kind of number it's done in ([`compared`]), or as each is.
fn compare(left: &Expr, op: &str, right: &Expr, scope: Scope) -> String {
    match compared(left, right, scope) {
        Some(kind) => binary(&as_kind(left, kind, scope), op, &as_kind(right, kind, scope)),
        None => binary(&print(left, scope.within(false)), op, &print(right, scope.within(false))),
    }
}

fn arithmetic(op: &BinaryOperator) -> bool {
    use BinaryOperator::{Divide, Minus, Modulo, Multiply, Plus};
    matches!(op, Plus | Minus | Multiply | Divide | Modulo)
}

/// Functions that take an argument of any type (`any`, `anyelement`), whose result depends on it: PostgreSQL never casts
/// their arguments, so a cast there is one written (`pg_typeof(status::text)` isn't `pg_typeof(status)`).
const ANY_TYPE: [&str; 13] = [
    "pg_typeof",
    "pg_column_size",
    "to_json",
    "to_jsonb",
    "format",
    "concat",
    "concat_ws",
    "num_nulls",
    "num_nonnulls",
    "json_build_array",
    "json_build_object",
    "jsonb_build_array",
    "jsonb_build_object",
];

/// An operand of arithmetic done in `kind` (`numeric`, say), written as that kind: a cast that only widens it to
/// `kind` and one PostgreSQL adds read alike, so `a::numeric / b` and its `(a)::numeric / (b)::numeric` are both
/// `cast(a as numeric) / cast(b as numeric)`, and still not `a / b`.
fn as_kind(operand: &Expr, kind: Kind, scope: Scope) -> String {
    let mut core = operand;
    loop {
        match core {
            Expr::Nested(inner) => core = inner,
            Expr::Cast { expr, data_type, .. }
                if !data_type.to_string().contains('(')
                    && Kind::of(&data_type.to_string()) == Some(kind)
                    && self::kind(expr, scope).is_some_and(|inner| inner < kind) =>
            {
                core = expr
            }
            _ => break,
        }
    }
    let printed = print(core, scope.within(true));
    match self::kind(core, scope) {
        Some(own) if own == kind => printed,
        _ => format!("cast({printed} as {})", kind.name()),
    }
}

/// Whether a PostgreSQL type is a number's, so a quoted number cast to it (`'-1'::integer`, which is how PostgreSQL
/// writes a negative one) is that number.
fn numeric(data_type: &str) -> bool {
    const NUMBERS: [&str; 6] = ["integer", "bigint", "smallint", "numeric", "real", "double precision"];
    let canonical = postgres_type(data_type);
    NUMBERS
        .iter()
        .any(|number| canonical == *number || canonical.starts_with(&format!("{number}(")))
}

/// A quoted number as the number it stands for: `'001'` is `1`, `'-1.50'` is `-1.50`; `None` for other text.
fn number(text: &str) -> Option<String> {
    text.parse::<f64>().ok()?;
    Some(match text.parse::<i128>() {
        Ok(integer) => integer.to_string(),
        Err(_) => text.trim().to_owned(),
    })
}

/// `expression` without the parentheses around it, or the coercions ([`coercion`]).
fn bare<'e>(expression: &'e Expr, scope: Scope) -> &'e Expr {
    match expression {
        Expr::Nested(inner) => bare(inner, scope),
        Expr::Cast { expr, data_type, .. } if coercion(bare(expr, scope), data_type, scope) => bare(expr, scope),
        other => other,
    }
}

fn binary(left: &str, op: &str, right: &str) -> String {
    format!("({left} {op} {right})")
}

fn print(expression: &Expr, scope: Scope) -> String {
    // Its parts are operands of arithmetic only where it says so.
    let outside = scope.within(false);
    match expression {
        Expr::Nested(inner) => print(inner, scope),
        // A quoted boolean cast to `boolean` is the boolean, as PostgreSQL stores it (`'t'::boolean` is `true`).
        Expr::Cast { expr, data_type, .. }
            if scope.engine == Engine::Postgres
                && plain(&data_type.to_string()) == "boolean"
                && quoted_boolean(bare(expr, scope)).is_some() =>
        {
            quoted_boolean(bare(expr, scope)).unwrap_or_default().to_string()
        }
        // A quoted number cast to a number's type is the number.
        Expr::Cast { expr, data_type, .. }
            if scope.engine == Engine::Postgres && numeric(&data_type.to_string()) && quoted_number(bare(expr, scope)).is_some() =>
        {
            let number = quoted_number(bare(expr, scope)).unwrap_or_default();
            let target = postgres_type(&data_type.to_string());
            // Its modifiers can change it (`numeric(5,2)` rounds); in arithmetic so can its kind (`'1'::numeric / 3`),
            // and where the exact type counts, its type (`pg_typeof('1'::bigint)`).
            let written = Kind::written(&number);
            let kept =
                target.contains('(') || (scope.typed && Kind::of(&target) != Some(written)) || (scope.exact && target != written.name());
            match kept {
                true => format!("cast({number} as {target})"),
                false => number,
            }
        }
        Expr::Cast { expr, data_type, .. } if coercion(bare(expr, scope), data_type, scope) => print(bare(expression, scope), scope),
        Expr::Cast { expr, data_type, .. } => {
            let data_type = match scope.engine {
                Engine::Postgres => postgres_type(&data_type.to_string()),
                Engine::Sqlite => data_type.to_string().to_lowercase(),
            };
            format!("cast({} as {data_type})", print(expr, outside))
        }
        Expr::Array(array) => {
            let items: Vec<String> = array.elem.iter().map(|item| print(item, outside)).collect();
            format!("array[{}]", items.join(", "))
        }
        Expr::Identifier(ident) => name(ident, scope.engine),
        Expr::CompoundIdentifier(parts) => parts.iter().map(|part| name(part, scope.engine)).collect::<Vec<_>>().join("."),
        Expr::Value(value) => literal(&value.value),
        Expr::BinaryOp { left, op, right } if arithmetic(op) => {
            let side = |operand: &Expr| match kind(expression, scope) {
                Some(kind) if kind > Kind::Integer => as_kind(operand, kind, scope),
                _ => print(operand, scope.within(true)),
            };
            binary(&side(left), &op.to_string().to_lowercase(), &side(right))
        }
        Expr::Like {
            negated,
            any: false,
            expr,
            pattern,
            escape_char,
        } => like(expr, pattern, escape_char.as_deref(), false, *negated, scope),
        Expr::ILike {
            negated,
            any: false,
            expr,
            pattern,
            escape_char,
        } => like(expr, pattern, escape_char.as_deref(), true, *negated, scope),
        // As PostgreSQL stores LIKE and ILIKE: `email ~~ '%@%'::text`.
        Expr::BinaryOp {
            left,
            op:
                op @ (BinaryOperator::PGLikeMatch
                | BinaryOperator::PGILikeMatch
                | BinaryOperator::PGNotLikeMatch
                | BinaryOperator::PGNotILikeMatch),
            right,
        } => {
            let insensitive = matches!(op, BinaryOperator::PGILikeMatch | BinaryOperator::PGNotILikeMatch);
            let negated = matches!(op, BinaryOperator::PGNotLikeMatch | BinaryOperator::PGNotILikeMatch);
            like(left, right, None, insensitive, negated, scope)
        }
        Expr::BinaryOp { left, op, right } if comparison(op) => compare(left, &op.to_string().to_lowercase(), right, scope),
        Expr::BinaryOp { left, op, right } => binary(&print(left, outside), &op.to_string().to_lowercase(), &print(right, outside)),
        Expr::UnaryOp {
            op: UnaryOperator::Minus,
            expr,
        } if matches!(bare(expr, scope), Expr::Value(_)) => {
            format!("-{}", print(expr, scope.within(true)))
        }
        Expr::UnaryOp { op, expr } => format!("({} {})", op.to_string().to_lowercase(), print(expr, scope.within(true))),
        Expr::IsNull(inner) => format!("({} is null)", print(inner, outside)),
        Expr::IsNotNull(inner) => format!("({} is not null)", print(inner, outside)),
        Expr::In {
            expr,
            target: InTarget::List(list),
            negated,
            ..
        } => in_list(expr, list, *negated, outside),
        Expr::AnyOp {
            left,
            compare_op: BinaryOperator::Eq,
            right,
            ..
        } => match bare(right, scope) {
            Expr::Array(array) => in_list(left, &array.elem, false, outside),
            _ => fallback(expression, scope.engine),
        },
        Expr::AllOp {
            left,
            compare_op: BinaryOperator::NotEq,
            right,
        } => match bare(right, scope) {
            Expr::Array(array) => in_list(left, &array.elem, true, outside),
            _ => fallback(expression, scope.engine),
        },
        // As PostgreSQL stores it; SQLite keeps it, and reads its value once (`tick() BETWEEN 0 AND 2` calls `tick()`
        // once, the two comparisons twice).
        Expr::Between { expr, negated, low, high } => match (scope.engine, negated) {
            (Engine::Sqlite, _) => {
                let not = if *negated { "not " } else { "" };
                let (value, low, high) = (print(expr, outside), print(low, outside), print(high, outside));
                format!("({value} {not}between {low} and {high})")
            }
            (Engine::Postgres, false) => binary(&compare(expr, ">=", low, scope), "and", &compare(expr, "<=", high, scope)),
            (Engine::Postgres, true) => binary(&compare(expr, "<", low, scope), "or", &compare(expr, ">", high, scope)),
        },
        // Without an ELSE, as PostgreSQL stores it: `ELSE NULL`.
        Expr::Case {
            operand,
            conditions,
            else_result,
            ..
        } => {
            let mut out = String::from("(case");
            if let Some(operand) = operand {
                out.push_str(&format!(" {}", print(operand, outside)));
            }
            for when in conditions {
                let (condition, result) = (print(&when.condition, outside), print(&when.result, outside));
                out.push_str(&format!(" when {condition} then {result}"));
            }
            let otherwise = else_result
                .as_deref()
                .map_or_else(|| "null".to_owned(), |result| print(result, outside));
            out.push_str(&format!(" else {otherwise} end)"));
            out
        }
        Expr::Function(function) => {
            let function_name = function
                .name
                .0
                .iter()
                .map(|part| {
                    part.as_ident()
                        .map_or_else(|| part.to_string().to_lowercase(), |ident| folded(ident, scope.engine))
                })
                .collect::<Vec<_>>()
                .join(".");
            match &function.args {
                FunctionArguments::None => function_name,
                FunctionArguments::List(list) => {
                    let arguments: Vec<String> = list
                        .args
                        .iter()
                        .map(|argument| match argument {
                            FunctionArg::Unnamed(FunctionArgExpr::Expr(inner)) => {
                                let any = ANY_TYPE.contains(&function_name.as_str());
                                print(inner, if any { scope.exactly() } else { outside })
                            }
                            other => loose(&other.to_string(), scope.engine),
                        })
                        .collect();
                    format!("{function_name}({})", arguments.join(", "))
                }
                FunctionArguments::Subquery(_) => fallback(expression, scope.engine),
            }
        }
        _ => fallback(expression, scope.engine),
    }
}

fn in_list(expression: &Expr, list: &[Expr], negated: bool, scope: Scope) -> String {
    let items: Vec<String> = list.iter().map(|item| print(item, scope)).collect();
    let not = if negated { "not " } else { "" };
    format!("({} {not}in ({}))", print(expression, scope), items.join(", "))
}

/// The boolean a quoted boolean stands for ([`boolean`]), when `expression` is one.
fn quoted_boolean(expression: &Expr) -> Option<bool> {
    match expression {
        Expr::Value(value) => match &value.value {
            Value::SingleQuotedString(text) => boolean(text),
            _ => None,
        },
        _ => None,
    }
}

/// The number a quoted number stands for, when `expression` is one.
fn quoted_number(expression: &Expr) -> Option<String> {
    match expression {
        Expr::Value(value) => match &value.value {
            Value::SingleQuotedString(text) => number(text),
            _ => None,
        },
        _ => None,
    }
}

/// A column's default as both sides compare it ([`canonical`]): in PostgreSQL, a quoted number the default of a column
/// of a number's type is the number, and a quoted boolean a `boolean`'s is the boolean, as it stores them
/// (`DEFAULT '001'` on an `integer` is `1`, `DEFAULT 't'` on a `boolean` is `true`). SQLite keeps the string.
pub fn canonical_default(text: &str, engine: Engine, data_type: &str) -> String {
    let unquoted = text.trim().strip_prefix('\'').and_then(|rest| rest.strip_suffix('\''));
    let postgres = engine == Engine::Postgres;
    match unquoted {
        Some(unquoted) if postgres && numeric(data_type) && number(unquoted).is_some() => number(unquoted).unwrap_or_default(),
        Some(unquoted) if postgres && plain(data_type) == "boolean" && boolean(unquoted).is_some() => {
            boolean(unquoted).unwrap_or_default().to_string()
        }
        _ => canonical(text, engine, &Types::new()),
    }
}

/// The boolean PostgreSQL reads a string as: `true`, `yes`, `on`, `1` and their unique prefixes (`t`, `y`), or the
/// same for false, whatever their case or the spaces around them; `None` for other text.
fn boolean(text: &str) -> Option<bool> {
    const TRUE: [&str; 2] = ["true", "yes"];
    const FALSE: [&str; 2] = ["false", "no"];
    let text = text.trim().to_lowercase();
    let prefix = |words: &[&str]| !text.is_empty() && words.iter().any(|word| word.starts_with(text.as_str()));
    match text.as_str() {
        "on" | "1" => Some(true),
        "of" | "off" | "0" => Some(false),
        _ if prefix(&TRUE) => Some(true),
        _ if prefix(&FALSE) => Some(false),
        _ => None,
    }
}

fn literal(value: &Value) -> String {
    match value {
        Value::Number(number, _) => number.to_string(),
        // A string stays one, whatever it holds: `'1'` is text; one a number's type casts is read in `print`.
        Value::SingleQuotedString(text) => format!("'{}'", text.replace('\'', "''")),
        Value::Boolean(flag) => flag.to_string(),
        Value::Null => "null".to_owned(),
        other => other.to_string(),
    }
}

/// An expression [`print`] doesn't take apart (`CASE`, say), as sqlparser writes it but for case outside strings and,
/// in PostgreSQL, quoted names (`"Flag"` isn't `flag`): its parentheses stay, since dropping them could make two that
/// group differently compare the same, and so does every string's spacing.
fn fallback(expression: &Expr, engine: Engine) -> String {
    let mut out = String::new();
    let mut quote = None::<char>;
    for c in expression.to_string().chars() {
        let opening = quote.is_none() && matches!(c, '\'' | '"');
        let kept = match quote {
            Some('\'') => true,
            Some(_) => engine == Engine::Postgres,
            None => opening,
        };
        match kept {
            true => out.push(c),
            false => out.extend(c.to_lowercase()),
        }
        if opening {
            quote = Some(c);
        } else if quote == Some(c) {
            quote = None;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The columns the expressions below are on.
    fn types() -> Types {
        [
            ("status", "character varying(20)"),
            ("code", "character(1)"),
            ("email", "character varying"),
            ("a", "integer"),
            ("b", "integer"),
            ("n", "integer"),
            ("price", "numeric(10,2)"),
        ]
        .into_iter()
        .map(|(name, data_type)| (name.to_owned(), data_type.to_owned()))
        .collect()
    }

    fn postgres(text: &str) -> String {
        canonical(text, Engine::Postgres, &types())
    }

    fn same(a: &str, b: &str) {
        assert_eq!(postgres(a), postgres(b), "{a} and {b}");
    }

    #[test]
    fn expressions_compare_across_how_postgresql_deparses_them() {
        same("((total_cents >= 0))", "total_cents >= 0");
        same("((a > 0) AND (b > 0))", "a > 0 AND b > 0");
        same(
            "((status)::text = ANY ((ARRAY['a'::character varying, 'b'::character varying])::text[]))",
            "status IN ('a', 'b')",
        );
        same("((n >= 1) AND (n <= 5))", "n BETWEEN 1 AND 5");
        same("'-1'::integer", "-1");
        same("'1.50'::numeric", "1.50");
        same("'It''s'::text", "'It''s'");
        same("CURRENT_TIMESTAMP", "current_timestamp");
        same("length((code)::character(1))", "length(code::char(1))");
        assert_eq!(
            canonical_list("ARRAY[a, b]", Engine::Postgres, &types()),
            canonical_list("(ARRAY[a, b])", Engine::Postgres, &types())
        );
    }

    #[test]
    fn grouping_and_strings_still_count() {
        assert_ne!(postgres("(a OR b) AND c"), postgres("a OR (b AND c)"));
        assert_ne!(postgres("a - (b - c)"), postgres("a - b - c"));
        assert_ne!(postgres("length(code::char(1))"), postgres("length(code::text)"));
        assert_ne!(postgres("length(code::char)"), postgres("length(code::text)"));
        assert_ne!(postgres("(value)::integer > 0"), postgres("value > 0"));
        same("((value)::integer > 0)", "value::integer > 0");
        same("((code)::text = 'a'::text)", "code = 'a'");
        assert_ne!(postgres("'1'::text"), postgres("1"));
        assert_eq!(canonical_default("'001'", Engine::Postgres, "integer"), postgres("1"));
        assert_ne!(canonical_default("'001'", Engine::Postgres, "text"), postgres("1"));
        assert_ne!(
            postgres("CASE WHEN (a OR b) AND c THEN 1 ELSE 0 END"),
            postgres("CASE WHEN a OR (b AND c) THEN 1 ELSE 0 END")
        );
        assert_ne!(
            postgres("CASE WHEN x > 0 THEN 'a  b' ELSE '' END"),
            postgres("CASE WHEN x > 0 THEN 'a b' ELSE '' END")
        );
        let sqlite = |text| canonical(text, Engine::Sqlite, &types());
        assert_ne!(sqlite("\"renamed\" > 0"), sqlite("'renamed' > 0"));
        assert_ne!(sqlite("typeof('1')"), sqlite("typeof(1)"));
        assert_ne!(sqlite("\"null\" > 0"), sqlite("NULL > 0"));
        assert_ne!(postgres("\"null\" > 0"), postgres("NULL > 0"));
        assert_eq!(postgres("\"amount\" > 0"), postgres("amount > 0"));
        assert_ne!(sqlite("typeof(CAST('1' AS INTEGER))"), sqlite("typeof('1')"));
    }

    #[test]
    fn an_index_s_items_compare_one_by_one_with_their_order() {
        let list = |text| canonical_list(text, Engine::Postgres, &types());
        assert_ne!(list("(a - (b - c)) DESC"), list("(a - b - c) DESC"));
        assert_eq!(list("lower(email) DESC"), list("lower((email)::text) DESC NULLS FIRST"));
        assert_ne!(list("lower(email) DESC"), list("lower(email) DESC NULLS LAST"));
        assert_eq!(list("lower(email)"), list("lower(email) ASC NULLS LAST"));
    }

    #[test]
    fn an_index_s_items_compare_one_by_one() {
        assert_eq!(
            canonical_list("lower((email)::text), id", Engine::Postgres, &types()),
            canonical_list("lower(email), id", Engine::Postgres, &types())
        );
    }

    #[test]
    fn a_cast_that_changes_arithmetic_counts() {
        assert_ne!(postgres("a::numeric / b > 0"), postgres("a / b > 0"));
        same("(((a)::numeric / (b)::numeric) > (0)::numeric)", "a::numeric / b > 0");
        same("((a / b) > 0)", "a / b > 0");
        same("((price * 1.5) > (a)::numeric)", "price * 1.5 > a");
        same("((a)::numeric * 1.5)", "a * 1.5");
        assert_ne!(postgres("a / 2::numeric"), postgres("a / 2"));
        assert_ne!(postgres("'1'::numeric / 3"), postgres("1 / 3"));
        same("'1'::numeric / 3", "1::numeric / 3");
        assert_ne!(postgres("(n)::text = '1'"), postgres("n = '1'"));
        assert_ne!(postgres("(price)::text = '1'"), postgres("price = '1'"));
    }

    #[test]
    fn a_number_cast_with_modifiers_keeps_them() {
        assert_ne!(postgres("'1.234'::numeric(5,2)"), postgres("'1.234'::numeric(5,3)"));
        assert_ne!(postgres("1.234::numeric(5,2)"), postgres("1.234::numeric(5,3)"));
        same("'1.234'::numeric(5,2)", "1.234::numeric(5,2)");
        assert_ne!(postgres("'1.234'::numeric(5,2)"), postgres("1.234"));
        same("'1.234'::numeric", "1.234");
    }

    #[test]
    fn what_review_found_reads_as_postgresql_does() {
        // A double holds 53 bits: 2^53 and 2^53 + 1 are equal as doubles, not as bigints.
        let wide = Types::from([("big".to_owned(), "bigint".to_owned()), ("other".to_owned(), "bigint".to_owned())]);
        let on = |text| canonical(text, Engine::Postgres, &wide);
        assert_ne!(on("big::double precision = other::double precision"), on("big = other"));
        same("(a)::double precision = 1.5::double precision", "a = 1.5::double precision");
        same("('-1'::integer)", "-1");
        assert_ne!(postgres("pg_typeof(status::text)"), postgres("pg_typeof(status)"));
        same("lower((status)::text)", "lower(status)");
        for (written, stored) in [
            ("'true'", "true"),
            ("'t'", "true"),
            ("' Yes '", "true"),
            ("'off'", "false"),
            ("'0'", "false"),
        ] {
            assert_eq!(
                canonical_default(written, Engine::Postgres, "boolean"),
                canonical_default(stored, Engine::Postgres, "boolean"),
                "{written}"
            );
        }
        assert_ne!(
            canonical_default("'true'", Engine::Sqlite, "boolean"),
            canonical_default("true", Engine::Sqlite, "boolean")
        );
        assert_ne!(
            canonical_default("'o'", Engine::Postgres, "boolean"),
            canonical_default("true", Engine::Postgres, "boolean")
        );
    }

    #[test]
    fn exact_types_floating_kinds_between_and_case_count() {
        // A function of any type sees the exact type: only the cast PostgreSQL gives an untyped string goes.
        assert_ne!(postgres("pg_typeof('x'::text)"), postgres("pg_typeof('x'::varchar)"));
        same("pg_typeof('x'::text)", "pg_typeof('x')");
        assert_ne!(postgres("pg_typeof('1'::bigint)"), postgres("pg_typeof('1'::integer)"));
        same("pg_typeof('1'::bigint)", "pg_typeof(1::bigint)");
        same("pg_typeof('-1'::integer)", "pg_typeof(-1)");
        // 16777217 is exact as a double, not as a real.
        assert_ne!(
            postgres("price::real + price::real"),
            postgres("price::double precision + price::double precision")
        );
        same("((a)::double precision * 1.5::double precision)", "a * 1.5::double precision");
        assert_eq!(
            canonical_default("'t'::boolean", Engine::Postgres, "boolean"),
            canonical_default("true", Engine::Postgres, "boolean")
        );
        // SQLite reads a BETWEEN's value once.
        let sqlite = |text| canonical(text, Engine::Sqlite, &types());
        assert_ne!(sqlite("tick() BETWEEN 0 AND 2"), sqlite("tick() >= 0 AND tick() <= 2"));
        same("tick() BETWEEN 0 AND 2", "tick() >= 0 AND tick() <= 2");
        same("((price >= (0)::numeric) AND (price <= (100)::numeric))", "price BETWEEN 0 AND 100");
        // PostgreSQL folds an unquoted name, never a quoted one; SQLite's are alike whatever their case.
        assert_ne!(postgres("\"Flag\" > 0"), postgres("flag > 0"));
        same("FLAG > 0", "flag > 0");
        assert_eq!(sqlite("\"Flag\" > 0"), sqlite("flag > 0"));
        assert_ne!(
            crate::facts::identifier("\"Users\"", Engine::Postgres),
            crate::facts::identifier("users", Engine::Postgres)
        );
        assert_eq!(
            crate::facts::identifier("\"Users\"", Engine::Sqlite),
            crate::facts::identifier("users", Engine::Sqlite)
        );
    }

    #[test]
    fn truncating_and_inexact_casts_quoted_names_and_compared_kinds_count() {
        let text = Types::from([("label".to_owned(), "text".to_owned()), ("big".to_owned(), "bigint".to_owned())]);
        let on = |text_| canonical(text_, Engine::Postgres, &text);
        // A `name` holds 63 bytes.
        assert_ne!(on("length(label::name)"), on("length(label)"));
        // 2^53 + 1 isn't a double.
        assert_ne!(
            postgres("9007199254740993::double precision = 9007199254740992"),
            postgres("9007199254740993 = 9007199254740992")
        );
        assert_ne!(postgres("0.1::double precision = price"), postgres("0.1 = price"));
        assert!(exact_double("9007199254740992") && exact_double("1.5") && !exact_double("0.1"));
        // PostgreSQL compares a bigint and a double as doubles, and writes both casts.
        assert_eq!(
            on("((big)::double precision > (1)::double precision)"),
            on("big > 1::double precision")
        );
        assert_ne!(on("big > 1::double precision"), on("big > 1"));
        // A quoted name keeps its case, in a call and where the expression isn't taken apart.
        assert_ne!(postgres("\"Adjust\"(a) > 0"), postgres("adjust(a) > 0"));
        same("ADJUST(a) > 0", "adjust(a) > 0");
        assert_ne!(
            postgres("CASE WHEN \"Flag\" > 0 THEN 1 ELSE 0 END"),
            postgres("CASE WHEN \"flag\" > 0 THEN 1 ELSE 0 END")
        );
        let sqlite = |text_| canonical(text_, Engine::Sqlite, &types());
        assert_eq!(
            sqlite("CASE WHEN \"Flag\" > 0 THEN 1 ELSE 0 END"),
            sqlite("CASE WHEN \"flag\" > 0 THEN 1 ELSE 0 END")
        );
        assert_ne!(postgres_type("\"Mood\""), postgres_type("mood"));
        assert_eq!(postgres_type("Mood"), postgres_type("mood"));
        assert_eq!(postgres_type("INT4"), "integer");
    }

    #[test]
    fn case_reads_as_postgresql_stores_it_and_sqlite_values_have_no_kind() {
        same(
            "CASE WHEN (a > 0) THEN 'positive'::text ELSE 'negative'::text END",
            "CASE WHEN a > 0 THEN 'positive' ELSE 'negative' END",
        );
        same("CASE WHEN (a > 0) THEN 1 ELSE NULL::integer END", "CASE WHEN a > 0 THEN 1 END");
        assert_ne!(
            postgres("CASE WHEN a > 0 THEN 'x' ELSE 'y' END"),
            postgres("CASE WHEN a > 0 THEN 'y' ELSE 'x' END")
        );
        // An INTEGER column can hold 'abc', which = compares as text and CAST(... AS NUMERIC) makes 0.
        let columns = Types::from([("a".to_owned(), "INTEGER".to_owned()), ("b".to_owned(), "NUMERIC".to_owned())]);
        let sqlite = |text| canonical(text, Engine::Sqlite, &columns);
        assert_ne!(sqlite("a = b"), sqlite("CAST(a AS NUMERIC) = b"));
        assert_ne!(sqlite("a / b"), sqlite("CAST(a AS NUMERIC) / b"));
    }

    #[test]
    fn like_reads_as_postgresql_stores_it() {
        same("((status)::text ~~ '%@%'::text)", "status LIKE '%@%'");
        same("((status)::text !~~* 'admin%'::text)", "status NOT ILIKE 'admin%'");
        same(
            "((status)::text ~~ like_escape('a#_%'::text, '#'::text))",
            "status LIKE 'a#_%' ESCAPE '#'",
        );
        assert_ne!(postgres("status LIKE 'a%'"), postgres("status ILIKE 'a%'"));
        assert_ne!(postgres("status LIKE 'a%'"), postgres("status NOT LIKE 'a%'"));
    }
}
