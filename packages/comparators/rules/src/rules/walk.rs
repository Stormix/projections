use super::Reads;
use crate::children::children;
use cel::common::ast::LiteralValue;
use cel::common::ast::{Expr, IdedExpr, operators};
use std::collections::{BTreeSet, HashMap};

/// The identifiers and function names an expression mentions.
pub fn names(expr: &IdedExpr, out: &mut BTreeSet<String>) {
    match &expr.expr {
        Expr::Ident(name) => {
            out.insert(name.clone());
        }
        Expr::Call(call) => {
            out.insert(call.func_name.clone());
        }
        _ => {}
    }
    children(expr).for_each(|child| names(child, out));
}

/// What each author function reads of its parameters, in order.
pub type ParamReads = HashMap<String, Vec<Reads>>;

/// Records what an expression reads of the variables it sees, by field path.
///
/// A path from an identifier through fields and indexes
/// (`lookup.before.entities[id]`, `lookup[side].entities`, `has(before.schema)`,
/// `before.?metadata`) reads the value at that path; a computed index reads
/// [`Reads::ANY`] field. A path passed to an author function is read as the
/// function reads that parameter (`functions`, from its own body), and all of
/// it when the function doesn't read it, since it is evaluated all the same. Any other
/// use of an identifier, such as an argument to a library function or a
/// comprehension's range, reads all of it.
///
/// Identifiers in `params` are the function's own parameters: their reads go
/// to `locals`, and every other identifier's to `globals`. Comprehension
/// variables are counted as the variables of the same names, and a record of
/// more than [`Reads::MAX_FIELDS`] fields reads everything, which only ever
/// reads more than is read.
pub fn reads(expr: &IdedExpr, params: &[&str], functions: &ParamReads, globals: &mut Reads, locals: &mut Reads) {
    read_as(expr, &Reads::All, params, functions, globals, locals);
}

/// [`reads`], with a path read as `how`.
fn read_as(expr: &IdedExpr, how: &Reads, params: &[&str], functions: &ParamReads, globals: &mut Reads, locals: &mut Reads) {
    if let Some(Path { name, fields, keys }) = path(expr) {
        let mut at = vec![name];
        at.extend(fields.iter().rev());
        let out = if params.contains(&name) { &mut *locals } else { &mut *globals };
        out.read(&at, how);
        out.bound();
        for key in keys {
            read_as(key, &Reads::All, params, functions, globals, locals);
        }
        return;
    }
    if let Expr::Call(call) = &expr.expr
        && call.target.is_none()
        && let Some(taken) = functions.get(&call.func_name)
        && taken.len() == call.args.len()
    {
        for (arg, how) in call.args.iter().zip(taken) {
            // An argument is evaluated even when the function doesn't read it, so its path must lead somewhere.
            let how = if how.any() { how } else { &Reads::All };
            read_as(arg, how, params, functions, globals, locals);
        }
        return;
    }
    children(expr).for_each(|child| read_as(child, &Reads::All, params, functions, globals, locals));
}

/// A path from an identifier: its fields from the outermost in, and the
/// expressions of its computed indexes.
struct Path<'a> {
    name: &'a str,
    fields: Vec<&'a str>,
    keys: Vec<&'a IdedExpr>,
}

/// `expr` as a path from an identifier, if it is one.
fn path(expr: &IdedExpr) -> Option<Path<'_>> {
    let mut fields = Vec::new();
    let mut keys = Vec::new();
    let mut node = expr;
    loop {
        match &node.expr {
            Expr::Ident(name) => return Some(Path { name, fields, keys }),
            Expr::Select(select) => {
                fields.push(select.field.as_str());
                node = &select.operand;
            }
            Expr::Call(call)
                if call.target.is_none()
                    && call.args.len() == 2
                    && [operators::INDEX, operators::OPT_INDEX, operators::OPT_SELECT].contains(&call.func_name.as_str()) =>
            {
                match &call.args[1].expr {
                    Expr::Literal(LiteralValue::String(field)) => fields.push(field.inner()),
                    _ => {
                        fields.push(Reads::ANY);
                        keys.push(&call.args[1]);
                    }
                }
                node = &call.args[0];
            }
            _ => return None,
        }
    }
}

/// The author functions an expression calls, by name: global calls only, since
/// `graph.entity(…)` is a library function, not an author `entity`.
pub fn calls(expr: &IdedExpr, out: &mut BTreeSet<String>) {
    if let Expr::Call(call) = &expr.expr
        && call.target.is_none()
    {
        out.insert(call.func_name.clone());
    }
    children(expr).for_each(|child| calls(child, out));
}
