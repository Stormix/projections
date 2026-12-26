//! What a Go file says about its models: its package and imports, its struct types and their fields, the
//! `TableName()` methods that name their tables, the calls that may register models with an ORM or configure its
//! naming, each with the expression it's called on, and the names it gives the ORM's values. Which of those calls are
//! made on the ORM is decided across files, by [`prove`](crate::proof::prove).

use crate::lex::{Kind, Token, tokens};
use std::collections::BTreeMap;

mod receivers;
mod scopes;
mod structs;
mod types;
mod values;

pub use receivers::Step;
use receivers::receiver;
use scopes::Scopes;
use structs::types;
pub use types::Type;
pub use values::{Binding, Bound, Scope};
use values::{declared_function, hide_local_types, names, struct_fields};

/// An ORM whose models this reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Orm {
    Xorm,
    Gorm,
}

impl Orm {
    pub fn name(self) -> &'static str {
        match self {
            Orm::Xorm => "xorm",
            Orm::Gorm => "gorm",
        }
    }

    /// The ORM whose package an import path names.
    pub fn of_import(path: &str) -> Option<Orm> {
        ORM_PACKAGES.iter().find(|(package, _)| *package == path).map(|(_, orm)| *orm)
    }
}

/// Each ORM's package, by the import paths it's published under.
const ORM_PACKAGES: [(&str, Orm); 4] = [
    ("xorm.io/xorm", Orm::Xorm),
    ("github.com/go-xorm/xorm", Orm::Xorm),
    ("gorm.io/gorm", Orm::Gorm),
    ("github.com/jinzhu/gorm", Orm::Gorm),
];

/// The types of each ORM's package whose values register models or configure its naming: xorm's engines and sessions,
/// GORM's `DB` and `Migrator`.
const ORM_TYPES: [(&str, Orm); 7] = [
    ("Engine", Orm::Xorm),
    ("EngineGroup", Orm::Xorm),
    ("Session", Orm::Xorm),
    ("Interface", Orm::Xorm),
    ("EngineInterface", Orm::Xorm),
    ("DB", Orm::Gorm),
    ("Migrator", Orm::Gorm),
];

/// GORM's schema package, whose `NamingStrategy` configures its table names.
const GORM_SCHEMA: &str = "gorm.io/gorm/schema";

/// GORM's naming strategy type, and its field that keeps table names singular.
const NAMING_STRATEGY: &str = "NamingStrategy";
const SINGULAR_TABLE: &str = "SingularTable";

/// The calls that register models, and the ORM each is: xorm's `RegisterModel` (Gitea's `db.RegisterModel` wraps
/// it), `Sync` and `Sync2`, and GORM's `AutoMigrate`.
const REGISTRATIONS: [(&str, Orm); 4] = [
    ("RegisterModel", Orm::Xorm),
    ("Sync", Orm::Xorm),
    ("Sync2", Orm::Xorm),
    ("AutoMigrate", Orm::Gorm),
];

/// What an xorm mapper call names: tables, columns, or both.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MapperTarget {
    Tables,
    Columns,
    Both,
}

/// The calls that set xorm's name mappers, and what each names.
const MAPPER_CALLS: [(&str, MapperTarget); 3] = [
    ("SetMapper", MapperTarget::Both),
    ("SetTableMapper", MapperTarget::Tables),
    ("SetColumnMapper", MapperTarget::Columns),
];

/// The method that names a model's table.
const TABLE_NAME_METHOD: &str = "TableName";

/// A struct field: its names (none for an embedded field), its type as written, and its tag.
#[derive(Clone, Debug, PartialEq)]
pub struct Field {
    pub names: Vec<String>,
    pub r#type: String,
    pub tag: Option<String>,
    pub line: usize,
}

/// A struct type declaration.
#[derive(Clone, Debug)]
pub struct Struct {
    pub name: String,
    pub fields: Vec<Field>,
    pub line: usize,
}

/// The registration call that keeps the application's list of xorm models (a `db.RegisterModel` wrapper), as against
/// the calls that create or alter tables (`Sync`, `Sync2`).
pub(crate) const REGISTRY: &str = "RegisterModel";

/// A call that may register models or set xorm's mappers, as the reader finds it: [`prove`](crate::proof::prove)
/// keeps it only when it's made on the ORM.
#[derive(Clone, Debug, PartialEq)]
pub struct Call {
    /// The expression it's called on, step by step: none for a plain function call (`RegisterModel(…)`), `None` for
    /// one the reader can't follow (an index or a type assertion).
    pub receiver: Option<Vec<Step>>,
    /// The function or method called, and the ORM it belongs to.
    pub name: String,
    pub orm: Orm,
    /// The models a registration call names.
    pub models: Vec<Registration>,
    /// The mappers a mapper call names, with what each names.
    pub mappers: Vec<(MapperTarget, String)>,
    /// The block it's in, and its name's index in the file's tokens: where the names its receiver may be are seen.
    pub scope: Scope,
    pub position: usize,
    pub line: usize,
}

/// A model a call registers: its type, by its package qualifier when it names one (`repo_model.Repository`).
#[derive(Clone, Debug, PartialEq)]
pub struct Registration {
    pub qualifier: Option<String>,
    pub name: String,
    pub orm: Orm,
    /// Whether the call is `RegisterModel`, which lists the application's models, rather than one that syncs tables.
    pub registry: bool,
    pub line: usize,
}

/// One Go file's declarations.
#[derive(Clone, Debug, Default)]
pub struct File {
    pub path: String,
    /// The repository-relative directory: its package's identity.
    pub directory: String,
    /// Imports by the name the file uses: its alias, else the import path's last segment.
    pub imports: BTreeMap<String, String>,
    pub structs: Vec<Struct>,
    /// `TableName()` methods returning a string literal, by receiver type: the table and the method's line.
    pub table_names: BTreeMap<String, (String, usize)>,
    /// The calls that may register models or set xorm's mappers, made on the ORM or not.
    pub calls: Vec<Call>,
    /// The names it binds, each in its scope: variables, parameters and receivers declared with a type
    /// (`x *xorm.Engine`, `s *Store`), and names assigned (`db, err := gorm.Open(…)`, `sess := x.NewSession()`).
    pub bindings: Vec<Binding>,
    /// Each block's enclosing block (`None` for the package), by the block's index: where a name bound in a block is
    /// seen, and which bindings hide which.
    pub blocks: Vec<Option<usize>>,
    /// The first result type of each function it declares, by name.
    pub functions: BTreeMap<String, Type>,
    /// The first result type of each method it declares, by its receiver's type and its name.
    pub methods: BTreeMap<(String, String), Type>,
    /// The type of each struct field it declares, by its struct and its name (an embedded field's is its type's name).
    pub fields: BTreeMap<(String, String), Type>,
    /// The ORM type each struct that embeds one embeds, by the struct's name: its methods are the struct's.
    pub embeds: BTreeMap<String, Orm>,
    /// Whether it declares a `RegisterModel` function, as a wrapper that keeps the list of xorm models does.
    pub declares_registry: bool,
    /// The models of the calls made on the ORM, by [`prove`](crate::proof::prove).
    pub registrations: Vec<Registration>,
    /// The lines of `RegisterModel` calls whose arguments name no model as `new(T)`, `&T{}` or `T{}` (a slice or a
    /// variable): the code still keeps its list of models. By [`prove`](crate::proof::prove), as `registrations` are.
    pub unnamed_registries: Vec<usize>,
    /// The xorm name mappers it configures (`GonicMapper`, `SnakeMapper`, `SameMapper`) on an xorm engine or session,
    /// in order, with what each call names, by [`prove`](crate::proof::prove).
    pub mappers: Vec<(MapperTarget, String)>,
    /// Whether it configures GORM's naming with a `schema.NamingStrategy{SingularTable: true}`.
    pub singular_tables: bool,
}

/// Which registrations declare models. Code that keeps a list of its xorm models (`RegisterModel`) names them there,
/// and syncs that list; an xorm `Sync` or `Sync2` call naming a type directly is then a schema change (a migration
/// syncing its snapshot of a table), not a model. Without such a list, every registration declares one; GORM's
/// `AutoMigrate`, which no such list covers, always does.
pub fn declares(files: &[File]) -> impl Fn(&Registration) -> bool + use<> {
    let listed = files.iter().any(File::lists_models);
    move |registration| registration.registry || registration.orm == Orm::Gorm || !listed
}

impl File {
    /// Whether it calls `RegisterModel`, keeping a list of its models, whether or not the call names them.
    pub fn lists_models(&self) -> bool {
        !self.unnamed_registries.is_empty() || self.registrations.iter().any(|registration| registration.registry)
    }
}

pub fn read(path: &str, source: &str) -> File {
    let tokens: Vec<Token> = tokens(source);
    let directory = path.rsplit_once('/').map_or("", |(directory, _)| directory).to_owned();
    let mut file = File {
        path: path.to_owned(),
        directory,
        ..File::default()
    };
    let mut scopes = Scopes::default();
    // The end of the `var (…)` group the tokens are in, whose lines each declare.
    let mut group_end = 0;
    // The structs declared inside a function, by their index in `file.structs`, with the block each is in and where.
    let mut local_types = BTreeMap::new();
    let mut at = 0;
    while at < tokens.len() {
        let token = &tokens[at];
        scopes.visit(&tokens, at);
        let scope = scopes.current;
        if token.is_ident("var") && tokens.get(at + 1).is_some_and(|next| next.is('(')) {
            group_end = closing(&tokens, at + 1);
        }
        match token.ident() {
            Some("import") => at = imports(&tokens, at + 1, &mut file.imports),
            Some("type") => {
                let (first, declared) = (file.structs.len(), at);
                at = types(&tokens, at + 1, &mut file.structs);
                if let Some(block) = scope {
                    local_types.extend((first..file.structs.len()).map(|index| (index, (block, declared))));
                }
            }
            // An interface type's methods are declared, not called.
            Some("interface") if tokens.get(at + 1).is_some_and(|next| next.is('{')) => at = closing(&tokens, at + 1),
            Some("func") => {
                if let Some((receiver, table, line)) = table_name(&tokens, at + 1) {
                    file.table_names.insert(receiver, (table, line));
                }
                declared_function(&tokens, at + 1, scope, &mut file);
                at = declared_name(&tokens, at + 1);
            }
            Some(name) if is_call(&tokens, at) => {
                file.calls.extend(call(&tokens, at, name, scope));
                at += 1;
            }
            Some(_) => {
                names(&tokens, at, scope, at < group_end, &mut file);
                at += 1;
            }
            _ => at += 1,
        }
    }
    struct_fields(&mut file, &local_types);
    file.blocks = scopes.parents;
    hide_local_types(&mut file, &local_types);
    file
}

/// The call named at `at`, in `scope`, when it may register models or set xorm's mappers, with the expression it's
/// called on.
fn call(tokens: &[Token], at: usize, name: &str, scope: Scope) -> Option<Call> {
    let (orm, models, mappers) = if let Some((_, orm)) = REGISTRATIONS.iter().find(|(call, _)| *call == name) {
        (*orm, registered(tokens, at + 2, *orm, name == REGISTRY), vec![])
    } else {
        let (_, target) = MAPPER_CALLS.iter().find(|(call, _)| *call == name)?;
        let mappers = mapper(tokens, at + 2).into_iter().map(|mapper| (*target, mapper)).collect();
        (Orm::Xorm, vec![], mappers)
    };
    Some(Call {
        receiver: receiver(tokens, at),
        name: name.to_owned(),
        orm,
        models,
        mappers,
        scope,
        position: at,
        line: tokens[at].line,
    })
}

/// The index after a function declaration's name, from the token after `func` at `at` (past a method's receiver), so
/// the name declared (a `RegisterModel` wrapper's own) isn't read as a call; `at` itself for a function literal.
fn declared_name(tokens: &[Token], at: usize) -> usize {
    let name = if tokens.get(at).is_some_and(|token| token.is('(')) {
        closing(tokens, at)
    } else {
        at
    };
    match tokens.get(name) {
        Some(token) if token.ident().is_some() && is_call(tokens, name) => name + 1,
        _ => at,
    }
}

/// Whether the identifier at `at` is called: an opening parenthesis follows it.
pub(super) fn is_call(tokens: &[Token], at: usize) -> bool {
    tokens.get(at + 1).is_some_and(|token| token.is('('))
}

/// The index after the token closing the group that opens at `at` (`(`, `[` or `{`).
pub(super) fn closing(tokens: &[Token], at: usize) -> usize {
    let mut depth = 0usize;
    for (index, token) in tokens.iter().enumerate().skip(at) {
        match token.kind {
            Kind::Punct('(' | '[' | '{') => depth += 1,
            Kind::Punct(')' | ']' | '}') => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return index + 1;
                }
            }
            _ => {}
        }
    }
    tokens.len()
}

/// Reads an import declaration starting at `at`, single or grouped, into `imports`; returns the index after it.
fn imports(tokens: &[Token], at: usize, imports: &mut BTreeMap<String, String>) -> usize {
    let mut spec = |at: usize| -> usize {
        let (alias, at) = match tokens.get(at).map(|token| &token.kind) {
            Some(Kind::Ident(alias)) => (Some(alias.clone()), at + 1),
            Some(Kind::Punct('.' | '_')) => (None, at + 1),
            _ => (None, at),
        };
        if let Some(Kind::Str(path)) = tokens.get(at).map(|token| &token.kind) {
            let name = alias.unwrap_or_else(|| path.rsplit('/').next().unwrap_or(path).to_owned());
            imports.insert(name, path.clone());
        }
        at + 1
    };
    if tokens.get(at).is_some_and(|token| token.is('(')) {
        let end = closing(tokens, at);
        let mut index = at + 1;
        while index < end.saturating_sub(1) {
            if tokens[index].kind == Kind::Newline || tokens[index].is(';') {
                index += 1;
            } else {
                index = spec(index);
            }
        }
        end
    } else {
        spec(at)
    }
}

/// A `TableName` method from `func` at `at`: `(r Receiver) TableName() string { return "table" }`, with or
/// without the receiver's name or pointer. Its receiver type, its table and its line.
fn table_name(tokens: &[Token], at: usize) -> Option<(String, String, usize)> {
    if !tokens.get(at)?.is('(') {
        return None;
    }
    let close = closing(tokens, at);
    let receiver = tokens[at + 1..close - 1].iter().rev().find_map(Token::ident)?.to_owned();
    let method = tokens.get(close)?;
    if !method.is_ident(TABLE_NAME_METHOD) {
        return None;
    }
    let open = (close..tokens.len()).find(|index| tokens[*index].is('{'))?;
    let end = closing(tokens, open);
    let body = &tokens[open + 1..end - 1];
    let statements: Vec<&Token> = body.iter().filter(|token| token.kind != Kind::Newline).collect();
    match statements.as_slice() {
        [keyword, value] if keyword.is_ident("return") => match &value.kind {
            Kind::Str(table) => Some((receiver, table.clone(), method.line)),
            _ => None,
        },
        _ => None,
    }
}

/// The models a registration call's arguments (from `at`, after its `(`) name: `new(T)`, `&T{…}` or `T{…}`, each
/// optionally `pkg.T`. A composite literal's body is skipped, so the literals nested in it aren't models.
fn registered(tokens: &[Token], at: usize, orm: Orm, registry: bool) -> Vec<Registration> {
    let end = closing(tokens, at - 1).saturating_sub(1);
    let mut found = Vec::new();
    let mut index = at;
    while index < end {
        let token = &tokens[index];
        let (named, literal) = if token.is_ident("new") && tokens.get(index + 1).is_some_and(|next| next.is('(')) {
            (qualified(tokens, index + 2), false)
        } else if token.is('&') {
            (qualified(tokens, index + 1), true)
        } else if token.ident().is_some() && starts_argument(tokens, index, at) {
            (qualified(tokens, index), true)
        } else {
            (None, false)
        };
        let named = named.filter(|(_, _, after)| !literal || tokens.get(*after).is_some_and(|next| next.is('{')));
        match named {
            Some((qualifier, name, after)) => {
                found.push(Registration {
                    qualifier,
                    name,
                    orm,
                    registry,
                    line: token.line,
                });
                index = if literal { closing(tokens, after) } else { after };
            }
            None => index += 1,
        }
    }
    found
}

/// Whether the token at `index` starts one of a call's arguments (the first at `first`): right after `(` or `,`.
fn starts_argument(tokens: &[Token], index: usize, first: usize) -> bool {
    let previous = tokens[first..index].iter().rev().find(|token| token.kind != Kind::Newline);
    previous.is_none_or(|token| token.is(','))
}

/// A type name at `at`, `T` or `pkg.T`: its qualifier, its name and the index after it.
fn qualified(tokens: &[Token], at: usize) -> Option<(Option<String>, String, usize)> {
    let first = tokens.get(at)?.ident()?.to_owned();
    if tokens.get(at + 1).is_some_and(|token| token.is('.')) {
        let name = tokens.get(at + 2)?.ident()?.to_owned();
        return Some((Some(first), name, at + 3));
    }
    Some((None, first, at + 1))
}

/// The xorm mappers a mapper call's arguments (from `at`) name.
fn mapper(tokens: &[Token], at: usize) -> Vec<String> {
    let end = closing(tokens, at - 1);
    tokens[at..end.saturating_sub(1)]
        .iter()
        .filter_map(Token::ident)
        .filter(|name| name.ends_with("Mapper"))
        .map(str::to_owned)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `source` read as `path`, with its calls made on an ORM kept.
    fn proven(path: &str, source: &str) -> File {
        let mut files = [read(path, source)];
        crate::proof::prove(&mut files, &[]);
        let [file] = files;
        file
    }

    #[test]
    fn declarations_of_register_model_are_not_calls() {
        let file = proven(
            "main.go",
            "package main\n\nimport \"xorm.io/xorm\"\n\nvar x *xorm.Engine\n\nvar registry interface {\n\tRegisterModel(beans ...any)\n}\n\nfunc RegisterModel(beans ...any) {}\n\nfunc (r *Registry) RegisterModel(beans ...any) {}\n\nfunc init() { x.Sync(new(User)) }\n",
        );
        assert!(!file.lists_models());
        assert_eq!(file.registrations.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["User"]);
        let called = proven(
            "main.go",
            "package main\n\nimport \"xorm.io/xorm\"\n\nfunc RegisterModel(beans ...any) {}\n\nfunc init() { RegisterModel(models...) }\n",
        );
        assert!(called.lists_models());
        assert_eq!(called.unnamed_registries, [7]);
    }

    #[test]
    fn bare_literals_register_and_nested_ones_do_not() {
        let file = proven(
            "main.go",
            "package main\n\nimport (\n\t\"gorm.io/gorm\"\n\t\"xorm.io/xorm\"\n)\n\nfunc migrate(db *gorm.DB, x *xorm.Engine) {\n\tdb.AutoMigrate(User{}, models.Order{}, &Cart{Cache: &Cache{}})\n\tx.SetTableMapper(names.SameMapper{})\n\tx.SetColumnMapper(names.GonicMapper{})\n\tcache.SetMapper(names.SameMapper{})\n}\n",
        );
        let names: Vec<(Option<&str>, &str)> = file
            .registrations
            .iter()
            .map(|r| (r.qualifier.as_deref(), r.name.as_str()))
            .collect();
        assert_eq!(names, [(None, "User"), (Some("models"), "Order"), (None, "Cart")]);
        assert_eq!(
            file.mappers,
            [
                (MapperTarget::Tables, "SameMapper".to_owned()),
                (MapperTarget::Columns, "GonicMapper".to_owned())
            ]
        );
    }

    #[test]
    fn singular_tables_only_in_gorm_s_naming_strategy() {
        let gorm = "package main\n\nimport \"gorm.io/gorm/schema\"\n\nvar config = gorm.Config{NamingStrategy: schema.NamingStrategy{TablePrefix: \"t_\", SingularTable: true}}\n";
        assert!(read("main.go", gorm).singular_tables);
        let nested = "package main\n\nimport \"gorm.io/gorm/schema\"\n\nvar config = schema.NamingStrategy{TablePrefix: prefix(Options{SingularTable: true}), SingularTable: false}\n";
        assert!(!read("main.go", nested).singular_tables);
        let other = "package main\n\nimport \"example.com/app/schema\"\n\nvar config = schema.NamingStrategy{SingularTable: true}\nvar options = Options{SingularTable: true}\n";
        assert!(!read("main.go", other).singular_tables);
    }

    #[test]
    fn structs_tags_table_names_and_registrations() {
        let file = read(
            "models/actions/runner_group.go",
            r#"package actions

import (
	"context"

	repo_model "code.gitea.io/gitea/models/repo"
	"code.gitea.io/gitea/models/db"
)

type (
	// ActionRunnerGroup groups runners.
	ActionRunnerGroup struct {
		ID        int64  `xorm:"pk autoincr"`
		OwnerID   int64  `xorm:"UNIQUE(owner_name) NOT NULL DEFAULT 0"`
		Name, LowerName string
		Repo      *repo_model.Repository `xorm:"-"`
		db.Base   `xorm:"extends"`
		Labels    map[string]struct{ A int }
	}
	Kind int
)

func (ActionRunnerGroup) TableName() string { return "action_runner_group" }

func (g *ActionRunnerGroup) Other() string { return "x" }

func init() {
	db.RegisterModel(new(ActionRunnerGroup))
	db.RegisterModel(new(repo_model.Repository), &Kind{})
	x.SetMapper(names.GonicMapper{})
}
"#,
        );
        assert_eq!(file.directory, "models/actions");
        assert_eq!(file.imports["repo_model"], "code.gitea.io/gitea/models/repo");
        assert_eq!(file.imports["db"], "code.gitea.io/gitea/models/db");
        let group = &file.structs[0];
        assert_eq!(group.name, "ActionRunnerGroup");
        let fields: Vec<(Vec<String>, &str, Option<&str>)> = group
            .fields
            .iter()
            .map(|field| (field.names.clone(), field.r#type.as_str(), field.tag.as_deref()))
            .collect();
        assert_eq!(
            fields,
            [
                (vec!["ID".to_owned()], "int64", Some("xorm:\"pk autoincr\"")),
                (
                    vec!["OwnerID".to_owned()],
                    "int64",
                    Some("xorm:\"UNIQUE(owner_name) NOT NULL DEFAULT 0\"")
                ),
                (vec!["Name".to_owned(), "LowerName".to_owned()], "string", None),
                (vec!["Repo".to_owned()], "*repo_model.Repository", Some("xorm:\"-\"")),
                (vec![], "db.Base", Some("xorm:\"extends\"")),
                (vec!["Labels".to_owned()], "map[string]struct{A int}", None),
            ]
        );
        assert_eq!(file.table_names["ActionRunnerGroup"].0, "action_runner_group");
        // The calls read, each with what it's called on; which are made on the ORM is decided across files.
        assert_eq!(
            file.calls
                .iter()
                .flat_map(|call| &call.models)
                .map(|r| (r.qualifier.as_deref(), r.name.as_str()))
                .collect::<Vec<_>>(),
            [(None, "ActionRunnerGroup"), (Some("repo_model"), "Repository"), (None, "Kind")]
        );
        let db = Step {
            name: "db".to_owned(),
            called: false,
        };
        assert_eq!(file.calls[0].receiver, Some(vec![db]));
        assert_eq!(file.calls[2].mappers, [(MapperTarget::Both, "GonicMapper".to_owned())]);
        assert!(file.registrations.is_empty() && file.mappers.is_empty());
    }
}
