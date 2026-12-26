//! Reading a rules file into its model. Every expression is parsed once, with
//! its macros expanded and its calls instrumented for cost; functions are put
//! in dependency order, and a function may only call functions it doesn't
//! depend on, so evaluation always terminates. Every error names the line and
//! column it is about.

mod function;
mod model;
mod reader;
mod sections;
mod walk;

pub use model::{
    Check, Classify, ContextRule, Expression, Function, Groups, Location, Match, Metadata, NewStep, Param, Pass, Place, Reads, Rules,
    Source, Steps, Variable, diagnostic,
};
pub use walk::{calls, names};

use self::reader::Reader;
use crate::yaml::Document;
use cel::Env;
#[cfg(feature = "editing")]
use projections_engine::Diagnostic;
use projections_engine::Failure;
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

pub const FORMAT: &str = "projections.comparator";

/// Names reserved for the default comparator's identity passes.
pub const DEFAULT_PASSES: [&str; 2] = ["exact", "claims"];

const KINDS: [&str; 3] = ["remove", "restructure", "add"];
const COLLECTIONS: [&str; 2] = ["entities", "relationships"];

pub fn environment() -> Arc<Env> {
    let mut env = Env::stdlib();
    env.add_extension(cel::extensions::strings).unwrap();
    env.add_extension(cel::extensions::lists).unwrap();
    env.add_extension(cel::extensions::math).unwrap();
    Arc::new(env)
}

fn identifier(name: &str) -> bool {
    name.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_') && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// A value the rules file's format says is a CEL expression, as written,
/// whether or not it parses: what an editor highlights.
#[cfg(feature = "editing")]
pub struct Site {
    pub path: String,
    pub source: String,
}

/// A rules file read for an editor: the model, as much of it as reads, and
/// every CEL value in the file.
#[cfg(feature = "editing")]
pub struct Reading {
    pub rules: Rules,
    pub errors: Vec<Diagnostic>,
    pub sites: Vec<Site>,
}

/// One CEL expression outside a rules file, such as an extractor's hook, compiled as a rules file's are: parsed, its
/// macros expanded and its calls instrumented for cost. Its problems name `path`, where it is written.
pub fn expression(source: &str, path: &str, env: &Env) -> Result<Expression, Failure> {
    // A macro's expansion copies its subject per case, so nested ones grow exponentially: bound it before expanding.
    if let Ok(parsed) = env.parser().parse(source) {
        if comprehension_depth(&parsed) > MAX_COMPREHENSION_DEPTH {
            let message = format!("This expression nests more than {MAX_COMPREHENSION_DEPTH} `map`s, `filter`s or other comprehensions");
            return Err(vec![projections_engine::Diagnostic::new("invalid-rules", path, &message)]);
        }
        let expanded = expansion(&parsed);
        if too_large(expanded.peak) {
            let message =
                format!("This expression expands to more than {MAX_EXPANDED_NODES} nodes; simplify its nested `match`es or `template`s");
            return Err(vec![projections_engine::Diagnostic::new("invalid-rules", path, &message)]);
        }
        if too_deep(expanded.depth) {
            let message = format!(
                "This expression nests more than {MAX_EXPANDED_DEPTH} levels once its macros are expanded; split its long `cond`, `collect` or `match` into functions"
            );
            return Err(vec![projections_engine::Diagnostic::new("invalid-rules", path, &message)]);
        }
    }
    let document = Document {
        value: serde_json::Value::String(source.to_owned()),
        ..Default::default()
    };
    let mut reader = Reader {
        env,
        #[cfg(feature = "editing")]
        tolerant: false,
        #[cfg(feature = "editing")]
        sites: Vec::new(),
        source: Source { document: &document },
        text: Arc::from(source),
        errors: Vec::new(),
        warnings: Vec::new(),
        chains: 0,
        params: Vec::new(),
        coverage: None,
    };
    let expression = reader.compile(&document.value, path);
    match expression {
        Some(expression) if reader.errors.is_empty() => Ok(expression),
        _ => Err(reader.errors),
    }
}

/// The most nodes a single expression outside a rules file may expand to.
pub const MAX_EXPANDED_NODES: u64 = 100_000;

/// Whether an expression nested `depth` levels is past [`MAX_EXPANDED_DEPTH`].
fn too_deep(depth: u64) -> bool {
    depth > MAX_EXPANDED_DEPTH
}

/// Whether an expression of `size` nodes is past [`MAX_EXPANDED_NODES`].
fn too_large(size: u64) -> bool {
    size > MAX_EXPANDED_NODES
}

/// The most levels an expression outside a rules file may nest once its macros are expanded: the passes after
/// expansion recurse once per level, on the extractor's own stack.
pub const MAX_EXPANDED_DEPTH: u64 = 256;

/// What expanding an expression's macros builds, at most: the nodes of its result, the most it holds at once while
/// expanding (a macro's arguments are expanded before it, then copied or dropped), and how deeply its result nests.
#[derive(Clone, Copy, Default)]
struct Expansion {
    nodes: u64,
    peak: u64,
    depth: u64,
}

impl Expansion {
    /// A node of `nodes` nested `depth` deep, built from `children`.
    fn of(nodes: u64, depth: u64, children: &[Expansion]) -> Self {
        let held = children.iter().fold(0, |total: u64, child| total.saturating_add(child.nodes));
        let peak = children.iter().map(|child| child.peak).fold(nodes.max(held), u64::max);
        Expansion { nodes, peak, depth }
    }
}

/// How many placeholders a `template` text has: each `{` that doesn't open a literal `{{`.
fn placeholders(text: &str) -> u64 {
    let mut count = 0;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '{' && chars.next_if_eq(&'{').is_none() {
            count += 1;
        }
    }
    count
}

type Node = cel::common::ast::IdedExpr;

/// What expanding `expr`'s macros builds, each node sized once: a `match` copies its subject into a test per case and
/// a `cond` or `collect` chains its entries, each as deep as it has them; a `template` copies its fields' values into
/// its placeholders, its map discarded.
fn expansion(expr: &Node) -> Expansion {
    Sizer::default().size(expr)
}

/// Sizes an expression's expansion, each node once however many macros around it look at it, so the estimate stays
/// linear in the expression. Nodes are known by their address in the one tree it sizes.
#[derive(Default)]
struct Sizer<'a> {
    sized: HashMap<*const Node, Expansion>,
    written: HashMap<*const Node, &'a Node>,
    #[cfg(test)]
    measured: usize,
}

impl<'a> Sizer<'a> {
    fn size(&mut self, expr: &'a Node) -> Expansion {
        if let Some(found) = self.sized.get(&std::ptr::from_ref(expr)) {
            return *found;
        }
        let found = self.measure(expr);
        self.sized.insert(std::ptr::from_ref(expr), found);
        found
    }

    fn measure(&mut self, expr: &'a Node) -> Expansion {
        use cel::common::ast::Expr;
        #[cfg(test)]
        {
            self.measured += 1;
        }
        if let Expr::Call(call) = &expr.expr
            && call.target.is_none()
            && call.func_name == "template"
        {
            return self.template(call);
        }
        let children: Vec<Expansion> = crate::children::children(expr).map(|child| self.size(child)).collect();
        let deepest = children.iter().map(|child| child.depth).max().unwrap_or(0);
        let total = children.iter().fold(0, |sum: u64, child| sum.saturating_add(child.nodes));
        let plain = || Expansion::of(total.saturating_add(1), deepest + 1, &children);
        let Expr::Call(call) = &expr.expr else {
            return plain();
        };
        match call.func_name.as_str() {
            _ if call.target.is_some() => plain(),
            "match" if call.args.len() == 3 => {
                let cases = self.entries(call, 1);
                let nodes = cases
                    .max(1)
                    .saturating_mul(children[0].nodes.saturating_add(2))
                    .saturating_add(total);
                Expansion::of(nodes, deepest.saturating_add(cases).saturating_add(2), &children)
            }
            // `cond({c: v, …}, d)` is `c ? v : …`, a conditional per entry around the default; `collect({c: v, …})` is
            // `(c ? [v] : []) + …`, a conditional, a list and an empty list per entry, joined by `+`. Their map is dropped.
            "cond" => {
                let chained = self.entries(call, 0);
                let depth = deepest.saturating_add(chained).saturating_add(2);
                Expansion::of(total.saturating_add(chained), depth, &children)
            }
            "collect" => {
                let chained = self.entries(call, 0);
                let depth = deepest.saturating_add(chained.saturating_mul(2)).saturating_add(2);
                Expansion::of(total.saturating_add(chained.saturating_mul(4)), depth, &children)
            }
            _ => plain(),
        }
    }

    /// How many entries the map a macro's argument `at` gives it has, or none if it gives no map.
    fn entries(&mut self, call: &'a cel::common::ast::CallExpr, at: usize) -> u64 {
        match call.args.get(at).map(|arg| &self.written(arg).expr) {
            Some(cel::common::ast::Expr::Map(map)) => map.entries.len() as u64,
            _ => 0,
        }
    }

    /// What a macro's argument is once the macros inside it expand, which happens first: a `cond` or `match` of no
    /// cases is its default, so `cond({}, {…})` gives the macro around it a map to expand, and `cond({}, '…')` a
    /// template text.
    fn written(&mut self, expr: &'a Node) -> &'a Node {
        if let Some(found) = self.written.get(&std::ptr::from_ref(expr)) {
            return found;
        }
        let found = self.unwrap(expr);
        self.written.insert(std::ptr::from_ref(expr), found);
        found
    }

    fn unwrap(&mut self, expr: &'a Node) -> &'a Node {
        use cel::common::ast::Expr;
        let Expr::Call(call) = &expr.expr else {
            return expr;
        };
        let (cases, default) = match (call.func_name.as_str(), call.args.as_slice()) {
            _ if call.target.is_some() => return expr,
            ("cond", [cases, default]) | ("match", [_, cases, default]) => (cases, default),
            _ => return expr,
        };
        match &self.written(cases).expr {
            Expr::Map(map) if map.entries.is_empty() => self.written(default),
            _ => expr,
        }
    }

    /// What expanding a `template` call builds: its arguments, each expanded (and held) once, and a copy of a field's
    /// value for each placeholder, its map of fields discarded.
    fn template(&mut self, call: &'a cel::common::ast::CallExpr) -> Expansion {
        use cel::common::ast::{EntryExpr, Expr, LiteralValue};
        let mut parts = Vec::new();
        // Without a map, a placeholder is the parameter or `variables.<name>` it names: two nodes at most.
        let mut largest = if matches!(call.args.get(1).map(|arg| &self.written(arg).expr), Some(Expr::Map(_))) {
            0
        } else {
            2
        };
        for arg in &call.args {
            // A map of fields, as written or as a macro leaves it, has each value copied per placeholder.
            if let Expr::Map(map) = &self.written(arg).expr {
                for entry in &map.entries {
                    if let EntryExpr::MapEntry(entry) = &entry.expr {
                        largest = largest.max(self.size(&entry.value).nodes);
                    }
                }
            }
            parts.push(self.size(arg));
        }
        let copies = match call.args.first().map(|arg| &self.written(arg).expr) {
            Some(Expr::Literal(LiteralValue::String(text))) => placeholders(text.inner()),
            _ => 0,
        };
        let deepest = parts.iter().map(|part| part.depth).max().unwrap_or(0);
        Expansion::of(copies.saturating_mul(largest).saturating_add(3), deepest.saturating_add(3), &parts)
    }
}

/// The most comprehensions (`map`, `filter`, `all`, `exists`…) an expression outside a rules file may nest: the checker
/// reads each one's body several times, so its work grows with the nesting's power.
pub const MAX_COMPREHENSION_DEPTH: usize = 6;

/// How deeply `expr` nests comprehensions.
fn comprehension_depth(expr: &cel::common::ast::IdedExpr) -> usize {
    let own = usize::from(matches!(expr.expr, cel::common::ast::Expr::Comprehension(_)));
    own + crate::children::children(expr).map(comprehension_depth).max().unwrap_or(0)
}

impl Rules {
    pub fn parse(document: &Document, env: &Env) -> Result<Self, Failure> {
        let (rules, reader) = Rules::read_with(document, env, false, false);
        if reader.errors.is_empty() { Ok(rules) } else { Err(reader.errors) }
    }

    /// Reads rules with coverage probes in every expression, and the
    /// inventory of what they count in [`Rules::coverage`].
    pub fn parse_for_coverage(document: &Document, env: &Env) -> Result<Self, Failure> {
        let (rules, reader) = Rules::read_with(document, env, false, true);
        if reader.errors.is_empty() { Ok(rules) } else { Err(reader.errors) }
    }

    /// Reads a rules file for an editor, keeping what reads despite errors
    /// when `tolerant`, and every CEL value.
    #[cfg(feature = "editing")]
    pub fn read(document: &Document, env: &Env, tolerant: bool) -> Reading {
        let (rules, reader) = Rules::read_with(document, env, tolerant, false);
        Reading {
            rules,
            errors: reader.errors,
            sites: reader.sites,
        }
    }

    fn read_with<'a>(document: &'a Document, env: &'a Env, tolerant: bool, coverage: bool) -> (Rules, Reader<'a>) {
        #[cfg(not(feature = "editing"))]
        let _ = tolerant;
        let mut reader = Reader {
            env,
            #[cfg(feature = "editing")]
            tolerant,
            #[cfg(feature = "editing")]
            sites: Vec::new(),
            source: Source { document },
            text: Arc::from(document.source.as_str()),
            errors: Vec::new(),
            warnings: Vec::new(),
            chains: 0,
            params: Vec::new(),
            coverage: coverage.then(|| crate::coverage::Builder::new(&document.source)),
        };
        let value = &document.value;
        let mut rules = reader.read(value);
        let mut uses = BTreeSet::new();
        for expression in rules.expressions() {
            names(&expression.parsed, &mut uses);
        }
        rules.uses = uses;
        // A function's parameters are its own, not the inputs of the same
        // names. Each function follows those it calls, so what they read of
        // their parameters is known when it calls them.
        let mut reads = Reads::None;
        let mut functions = walk::ParamReads::new();
        for function in &rules.functions {
            let params: Vec<&str> = function.params.iter().map(|param| param.name.as_str()).collect();
            let mut locals = Reads::None;
            for expression in function.expressions() {
                walk::reads(&expression.parsed, &params, &functions, &mut reads, &mut locals);
            }
            functions.insert(function.name.clone(), params.iter().map(|param| locals.field(param)).collect());
        }
        for expression in rules.section_expressions() {
            walk::reads(&expression.parsed, &[], &functions, &mut reads, &mut Reads::None);
        }
        rules.reads = reads;
        rules.warnings = std::mem::take(&mut reader.warnings);
        rules.chains = reader.chains;
        rules.coverage = reader.coverage.take().map(crate::coverage::Builder::finish);
        (rules, reader)
    }
}

#[cfg(test)]
mod tests {
    use super::{MAX_EXPANDED_DEPTH, MAX_EXPANDED_NODES, Reads, Rules, too_deep, too_large};

    #[test]
    fn rules_read_only_the_fields_of_an_input_their_expressions_reach() {
        let document = crate::yaml::parse(
            r#"
format: projections.comparator
version: 0
functions:
  ecosystem:
    params: [extraction]
    body: "extraction.?metadata.?ecosystem.orValue('')"
  known:
    params: [side, id]
    body: "id in lookup[side].entities"
  first:
    params: [before]
    body: "before[0]"
  ignores:
    params: [value]
    body: "true"
metadata:
  values:
    ecosystem: "ecosystem(before)"
    known: "known('after', 'x')"
    first: "first([1])"
    items: "has(after.schema) ? size(after.entities) : 0"
    ignored: "ignores(after.metadata.files)"
"#,
        )
        .unwrap();
        let rules = Rules::parse(&document, &super::environment()).unwrap();
        let read = |name: &str| format!("{:?}", rules.reads.field(name));
        // Through a function, as its parameter's fields; a parameter named `before` is its own.
        assert_eq!(read("before"), r#"Fields({"metadata": Fields({"ecosystem": All})})"#);
        // `has` reads a field, and a library function all of what it is given. An argument is evaluated even when
        // its function doesn't read it.
        assert_eq!(
            read("after"),
            r#"Fields({"entities": All, "metadata": Fields({"files": All}), "schema": All})"#
        );
        // A computed index reads any field.
        assert_eq!(read("lookup"), r#"Fields({"*": Fields({"entities": All})})"#);
        assert_eq!(rules.reads.field("lookup").field("before").field("relationships"), Reads::None);
    }

    #[test]
    fn an_operator_reads_its_operands_not_a_field_named_by_one() {
        // `_==_` is a global call of two arguments, as an index is, but `'graph'` names no field of `before.schema`.
        let text = "format: projections.comparator\nversion: 0\nmetadata:\n  values:\n    graph: \"before.schema == 'graph'\"\n";
        let rules = Rules::parse(&crate::yaml::parse(text).unwrap(), &super::environment()).unwrap();
        assert_eq!(format!("{:?}", rules.reads.field("before")), r#"Fields({"schema": All})"#);
    }

    #[test]
    fn reads_through_branching_functions_stay_bounded() {
        // Each function passes two fields of its parameter to the one before: 2^40 paths, unbounded.
        let mut functions = String::from("  f0:\n    params: [x]\n    body: has(x.leaf)\n");
        for level in 1..40 {
            let previous = level - 1;
            functions += &format!("  f{level}:\n    params: [x]\n    body: f{previous}(x.a) && f{previous}(x.b)\n");
        }
        let text =
            format!("format: projections.comparator\nversion: 0\nfunctions:\n{functions}metadata:\n  values:\n    deep: f39(before)\n");
        let rules = Rules::parse(&crate::yaml::parse(&text).unwrap(), &super::environment()).unwrap();
        assert_eq!(rules.reads.field("before"), Reads::All);
    }

    #[test]
    fn only_a_match_or_a_template_is_sized_by_its_copies() {
        let expanded = |source: &str| super::expansion(&super::environment().parser().parse(source).unwrap());
        let size = |source: &str| expanded(source).peak;
        let depth = |source: &str| expanded(source).depth;
        // A conditional has three arguments, as a `match` does, and none is copied: its four nodes.
        assert_eq!(size("true ? 1 : 2"), 4);
        // A `match` copies its subject (one node) into a test per case (two nodes each, with the test).
        assert_eq!(size("match(x, {'a': 1, 'b': 2}, 0)"), 2 * (1 + 2) + 5 + 1 + 1);
        // A method, or a `match` without its three arguments, isn't a macro.
        assert_eq!(size("x.cond({'a': 1}, 0)"), 6);
        assert_eq!(size("x.match(y, {'a': 1}, 0)"), 7);
        assert_eq!(size("match(x, {'a': 1})"), 5);
        // A `cond` is a conditional per entry around its default (7 nodes here); a `collect` a conditional, a list and an
        // empty list per entry, joined by `+` (11). The estimate also counts the map each drops, as an upper bound.
        assert_eq!(size("cond({true: 1, false: 2}, 0)"), 7 + 1);
        assert_eq!(size("collect({true: 1, false: 2})"), 11 + 2);
        // A template without a map copies a two-node name per placeholder.
        assert_eq!(size("template('{a}{b}')"), 2 * 2 + 3);
        assert_eq!(depth("1"), 1);
        assert_eq!(depth("[[1]]"), 3);
    }

    #[test]
    fn a_map_or_text_another_macro_leaves_is_sized_as_if_written_there() {
        let expanded = |source: &str| super::expansion(&super::environment().parser().parse(source).unwrap());
        let cases = (0..300).map(|key| format!("{key}: {key}")).collect::<Vec<_>>().join(", ");
        let text = "{a}".repeat(200);
        let value = format!("[{}]", vec!["0"; 1000].join(", "));
        // A `cond` or `match` of no cases is its default, however it's nested.
        let leave = |inner: &str| {
            [
                format!("cond({{}}, {inner})"),
                format!("match(1, {{}}, {inner})"),
                format!("cond(cond({{}}, {{}}), {inner})"),
            ]
        };
        for wrapped in leave(&format!("{{{cases}}}")) {
            for outer in [
                format!("match(1, {wrapped}, 0)"),
                format!("cond({wrapped}, 0)"),
                format!("collect({wrapped})"),
            ] {
                assert!(expanded(&outer).depth > MAX_EXPANDED_DEPTH, "{outer}");
            }
        }
        for wrapped in leave(&format!("'{text}'")) {
            let outer = format!("template({wrapped}, {{'a': {value}}})");
            assert!(too_large(expanded(&outer).peak), "{outer}");
        }
        for wrapped in leave(&format!("{{'a': {value}}}")) {
            let outer = format!("template('{text}', {wrapped})");
            assert!(too_large(expanded(&outer).peak), "{outer}");
        }
        // A `cond` with cases is a conditional, not the map or text it may give, and a method `cond` is no macro.
        let kept = format!("match(1, cond({{true: {{}}}}, {{{cases}}}), 0)");
        assert!(!too_deep(expanded(&kept).depth), "{kept}");
        let kept = format!("match(1, x.cond({{}}, {{{cases}}}), 0)");
        assert!(!too_deep(expanded(&kept).depth), "{kept}");
        let kept = format!("template(cond({{true: 'x'}}, '{text}'), {{'a': {value}}})");
        assert!(!too_large(expanded(&kept).peak), "{kept}");
    }

    #[test]
    fn each_node_is_measured_once_however_many_macros_look_at_it() {
        fn nodes(expr: &super::Node) -> usize {
            1 + crate::children::children(expr).map(nodes).sum::<usize>()
        }
        // Each level's field value is both a field's value and inside the map a `cond` leaves: sized twice, this
        // nesting would be measured 2^20 times.
        let source = (0..20).fold("'x'".to_owned(), |inner, _| {
            format!("template('{{a}}', cond({{}}, {{'a': {inner}}}))")
        });
        let parsed = super::environment().parser().parse(&source).unwrap();
        let mut sizer = super::Sizer::default();
        sizer.size(&parsed);
        assert_eq!(sizer.measured, nodes(&parsed));
    }

    #[test]
    fn an_expression_whose_macros_hide_their_cases_in_others_is_refused() {
        let env = super::environment();
        let cases = (0..300).map(|key| format!("{key}: {key}")).collect::<Vec<_>>().join(", ");
        let deep = super::expression(&format!("match('x', cond({{}}, {{{cases}}}), 0)"), "hook", &env)
            .err()
            .unwrap();
        assert!(
            deep[0].message.contains("levels once its macros are expanded"),
            "{}",
            deep[0].message
        );
        let text = "{a}".repeat(200);
        let value = format!("[{}]", vec!["0"; 1000].join(", "));
        let large = super::expression(&format!("template(cond({{}}, '{text}'), {{'a': {value}}})"), "hook", &env)
            .err()
            .unwrap();
        assert!(large[0].message.contains("expands to more than"), "{}", large[0].message);
    }

    #[test]
    fn the_expansion_bound_admits_exactly_its_maximum() {
        assert!(!too_deep(MAX_EXPANDED_DEPTH));
        assert!(too_deep(MAX_EXPANDED_DEPTH + 1));
        assert!(!too_large(MAX_EXPANDED_NODES));
        assert!(too_large(MAX_EXPANDED_NODES + 1));
    }
}
