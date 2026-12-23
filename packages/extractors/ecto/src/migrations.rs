//! Indexes, unique indexes and check constraints from Ecto migrations
//! (`priv/<repo>/migrations/*.exs`), applied in order: `create` and
//! `create_if_not_exists` add them, `drop` and `drop_if_exists` remove them,
//! and dropping or renaming a table takes its indexes along. Only each
//! migration's `change` or `up` is read; columns come from the schemas.

use projections_extractor_elixir_support::{Arg, Expr};
use std::collections::BTreeMap;

#[derive(Clone, Debug)]
pub struct Index {
    pub prefix: Option<String>,
    pub table: String,
    /// `index`, `unique`, `check` or `exclusion`.
    pub kind: &'static str,
    pub name: String,
    pub columns: Vec<String>,
    /// Its other options, as written: `where`, `using`, `include`, and a check's expression.
    pub options: Vec<(String, String)>,
    pub source: String,
    pub line: usize,
}

/// What the migrations leave: indexes and constraints by prefix, table and name.
#[derive(Debug, Default)]
pub struct Migrations {
    pub indexes: BTreeMap<(String, String, String), Index>,
    /// Statements that may change indexes but aren't read (`execute`), with their file and line.
    pub skipped: Vec<(String, usize, String)>,
}

fn positional(args: &[Arg]) -> Vec<&Expr> {
    args.iter()
        .filter_map(|arg| match arg {
            Arg::Positional(expr) => Some(expr),
            Arg::Pair(..) => None,
        })
        .collect()
}

fn pairs(args: &[Arg]) -> Vec<(&str, &Expr)> {
    let mut pairs: Vec<(&str, &Expr)> = args
        .iter()
        .filter_map(|arg| match arg {
            Arg::Pair(key, value) => Some((key.as_str(), value)),
            Arg::Positional(_) => None,
        })
        .collect();
    // Options may also be a positional keyword list: `index(:users, [:email], [unique: true])`.
    for expr in positional(args).iter().skip(2) {
        if let Some(items) = expr.list() {
            pairs.extend(items.iter().filter_map(|item| match item {
                Arg::Pair(key, value) => Some((key.as_str(), value)),
                Arg::Positional(_) => None,
            }));
        }
    }
    pairs
}

fn name_of(expr: &Expr) -> Option<String> {
    expr.atom().or(expr.string()).map(str::to_owned)
}

/// Index columns: an atom, a string expression, or a list of them.
fn columns(expr: &Expr) -> Option<Vec<String>> {
    if let Some(name) = name_of(expr) {
        return Some(vec![name]);
    }
    expr.list()?
        .iter()
        .map(|item| match item {
            Arg::Positional(expr) => name_of(expr),
            Arg::Pair(..) => None,
        })
        .collect()
}

/// Ecto's default index name: the table and columns joined with `_`, then `index`, each part's non-word characters
/// replaced with `_` and its trailing `_` removed.
pub fn default_index_name(table: &str, columns: &[String]) -> String {
    std::iter::once(table)
        .chain(columns.iter().map(String::as_str))
        .chain(["index"])
        .map(|part| {
            let replaced: String = part
                .chars()
                .map(|c| if c.is_alphanumeric() || c == '_' { c } else { '_' })
                .collect();
            replaced.trim_end_matches('_').to_owned()
        })
        .collect::<Vec<_>>()
        .join("_")
}

/// The table a `table(:name, prefix: ...)` names: its prefix and name.
fn table_of(expr: &Expr) -> Option<(String, String)> {
    let ("table", args, _) = expr.local_call()? else {
        return None;
    };
    let name = positional(args).first().and_then(|e| name_of(e))?;
    let prefix = pairs(args).iter().find(|(k, _)| *k == "prefix").and_then(|(_, v)| name_of(v));
    Some((prefix.unwrap_or_default(), name))
}

impl Migrations {
    fn skip(&mut self, path: &str, statement: &Expr, reason: &str) {
        self.skipped.push((path.to_owned(), statement.line, reason.to_owned()));
    }

    /// An `index(...)`, `unique_index(...)` or `constraint(...)`, as the index it describes.
    fn index(path: &str, expr: &Expr, line: usize) -> Option<Index> {
        let (name, args, _) = expr.local_call()?;
        let positional = positional(args);
        let pairs = pairs(args);
        let option = |key: &str| pairs.iter().find(|(k, _)| *k == key).map(|(_, v)| *v);
        let table = name_of(positional.first()?)?;
        let prefix = option("prefix").and_then(name_of);
        match name {
            "index" | "unique_index" => {
                let columns = columns(positional.get(1)?)?;
                let unique = name == "unique_index" || option("unique").and_then(Expr::bool) == Some(true);
                let index_name = option("name")
                    .and_then(name_of)
                    .unwrap_or_else(|| default_index_name(&table, &columns));
                let options = pairs
                    .iter()
                    .filter(|(k, _)| matches!(*k, "where" | "using" | "include" | "nulls_distinct" | "comment"))
                    .map(|(k, v)| ((*k).to_owned(), v.string().map_or_else(|| v.compact(), str::to_owned)))
                    .collect();
                Some(Index {
                    prefix,
                    table,
                    kind: if unique { "unique" } else { "index" },
                    name: index_name,
                    columns,
                    options,
                    source: path.to_owned(),
                    line,
                })
            }
            "constraint" => {
                let constraint = name_of(positional.get(1)?)?;
                let (kind, expression) = match (option("check"), option("exclude")) {
                    (Some(check), _) => ("check", check),
                    (None, Some(exclude)) => ("exclusion", exclude),
                    _ => return None,
                };
                let expression = expression.string().map_or_else(|| expression.compact(), str::to_owned);
                Some(Index {
                    prefix,
                    table,
                    kind,
                    name: constraint,
                    columns: vec![],
                    options: vec![("expression".to_owned(), expression)],
                    source: path.to_owned(),
                    line,
                })
            }
            _ => None,
        }
    }

    fn key(index: &Index) -> (String, String, String) {
        (index.prefix.clone().unwrap_or_default(), index.table.clone(), index.name.clone())
    }

    fn statement(&mut self, path: &str, statement: &Expr) {
        let Some((name, args, block)) = statement.local_call() else {
            return;
        };
        match (name, args) {
            ("create" | "create_if_not_exists", [Arg::Positional(target), ..]) => {
                if let Some(index) = Self::index(path, target, statement.line) {
                    let key = Self::key(&index);
                    if name == "create" || !self.indexes.contains_key(&key) {
                        self.indexes.insert(key, index);
                    }
                }
            }
            ("drop" | "drop_if_exists", [Arg::Positional(target), ..]) => {
                if let Some(index) = Self::index(path, target, statement.line) {
                    // A constraint is dropped by its name alone: `drop constraint(:products, :price_positive)`.
                    self.indexes.remove(&Self::key(&index));
                } else if let Some(("constraint", inner, _)) = target.local_call() {
                    let positional = positional(inner);
                    if let (Some(table), Some(constraint)) = (
                        positional.first().and_then(|e| name_of(e)),
                        positional.get(1).and_then(|e| name_of(e)),
                    ) {
                        let prefix = pairs(inner).iter().find(|(k, _)| *k == "prefix").and_then(|(_, v)| name_of(v));
                        self.indexes.remove(&(prefix.unwrap_or_default(), table, constraint));
                    }
                } else if let Some((prefix, table)) = table_of(target) {
                    self.indexes.retain(|(p, t, _), _| !(p == &prefix && t == &table));
                }
            }
            ("rename", [Arg::Positional(from), Arg::Pair(to_key, to)]) if to_key == "to" => {
                if let (Some((prefix, old)), Some((_, new))) = (table_of(from), table_of(to)) {
                    let moved: Vec<(String, String, String)> =
                        self.indexes.keys().filter(|(p, t, _)| p == &prefix && t == &old).cloned().collect();
                    for key in moved {
                        let mut index = self.indexes.remove(&key).unwrap();
                        index.table = new.clone();
                        self.indexes.insert(Self::key(&index), index);
                    }
                }
            }
            ("execute", _) => self.skip(path, statement, "SQL the migration executes isn't read"),
            ("for" | "if" | "unless" | "case" | "cond", _) | ("with", _) => {
                if let Some(block) = block
                    && contains_index(&block.body)
                {
                    self.skip(path, statement, "indexes created conditionally or in a loop aren't read");
                }
            }
            _ => {}
        }
    }

    /// Applies one migration file's `change` or `up`.
    pub fn apply(&mut self, path: &str, statements: &[Expr]) {
        for statement in statements {
            let Some(("defmodule", _, Some(block))) = statement.local_call() else {
                continue;
            };
            for item in &block.body {
                let Some(("def", [Arg::Positional(head), ..], Some(body))) = item.local_call() else {
                    continue;
                };
                if head.call().is_some_and(|(name, ..)| name == "change" || name == "up") {
                    for statement in &body.body {
                        self.statement(path, statement);
                    }
                }
            }
        }
    }
}

/// Whether statements create or drop an index or constraint anywhere inside them.
fn contains_index(body: &[Expr]) -> bool {
    body.iter()
        .any(|statement| statement.text.contains("index(") || statement.text.contains("constraint("))
}

#[cfg(test)]
mod tests {
    use super::*;
    use projections_extractor_elixir_support::parse;

    #[test]
    fn applies_creates_drops_and_renames_in_order() {
        let first = r#"
defmodule Shop.Repo.Migrations.CreateCustomers do
  use Ecto.Migration

  def change do
    create table(:customers) do
      add :email, :string
    end

    create unique_index(:customers, [:email])
    create index(:customers, ["lower(name)"], name: :customers_name_search, using: :gin)
    create constraint(:customers, :email_present, check: "email <> ''")
    execute "CREATE INDEX customers_trgm ON customers USING gin (name gin_trgm_ops)"
  end
end
"#;
        let second = r#"
defmodule Shop.Repo.Migrations.RenameCustomers do
  use Ecto.Migration

  def up do
    drop index(:customers, ["lower(name)"], name: :customers_name_search)
    rename table(:customers), to: table(:buyers)
    create index(:buyers, [:inserted_at], where: "archived = false")
  end

  def down do
    drop table(:buyers)
  end
end
"#;
        let mut migrations = Migrations::default();
        migrations.apply("a.exs", &parse(first, "a.exs").unwrap());
        migrations.apply("b.exs", &parse(second, "b.exs").unwrap());
        let found: Vec<(&str, &str, &str)> = migrations
            .indexes
            .values()
            .map(|i| (i.table.as_str(), i.kind, i.name.as_str()))
            .collect();
        assert_eq!(
            found,
            [
                ("buyers", "index", "buyers_inserted_at_index"),
                ("buyers", "unique", "customers_email_index"),
                ("buyers", "check", "email_present"),
            ]
        );
        assert_eq!(migrations.skipped.len(), 1);
        assert_eq!(default_index_name("users", &["lower(email)".into()]), "users_lower_email_index");
    }
}
