//! Paths built from static values, read without running anything: a string enum member (`ApiPath.Rest`), a `const`
//! string, and a template literal made only of those, followed through the repository's own modules (relative imports,
//! and its tsconfig's `paths` and `baseUrl`) at most [`crate::constants::MAX_REFERENCES`] references deep. Anything
//! else (a call, a concatenation, an object's property, a numeric enum member, a package's export) stays computed.

mod jsonc;
mod modules;
mod scope;

use crate::constants::{MAX_REFERENCES, MAX_VALUE_CHARS};
use crate::controllers::Paths;
use crate::lexer::{Kind, Token, template, tokenize};
use crate::scan::{Scanned, scan};
use crate::syntax::{Expr, expression};
use crate::{Routing, SourceFile};
use anyhow::Result;
use modules::Mapping;
use projections_extractor_sdk::Context;
use std::collections::{BTreeMap, BTreeSet};
use std::ops::Deref;
use std::rc::Rc;

/// A module's declarations: a file the files stage read, or one read here because a value is in it.
#[derive(Clone)]
enum Module<'r> {
    Read(&'r Scanned),
    Imported(Rc<Scanned>),
}

impl Deref for Module<'_> {
    type Target = Scanned;

    fn deref(&self) -> &Scanned {
        match self {
            Module::Read(scanned) => scanned,
            Module::Imported(scanned) => scanned,
        }
    }
}

/// The lookups a value's reading is in the middle of or has made, each a module and what it looks up there: none is
/// made twice, so circular references end, and so does a module re-exported along several paths.
type Seen = BTreeSet<(String, String)>;

/// Reads the static values the repository's modules declare.
pub struct Values<'r> {
    cx: &'r Context,
    /// The revision's files, to resolve module specifiers among.
    listed: BTreeSet<&'r str>,
    read: BTreeMap<&'r str, &'r Scanned>,
    imported: BTreeMap<String, Option<Rc<Scanned>>>,
    /// The mapping of the tsconfig nearest each directory.
    mappings: BTreeMap<String, Option<Rc<Mapping>>>,
    /// Each tsconfig read, with the `extends` budget it was read with.
    tsconfigs: BTreeMap<String, (usize, Option<Mapping>)>,
    /// The values found, by module and lookup (an enum member's sibling included), as a module's value never depends on
    /// where it is read from: each with how many references deeper than its own lookup reading it went.
    known: BTreeMap<(String, String), (String, usize)>,
    /// The deepest reference the lookups being made have gone to.
    deepest: usize,
}

impl<'r> Values<'r> {
    /// A reader of the values in the revision `cx` examines, reusing what the scan stage found in `files`.
    pub fn new(cx: &'r Context, files: &'r [SourceFile]) -> Result<Self> {
        Ok(Values {
            cx,
            listed: cx.files()?.iter().map(String::as_str).collect(),
            read: files.iter().map(|file| (file.path.as_str(), &file.scanned)).collect(),
            imported: BTreeMap::new(),
            mappings: BTreeMap::new(),
            tsconfigs: BTreeMap::new(),
            known: BTreeMap::new(),
            deepest: 0,
        })
    }

    /// The paths a path argument as written in `file` gives (`ApiPath.Rest`, `` `${PREFIX}/orders` ``,
    /// `['a', PREFIX]`), when every one is built from static values.
    pub fn paths(&mut self, file: &str, text: &str) -> Option<Vec<String>> {
        let tokens = tokenize(text).ok()?;
        match expression(&tokens) {
            Expr::Array(items) if items.is_empty() => Some(vec![String::new()]),
            Expr::Array(items) => items.iter().map(|item| self.value(file, &item.written())).collect(),
            other => Some(vec![self.value(file, &other.written())?]),
        }
    }

    /// The string the expression `text`, as written in `file`, is, when it is built from static values.
    pub fn value(&mut self, file: &str, text: &str) -> Option<String> {
        self.evaluate(file, text, None, 0, &Seen::new())
    }

    /// The string `text` is in `file`, inside the enum `within` when it is a member's initializer (whose siblings it
    /// may name), `depth` references in.
    fn evaluate(&mut self, file: &str, text: &str, within: Option<&str>, depth: usize, seen: &Seen) -> Option<String> {
        let tokens = tokenize(text).ok()?;
        match without_assertion(&tokens) {
            [one] if one.kind == Kind::Str => one.value.clone(),
            [one] if one.kind == Kind::Template && one.value.is_some() => one.value.clone(),
            [one] if one.kind == Kind::Template => {
                let parts = template(&one.text)?;
                let mut value = parts.texts.first()?.clone();
                for (substitution, text) in parts.substitutions.iter().zip(&parts.texts[1..]) {
                    let part = self.evaluate(file, substitution, within, depth + 1, seen)?;
                    if value.len() + part.len() + text.len() > MAX_VALUE_CHARS {
                        return None;
                    }
                    value.push_str(&part);
                    value.push_str(text);
                }
                Some(value)
            }
            tokens => self.named(file, &names(tokens)?, within, depth, seen),
        }
    }

    /// The value of the name or member `names` (`PREFIX`, `ApiPath.Rest`, `paths.ApiPath.Rest`) in `file`. A value found
    /// before is reused `depth` references in where the references reading it took stay within
    /// [`crate::constants::MAX_REFERENCES`], so each is read once however often it's repeated; deeper in, it's read
    /// again, as some of those references may have been to modules that didn't have it.
    fn named(&mut self, file: &str, names: &[String], within: Option<&str>, depth: usize, seen: &Seen) -> Option<String> {
        let key = (file.to_owned(), lookup(names, within));
        if let Some((value, height)) = self.known.get(&key)
            && depth + height <= MAX_REFERENCES
        {
            self.deepest = self.deepest.max(depth + height);
            return Some(value.clone());
        }
        let outer = std::mem::replace(&mut self.deepest, depth);
        let value = self.local(file, names, within, depth, &mut seen.clone());
        let height = self.deepest - depth;
        self.deepest = self.deepest.max(outer);
        if let Some(value) = &value
            && self.known.get(&key).is_none_or(|(_, known)| height < *known)
        {
            self.known.insert(key, (value.clone(), height));
        }
        value
    }

    /// The declarations of the module at `path`: the files stage's, or read now, once.
    fn module(&mut self, path: &str) -> Option<Module<'r>> {
        if let Some(scanned) = self.read.get(path) {
            return Some(Module::Read(scanned));
        }
        if !self.imported.contains_key(path) {
            let scanned = self.cx.read_source(path).ok().and_then(|source| scan(&source).ok());
            self.imported.insert(path.to_owned(), scanned.map(Rc::new));
        }
        self.imported[path].clone().map(Module::Imported)
    }
}

/// What a lookup of `names` in a module looks up, inside the enum `within` when it is in a member's initializer, where a
/// sibling member's name means the member.
fn lookup(names: &[String], within: Option<&str>) -> String {
    let names = names.join(".");
    within.map_or_else(|| names.clone(), |within| format!("{within} {names}"))
}

/// `tokens` without a last `as` type assertion: `'api' as const`.
fn without_assertion(tokens: &[Token]) -> &[Token] {
    match tokens {
        [value @ .., word, kind] if !value.is_empty() && word.is_word("as") && kind.kind == Kind::Ident => value,
        tokens => tokens,
    }
}

/// The names of a name or member (`ApiPath.Rest`), or `None` for any other expression.
fn names(tokens: &[Token]) -> Option<Vec<String>> {
    let mut names = Vec::new();
    for (index, token) in tokens.iter().enumerate() {
        let name = index % 2 == 0;
        if name && token.kind == Kind::Ident {
            names.push(token.text.clone());
        } else if name || !token.is(".") {
            return None;
        }
    }
    (!names.is_empty() && tokens.len() % 2 == 1).then_some(names)
}

impl Routing<'_> {
    /// The values stage: each controller's and handler's path built from static values (string enum members, `const`
    /// strings and template literals of them, in the repository's own modules) read as the path it is. Whatever else is
    /// computed stays so, for the routes stage to list as unresolved.
    pub fn read_values(&mut self) -> Result<()> {
        let mut values = Values::new(self.cx, &self.files)?;
        // A class inside a function may see a parameter or local that shadows the module's name, so its paths stay
        // computed.
        let module_scope = |file: &str, class: &str| {
            let declaring = self.files.iter().filter(|source| source.path == file);
            let mut classes = declaring
                .flat_map(|source| &source.scanned.classes)
                .filter(|found| found.name == class);
            classes.next().is_some_and(|found| found.module_scope) && classes.next().is_none()
        };
        for controller in &mut self.controllers {
            if let Paths::Computed(text) = &controller.paths
                && module_scope(&controller.file, &controller.class)
                && let Some(paths) = values.paths(&controller.file, text)
            {
                controller.paths = Paths::Listed(paths);
            }
            for handler in &mut controller.handlers {
                let (class, file) = handler
                    .inherited
                    .as_ref()
                    .map_or((&controller.class, &controller.file), |(class, file)| (class, file));
                if let Paths::Computed(text) = &handler.paths
                    && module_scope(file, class)
                    && let Some(paths) = values.paths(file, text)
                {
                    handler.paths = Paths::Listed(paths);
                }
            }
        }
        Ok(())
    }
}
