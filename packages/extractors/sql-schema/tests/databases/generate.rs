//! Generated DDL: short random sequences of the statements migrations write (tables, columns, keys, checks, indexes,
//! partial indexes and foreign keys created, altered, renamed and dropped), each run through the model and a database
//! like a case, to find the divergences nobody thought to write a case for.
//!
//! Each sequence comes from a seed. A fixed set of seeds runs every time, then a few new ones. Only a sequence the
//! database runs without rejecting a statement counts, since a migration that fails never ships; one the two sides
//! disagree on is minimized (statements dropped while the database still runs every one and the first divergence
//! remains) and fails the test with its seed and the minimized script. `PROJECTIONS_SQL_GENERATED_SEED=<seed>` runs
//! that seed alone, and `PROJECTIONS_SQL_GENERATED_RANDOM=<count>` sets how many new seeds run.
//!
//! The generator steers around a gap `known-divergences.txt` lists ([`Avoid`]), so a known one doesn't fail every run:
//! each avoidance holds while its case is listed, and once the gap is fixed and its lines go, the generator makes what
//! it was avoiding again.

use crate::facts::Divergence;
use crate::known;
use crate::shape::{Engine, compare};
use crate::{Database, dialect, model};
use serde_json::json;
use std::fmt::Write;

/// The seeds every run explores, `1..=FIXED_SEEDS`.
const FIXED_SEEDS: u64 = 60;

/// How many new seeds a run explores after the fixed ones, unless `PROJECTIONS_SQL_GENERATED_RANDOM` says.
const RANDOM_SEEDS: u64 = 15;

/// The fewest and most statements a sequence has.
const STATEMENTS: (usize, usize) = (3, 10);

/// The most tables a sequence keeps at once, so later statements meet earlier ones.
const MAX_TABLES: usize = 3;

/// Runs that seed alone.
const SEED: &str = "PROJECTIONS_SQL_GENERATED_SEED";

/// How many new seeds a run explores.
const RANDOM: &str = "PROJECTIONS_SQL_GENERATED_RANDOM";

/// The known gaps the generator steers around, each while its case in `known-divergences.txt` (by engine) still
/// diverges.
#[derive(Default)]
struct Avoid {
    /// Renaming a column a check uses.
    renamed_checks: bool,
    /// Renaming a column an index's predicate uses.
    renamed_predicates: bool,
    /// An unnamed key or check alike another unnamed key, check or index: it's given a name instead.
    identical_constraints: bool,
    /// An unnamed index on the columns of another unnamed index, whatever their order or predicates: it's given a name.
    unnamed_indexes: bool,
    /// Changing a serial column's type or default.
    serial_defaults: bool,
    /// Dropping or renaming a constraint by a name PostgreSQL gave it, but a primary key's.
    implicit_names: bool,
    /// Dropping a renamed table's primary key by the name it would have under its new name.
    renamed_key: bool,
    /// Dropping a constraint with CASCADE, which drops the foreign keys bound to its index.
    key_cascade: bool,
    /// Dropping a table another references (SQLite).
    references_by_name: bool,
}

impl Avoid {
    /// The avoidances of `engine` whose case is still listed.
    fn listed(engine: Engine) -> Self {
        let listed = known::load();
        let any = |cases: &[&str]| {
            cases
                .iter()
                .any(|case| listed.iter().any(|k| k.case == *case && k.engine.starts_with(engine.name())))
        };
        match engine {
            Engine::Postgres => Avoid {
                renamed_checks: any(&["cases/postgresql-renamed-column-in-an-expression"]),
                renamed_predicates: any(&["cases/postgresql-renamed-column-in-an-expression"]),
                identical_constraints: any(&["cases/postgresql-identical-unnamed-constraints"]),
                unnamed_indexes: any(&["cases/postgresql-unnamed-indexes-on-the-same-columns"]),
                serial_defaults: any(&["cases/postgresql-serial-defaults"]),
                implicit_names: any(&["cases/postgresql-implicit-constraint-names"]),
                renamed_key: any(&["cases/postgresql-renamed-table-keeps-its-key-name"]),
                key_cascade: any(&["cases/postgresql-foreign-key-keeps-its-index"]),
                references_by_name: false,
            },
            Engine::Sqlite => Avoid {
                renamed_checks: any(&["cases/sqlite-renamed-column-in-a-check"]),
                renamed_predicates: any(&["cases/sqlite-renamed-column-in-an-index-predicate"]),
                identical_constraints: any(&["cases/sqlite-identical-unnamed-checks"]),
                references_by_name: any(&["cases/sqlite-references-by-name"]),
                ..Avoid::default()
            },
        }
    }
}

/// `text` with the name `from` spelled `to` wherever it's a whole name, not part of one (`owner_id` in `owner_id_9`).
fn respelled(text: &str, from: &str, to: &str) -> String {
    let mut out = String::new();
    let mut word = String::new();
    for c in text.chars().map(Some).chain([None]) {
        match c {
            Some(c) if c.is_ascii_alphanumeric() || c == '_' => word.push(c),
            _ => {
                out.push_str(if word == from { to } else { &word });
                word.clear();
                out.extend(c);
            }
        }
    }
    out
}

/// A small, seeded pseudo-random generator (SplitMix64): the same seed always makes the same sequence.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    /// A number below `bound`.
    fn below(&mut self, bound: usize) -> usize {
        (self.next() % bound.max(1) as u64) as usize
    }

    /// True `percent` times in a hundred.
    fn chance(&mut self, percent: u64) -> bool {
        self.next() % 100 < percent
    }

    fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.below(items.len())]
    }
}

/// A column's kind, which decides its type, defaults and checks.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Integer,
    Text,
    Decimal,
    Boolean,
}

#[derive(Clone)]
struct Column {
    /// Which column it is, whatever it's renamed to.
    key: usize,
    name: String,
    kind: Kind,
    serial: bool,
    /// Whether a check uses it.
    in_check: bool,
    /// Whether an index's predicate uses it.
    in_predicate: bool,
    /// The table it references, by its key.
    references: Option<usize>,
}

struct Table {
    /// Which table it is, whatever it's renamed to.
    key: usize,
    name: String,
    columns: Vec<Column>,
    /// Whether it has a primary key, which a second can't join.
    keyed: bool,
    /// Whether it was renamed: its unnamed constraints keep the names they had.
    renamed: bool,
    /// The name PostgreSQL gave its primary key when it was made (`accounts_pkey`), which a rename keeps: a table made
    /// later under the old name gets `accounts_pkey1`.
    implicit_key: String,
    /// Constraint names a statement gave, which later ones may drop or rename.
    names: Vec<String>,
    /// What its unnamed keys, indexes and checks cover, by column key, to tell one alike another, and whether it's an
    /// index's.
    unnamed: Vec<(String, bool)>,
}

/// What the generator believes the schema is: where a statement fails in the database, it's only a guess, which is
/// fine; it only picks plausible targets.
struct Generator {
    rng: Rng,
    engine: Engine,
    avoid: Avoid,
    tables: Vec<Table>,
    indexes: Vec<String>,
    /// A counter for fresh names and keys.
    fresh: usize,
}

const TABLE_NAMES: [&str; 5] = ["accounts", "orders", "items", "notes", "tags"];
const COLUMN_NAMES: [&str; 6] = ["code", "amount", "label", "flag", "rank", "owner_id"];

impl Generator {
    fn new(seed: u64, engine: Engine, avoid: Avoid) -> Self {
        Generator {
            rng: Rng(seed),
            engine,
            avoid,
            tables: vec![],
            indexes: vec![],
            fresh: 0,
        }
    }

    fn fresh(&mut self, prefix: &str) -> String {
        self.fresh += 1;
        format!("{prefix}{}", self.fresh)
    }

    fn key(&mut self) -> usize {
        self.fresh += 1;
        self.fresh
    }

    fn data_type(&mut self, kind: Kind) -> &'static str {
        let postgres = self.engine == Engine::Postgres;
        match (kind, postgres) {
            (Kind::Integer, true) => self.rng.pick(&["int", "bigint", "smallint"]),
            (Kind::Integer, false) => "INTEGER",
            (Kind::Text, true) => self.rng.pick(&["text", "varchar(20)"]),
            (Kind::Text, false) => self.rng.pick(&["TEXT", "varchar(20)"]),
            (Kind::Decimal, true) => "numeric(8, 2)",
            (Kind::Decimal, false) => "REAL",
            (Kind::Boolean, true) => "boolean",
            (Kind::Boolean, false) => "BOOLEAN",
        }
    }

    fn kind(&mut self) -> Kind {
        *self.rng.pick(&[Kind::Integer, Kind::Text, Kind::Decimal, Kind::Boolean])
    }

    fn default(&mut self, kind: Kind) -> String {
        match kind {
            Kind::Integer => self.rng.pick(&["0", "1", "-1", "42"]).to_string(),
            Kind::Text => self.rng.pick(&["''", "'none'", "'n/a'"]).to_string(),
            Kind::Decimal => self.rng.pick(&["0", "1.5"]).to_string(),
            Kind::Boolean => match self.engine {
                Engine::Postgres => self.rng.pick(&["true", "false"]).to_string(),
                Engine::Sqlite => self.rng.pick(&["0", "1"]).to_string(),
            },
        }
    }

    /// A condition on `column`, for a check, or an index's predicate when `predicate`, which marks it used in one.
    fn condition(&mut self, column: &mut Column, predicate: bool) -> String {
        match predicate {
            true => column.in_predicate = true,
            false => column.in_check = true,
        }
        let name = &column.name;
        match column.kind {
            Kind::Integer | Kind::Decimal => match self.rng.below(4) {
                0 => format!("{name} > 0"),
                1 => format!("{name} BETWEEN 0 AND 100"),
                2 => format!("{name} IS NOT NULL"),
                _ => format!("({name} > 0 OR {name} < -10)"),
            },
            Kind::Text => match self.rng.below(3) {
                0 => format!("{name} <> ''"),
                1 => format!("{name} IN ('a', 'b')"),
                _ => format!("length({name}) < 20"),
            },
            Kind::Boolean => format!("{name} IS NOT NULL"),
        }
    }

    /// A condition on the column of `table` with key `key`, for a check or an index's predicate ([`Self::condition`]).
    fn condition_on(&mut self, table: usize, key: usize, predicate: bool) -> String {
        let at = self.tables[table].columns.iter().position(|c| c.key == key).unwrap_or(0);
        let mut column = self.tables[table].columns[at].clone();
        let condition = self.condition(&mut column, predicate);
        self.tables[table].columns[at] = column;
        condition
    }

    fn has_id(&self, table: usize) -> bool {
        self.tables[table].columns.iter().any(|c| c.name == "id")
    }

    fn table(&mut self) -> Option<usize> {
        (!self.tables.is_empty()).then(|| self.rng.below(self.tables.len()))
    }

    fn column_of(&mut self, table: usize) -> Option<Column> {
        let columns = &self.tables[table].columns;
        (!columns.is_empty()).then(|| columns[self.rng.below(columns.len())].clone())
    }

    /// A table other than `table` with an `id`, to reference: its key and name.
    fn target(&mut self, table: Option<usize>) -> Option<(usize, String)> {
        let targets: Vec<(usize, String)> = self
            .tables
            .iter()
            .enumerate()
            .filter(|(at, t)| Some(*at) != table && t.columns.iter().any(|c| c.name == "id"))
            .map(|(_, t)| (t.key, t.name.clone()))
            .collect();
        (!targets.is_empty()).then(|| self.rng.pick(&targets).clone())
    }

    fn action(&mut self) -> &'static str {
        self.rng.pick(&[
            "",
            " ON DELETE CASCADE",
            " ON DELETE SET NULL",
            " ON DELETE RESTRICT",
            " ON UPDATE CASCADE",
        ])
    }

    /// `CONSTRAINT <name> ` or nothing: a name `percent` times in a hundred, and always when the item, covering
    /// `covers` (by column key), is alike an unnamed one the table has and the generator avoids those.
    fn named(&mut self, table: usize, percent: u64, covers: &str) -> String {
        let alike = self.avoid.identical_constraints && self.tables[table].unnamed.iter().any(|(item, _)| item == covers);
        match alike || self.rng.chance(percent) {
            true => {
                let name = self.fresh("k");
                self.tables[table].names.push(name.clone());
                format!("CONSTRAINT {name} ")
            }
            false => {
                self.tables[table].unnamed.push((covers.to_owned(), false));
                String::new()
            }
        }
    }

    /// What an item covers, by column key, to tell one alike another: `unique 3,1`, `check 3 x > 0`.
    fn covers(&self, table: usize, kind: &str, columns: &[&str], rest: &str) -> String {
        let keys: Vec<String> = columns
            .iter()
            .map(|name| {
                let key = self.tables[table].columns.iter().find(|c| c.name == *name).map_or(0, |c| c.key);
                key.to_string()
            })
            .collect();
        format!("{kind} {} {rest}", keys.join(","))
    }

    fn create_table(&mut self) -> String {
        let unused: Vec<&str> = TABLE_NAMES
            .iter()
            .copied()
            .filter(|name| !self.tables.iter().any(|t| t.name == *name))
            // While a renamed table keeps a name's key, a new table under it would get another the generator doesn't
            // know of (`accounts_pkey1`).
            .filter(|name| {
                let key = format!("{name}_pkey");
                !(self.avoid.renamed_key && self.tables.iter().any(|t| t.implicit_key == key))
            })
            .collect();
        let name = self.rng.pick(&unused).to_string();
        let target = self.target(None);
        let key = self.key();
        self.tables.push(Table {
            key,
            name: name.clone(),
            columns: vec![],
            keyed: true,
            renamed: false,
            implicit_key: format!("{name}_pkey"),
            names: vec![],
            unnamed: vec![],
        });
        let at = self.tables.len() - 1;
        let mut parts = Vec::new();
        let id_type = match self.engine {
            Engine::Postgres => *self.rng.pick(&["serial", "bigint", "int"]),
            Engine::Sqlite => "INTEGER",
        };
        let inline_key = self.rng.chance(60);
        parts.push(format!("id {id_type}{}", if inline_key { " PRIMARY KEY" } else { " NOT NULL" }));
        let id = self.key();
        self.tables[at].columns.push(Column {
            key: id,
            name: "id".into(),
            kind: Kind::Integer,
            serial: id_type == "serial",
            in_check: false,
            in_predicate: false,
            references: None,
        });
        let count = 1 + self.rng.below(3);
        for _ in 0..count {
            let column = self.rng.pick(&COLUMN_NAMES).to_string();
            if self.tables[at].columns.iter().any(|c| c.name == column) {
                continue;
            }
            let first = self.tables[at].columns.len() == 1;
            let kind = if first && target.is_some() { Kind::Integer } else { self.kind() };
            let key = self.key();
            let mut column = Column {
                key,
                name: column,
                kind,
                serial: false,
                in_check: false,
                in_predicate: false,
                references: None,
            };
            self.tables[at].columns.push(column.clone());
            let mut definition = format!("{} {}", column.name, self.data_type(column.kind));
            if self.rng.chance(30) {
                definition.push_str(" NOT NULL");
            }
            if self.rng.chance(30) {
                let _ = write!(definition, " DEFAULT {}", self.default(column.kind));
            }
            if self.rng.chance(15) {
                let covers = self.covers(at, "unique", &[&column.name], "");
                let named = self.named(at, 0, &covers);
                let _ = write!(definition, " {named}UNIQUE");
            }
            if self.rng.chance(15) {
                let check = self.condition(&mut column, false);
                let covers = self.covers(at, "check", &[], &check);
                let named = self.named(at, 0, &covers);
                let _ = write!(definition, " {named}CHECK ({check})");
            }
            if column.kind == Kind::Integer
                && let Some((key, target)) = target.as_ref().filter(|_| self.rng.chance(40))
            {
                let action = self.action();
                let _ = write!(definition, " REFERENCES {target} (id){action}");
                column.references = Some(*key);
            }
            parts.push(definition);
            *self.tables[at].columns.last_mut().expect("the column") = column;
        }
        if !inline_key {
            let named = self.named(at, 50, "primary key");
            parts.push(format!("{named}PRIMARY KEY (id)"));
        }
        if self.rng.chance(25)
            && let Some(column) = self.column_of(at).filter(|c| c.name != "id")
        {
            let check = self.condition_on(at, column.key, false);
            let covers = self.covers(at, "check", &[], &check);
            let named = self.named(at, 50, &covers);
            parts.push(format!("{named}CHECK ({check})"));
        }
        if self.rng.chance(20)
            && let Some(column) = self.column_of(at).filter(|c| c.name != "id")
        {
            let covers = self.covers(at, "unique", &[&column.name, "id"], "");
            let named = self.named(at, 50, &covers);
            parts.push(format!("{named}UNIQUE ({}, id)", column.name));
        }
        format!("CREATE TABLE {name} (\n  {}\n);", parts.join(",\n  "))
    }

    fn add_column(&mut self, table: usize) -> String {
        let free: Vec<&str> = COLUMN_NAMES
            .iter()
            .copied()
            .filter(|name| !self.tables[table].columns.iter().any(|c| c.name == *name))
            .collect();
        let Some(name) = (!free.is_empty()).then(|| self.rng.pick(&free).to_string()) else {
            return self.create_index(table);
        };
        let key = self.key();
        let mut column = Column {
            key,
            name,
            kind: self.kind(),
            serial: false,
            in_check: false,
            in_predicate: false,
            references: None,
        };
        self.tables[table].columns.push(column.clone());
        let mut definition = format!("{} {}", column.name, self.data_type(column.kind));
        if self.rng.chance(30) {
            let _ = write!(definition, " NOT NULL DEFAULT {}", self.default(column.kind));
        } else if self.rng.chance(30) {
            let _ = write!(definition, " DEFAULT {}", self.default(column.kind));
        }
        if self.rng.chance(15) {
            let check = self.condition(&mut column, false);
            let covers = self.covers(table, "check", &[], &check);
            let named = self.named(table, 0, &covers);
            let _ = write!(definition, " {named}CHECK ({check})");
        }
        if self.engine == Engine::Postgres && self.rng.chance(15) {
            let covers = self.covers(table, "unique", &[&column.name], "");
            let named = self.named(table, 0, &covers);
            let _ = write!(definition, " {named}UNIQUE");
        }
        let owner = self.tables[table].name.clone();
        *self.tables[table].columns.last_mut().expect("the column") = column;
        format!("ALTER TABLE {owner} ADD COLUMN {definition};")
    }

    fn drop_column(&mut self, table: usize) -> String {
        let Some(column) = self.column_of(table) else {
            return self.add_column(table);
        };
        let owner = self.tables[table].name.clone();
        self.tables[table].columns.retain(|c| c.name != column.name);
        let cascade = if self.engine == Engine::Postgres && self.rng.chance(30) {
            " CASCADE"
        } else {
            ""
        };
        format!("ALTER TABLE {owner} DROP COLUMN {}{cascade};", column.name)
    }

    fn rename_column(&mut self, table: usize) -> String {
        let (checks, predicates) = (self.avoid.renamed_checks, self.avoid.renamed_predicates);
        let candidates: Vec<Column> = self.tables[table]
            .columns
            .iter()
            .filter(|c| !(checks && c.in_check || predicates && c.in_predicate))
            .cloned()
            .collect();
        if candidates.is_empty() {
            return self.add_column(table);
        }
        let column = self.rng.pick(&candidates).clone();
        let to = self.fresh(&format!("{}_", column.name));
        let owner = self.tables[table].name.clone();
        if let Some(c) = self.tables[table].columns.iter_mut().find(|c| c.key == column.key) {
            c.name.clone_from(&to);
        }
        // A check now reads with the new name, so one added later under it is alike.
        for (item, index) in &mut self.tables[table].unnamed {
            if !*index {
                *item = respelled(item, &column.name, &to);
            }
        }
        format!("ALTER TABLE {owner} RENAME COLUMN {} TO {to};", column.name)
    }

    fn rename_table(&mut self, table: usize) -> String {
        let from = self.tables[table].name.clone();
        let to = self.fresh(&format!("{from}_"));
        self.tables[table].name.clone_from(&to);
        self.tables[table].renamed = true;
        format!("ALTER TABLE {from} RENAME TO {to};")
    }

    fn alter_column(&mut self, table: usize) -> String {
        let Some(column) = self.column_of(table) else {
            return self.add_column(table);
        };
        let owner = self.tables[table].name.clone();
        // A primary key's column stays NOT NULL.
        let keyed = column.name == "id" && self.tables[table].keyed;
        let serial = column.serial && self.avoid.serial_defaults;
        let change = match self.rng.below(5) {
            1 if !keyed => "DROP NOT NULL".to_owned(),
            0 | 1 => "SET NOT NULL".to_owned(),
            _ if serial => "SET NOT NULL".to_owned(),
            2 => format!("SET DEFAULT {}", self.default(column.kind)),
            3 => "DROP DEFAULT".to_owned(),
            _ => {
                let data_type = self.data_type(column.kind);
                format!("TYPE {data_type}")
            }
        };
        format!("ALTER TABLE {owner} ALTER COLUMN {} {change};", column.name)
    }

    /// A name a constraint of `table` has, to drop or rename it by: one a statement gave, or one PostgreSQL gives a
    /// constraint declared without a name, but those the generator avoids.
    fn constraint_name(&mut self, table: usize) -> String {
        let owner = self.tables[table].name.clone();
        let mut names = Vec::new();
        let renamed = self.tables[table].renamed && self.avoid.renamed_key;
        // The model renames and drops an unnamed primary key by `<t>_pkey` (#1824).
        if !renamed {
            names.push(format!("{owner}_pkey"));
        }
        if !self.avoid.implicit_names {
            let column = self.column_of(table).map_or_else(|| "id".to_owned(), |c| c.name);
            names.extend(["key", "fkey", "check"].map(|suffix| format!("{owner}_{column}_{suffix}")));
        }
        names.extend(self.tables[table].names.clone());
        match names.is_empty() {
            true => self.fresh("k"),
            false => self.rng.pick(&names).clone(),
        }
    }

    fn add_constraint(&mut self, table: usize) -> String {
        let owner = self.tables[table].name.clone();
        let Some(column) = self.column_of(table) else {
            return self.add_column(table);
        };
        let keyable = !self.tables[table].keyed && self.has_id(table);
        let (covers, constraint) = match self.rng.below(4) {
            1 => {
                let check = self.condition_on(table, column.key, false);
                (self.covers(table, "check", &[], &check), format!("CHECK ({check})"))
            }
            2 if keyable => {
                self.tables[table].keyed = true;
                ("primary key".to_owned(), "PRIMARY KEY (id)".to_owned())
            }
            3 => match self.target(Some(table)) {
                Some((key, target)) if column.kind == Kind::Integer && column.name != "id" => {
                    let action = self.action();
                    if let Some(c) = self.tables[table].columns.iter_mut().find(|c| c.key == column.key) {
                        c.references = Some(key);
                    }
                    (
                        String::new(),
                        format!("FOREIGN KEY ({}) REFERENCES {target} (id){action}", column.name),
                    )
                }
                _ => (
                    self.covers(table, "unique", &[&column.name], ""),
                    format!("UNIQUE ({})", column.name),
                ),
            },
            _ => (
                self.covers(table, "unique", &[&column.name], ""),
                format!("UNIQUE ({})", column.name),
            ),
        };
        let named = self.named(table, 50, &covers);
        format!("ALTER TABLE {owner} ADD {named}{constraint};")
    }

    fn drop_constraint(&mut self, table: usize) -> String {
        let owner = self.tables[table].name.clone();
        let name = self.constraint_name(table);
        let key = name.ends_with("_pkey");
        if key {
            self.tables[table].keyed = false;
        }
        let if_exists = if self.rng.chance(30) { "IF EXISTS " } else { "" };
        let cascade = match !self.avoid.key_cascade && self.rng.chance(30) {
            true => " CASCADE",
            false => "",
        };
        format!("ALTER TABLE {owner} DROP CONSTRAINT {if_exists}{name}{cascade};")
    }

    fn rename_constraint(&mut self, table: usize) -> String {
        let owner = self.tables[table].name.clone();
        let from = self.constraint_name(table);
        let to = self.fresh("k");
        self.tables[table].names.push(to.clone());
        format!("ALTER TABLE {owner} RENAME CONSTRAINT {from} TO {to};")
    }

    fn create_index(&mut self, table: usize) -> String {
        let owner = self.tables[table].name.clone();
        let Some(column) = self.column_of(table) else {
            return format!("CREATE INDEX {} ON {owner} (id);", self.fresh("i"));
        };
        let unique = self.rng.chance(30);
        let order = if self.rng.chance(20) { " DESC" } else { "" };
        let mut listed = vec![column.name.clone()];
        if column.name != "id" && self.has_id(table) && self.rng.chance(30) {
            listed.push("id".to_owned());
        }
        let predicate = match self.rng.chance(35) {
            true => Some(self.condition_on(table, column.key, true)),
            false => None,
        };
        let names: Vec<&str> = listed.iter().map(String::as_str).collect();
        // The model gives unnamed indexes on the same columns one ID unless their predicates differ (it ignores their
        // order); steering around it doesn't look at predicates.
        let covers = self.covers(table, if unique { "unique" } else { "index" }, &names, "");
        // SQLite names every index; PostgreSQL makes one up for an index without one, unless one alike has no name.
        let alike = self.tables[table].unnamed.iter().any(|(item, index)| {
            *item == covers
                && match index {
                    true => self.avoid.unnamed_indexes,
                    false => self.avoid.identical_constraints,
                }
        });
        let name = match self.engine == Engine::Postgres && !alike && self.rng.chance(30) {
            true => {
                self.tables[table].unnamed.push((covers, true));
                String::new()
            }
            false => {
                let name = self.fresh("i");
                self.indexes.push(name.clone());
                format!("{name} ")
            }
        };
        let columns = format!(
            "{}{order}{}",
            listed[0],
            listed.get(1).map_or_else(String::new, |id| format!(", {id}"))
        );
        let predicate = predicate.map_or_else(String::new, |p| format!(" WHERE {p}"));
        let unique = if unique { "UNIQUE " } else { "" };
        format!("CREATE {unique}INDEX {name}ON {owner} ({columns}){predicate};")
    }

    fn drop_or_rename_index(&mut self) -> String {
        if self.indexes.is_empty() {
            return match self.table() {
                Some(table) => self.create_index(table),
                None => self.create_table(),
            };
        }
        let name = self.rng.pick(&self.indexes.clone()).clone();
        match self.engine == Engine::Postgres && self.rng.chance(40) {
            true => {
                let to = self.fresh("i");
                for index in &mut self.indexes {
                    if *index == name {
                        index.clone_from(&to);
                    }
                }
                format!("ALTER INDEX {name} RENAME TO {to};")
            }
            false => {
                self.indexes.retain(|index| *index != name);
                let if_exists = if self.rng.chance(30) { "IF EXISTS " } else { "" };
                format!("DROP INDEX {if_exists}{name};")
            }
        }
    }

    fn drop_table(&mut self, table: usize) -> String {
        let key = self.tables[table].key;
        let referenced = self
            .tables
            .iter()
            .any(|t| t.key != key && t.columns.iter().any(|c| c.references == Some(key)));
        if referenced && self.avoid.references_by_name {
            return self.create_index(table);
        }
        let name = self.tables.remove(table).name;
        let cascade = if self.engine == Engine::Postgres && self.rng.chance(40) {
            " CASCADE"
        } else {
            ""
        };
        format!("DROP TABLE {name}{cascade};")
    }

    /// The next statement.
    fn statement(&mut self) -> String {
        let Some(table) = self.table().filter(|_| self.tables.len() >= MAX_TABLES || !self.rng.chance(25)) else {
            return self.create_table();
        };
        let postgres = self.engine == Engine::Postgres;
        match self.rng.below(14) {
            0 | 1 => self.add_column(table),
            2 => self.drop_column(table),
            3 => self.rename_column(table),
            4 => self.rename_table(table),
            5 if postgres => self.alter_column(table),
            6 if postgres => self.add_constraint(table),
            7 if postgres => self.drop_constraint(table),
            8 if postgres => self.rename_constraint(table),
            9 | 10 => self.create_index(table),
            11 => self.drop_or_rename_index(),
            12 => self.drop_table(table),
            _ => self.create_index(table),
        }
    }

    /// A sequence of statements.
    fn script(seed: u64, engine: Engine, avoid: Avoid) -> Vec<String> {
        let mut generator = Generator::new(seed, engine, avoid);
        let count = STATEMENTS.0 + generator.rng.below(STATEMENTS.1 - STATEMENTS.0 + 1);
        (0..count).map(|_| generator.statement()).collect()
    }
}

/// The path of the divergence a script the database accepts but the model can't replay has.
const UNREPLAYED: &str = "(sql-schema doesn't replay it)";

/// Where the model and `database` disagree on `statements`, or why they aren't compared (the database rejects one): a
/// script the model can't replay is one divergence, at [`UNREPLAYED`].
fn divergences(engine: Engine, database: &mut Database, statements: &[String]) -> Result<Vec<Divergence>, String> {
    if statements.is_empty() {
        return Err("it has no statements".to_owned());
    }
    let sql = statements.join("\n") + "\n";
    let files = [("schema.sql".to_owned(), sql.clone())];
    let ran = database.runner.run_in_public(&files);
    if !ran.errors.is_empty() {
        return Err(format!("the database rejects a statement: {}", ran.errors.join("; ")));
    }
    let directory = tempfile::tempdir().expect("a temporary directory");
    std::fs::write(directory.path().join("schema.sql"), &sql).expect("the script");
    let inputs = json!({"schema": "schema.sql", "dialect": engine.name()});
    let replayed = match model::replay(directory.path(), inputs) {
        Ok(replayed) => replayed,
        Err(error) => {
            return Ok(vec![Divergence {
                path: UNREPLAYED.to_owned(),
                model: Some(error),
                database: None,
            }]);
        }
    };
    assert_eq!(replayed.dialect, dialect(engine));
    assert_eq!(replayed.files, files, "the model applies the script as written");
    Ok(compare(&model::shape(&replayed.extraction), &ran.shape, engine))
}

/// `statements` with every statement dropped that the divergence at `path` doesn't need: from the last back, since a
/// statement can only go once those that use what it makes have, over again until none goes.
fn minimize(engine: Engine, database: &mut Database, statements: Vec<String>, path: &str) -> Vec<String> {
    let mut kept = statements;
    loop {
        let before = kept.len();
        for at in (0..kept.len()).rev() {
            let mut fewer = kept.clone();
            fewer.remove(at);
            if divergences(engine, database, &fewer).is_ok_and(|found| found.iter().any(|d| d.path == path)) {
                kept = fewer;
            }
        }
        if kept.len() == before {
            return kept;
        }
    }
}

/// The seeds to explore: one named seed, else the fixed ones and as many new ones as [`RANDOM`] says.
fn seeds() -> Vec<u64> {
    if let Some(seed) = named_seed() {
        return vec![seed];
    }
    let random = std::env::var(RANDOM)
        .ok()
        .and_then(|count| count.parse::<u64>().ok())
        .unwrap_or(RANDOM_SEEDS);
    let start = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_nanos() as u64);
    let mut fresh = Rng(start);
    (1..=FIXED_SEEDS).chain((0..random).map(|_| fresh.next())).collect()
}

/// The one seed [`SEED`] names, to replay.
fn named_seed() -> Option<u64> {
    let seed = std::env::var(SEED).ok()?;
    Some(
        seed.trim()
            .parse::<u64>()
            .unwrap_or_else(|_| panic!("{SEED}={seed} isn't a seed: a whole number")),
    )
}

/// The test that explores `engine`'s sequences, to replay a seed in: each engine generates its own sequence from a
/// seed, so the other's could fail for an unrelated reason.
fn replay(engine: Engine) -> String {
    format!("{}_agrees_with_the_model_on_generated_ddl", engine.name())
}

/// Explores generated sequences in `database`: what it found, minimized, or nothing. A seed [`SEED`] names whose
/// sequence isn't compared (the database rejects a statement) fails too, saying why: replaying it checked nothing.
pub fn explore(engine: Engine, database: &mut Database) -> String {
    let seeds = seeds();
    let mut message = String::new();
    let mut valid = 0;
    for seed in &seeds {
        let statements = Generator::script(*seed, engine, Avoid::listed(engine));
        let found = match divergences(engine, database, &statements) {
            Ok(found) => found,
            Err(reason) if named_seed().is_some() => {
                let _ = writeln!(
                    message,
                    "\nseed {seed} in {} compares nothing: {reason}. Its statements:\n\n{}",
                    database.shown,
                    statements.join("\n")
                );
                continue;
            }
            Err(_) => continue,
        };
        valid += 1;
        let Some(first) = found.first() else { continue };
        let path = first.path.clone();
        let minimal = minimize(engine, database, statements, &path);
        let _ = writeln!(
            message,
            "\nseed {seed} in {}: the model and the database disagree, minimized to:\n\n{}\n",
            database.shown,
            minimal.join("\n")
        );
        for divergence in divergences(engine, database, &minimal).unwrap_or_default() {
            let _ = writeln!(message, "  {divergence}");
        }
        let _ = writeln!(
            message,
            "\n  {SEED}={seed} cargo test -p projections-extractor-sql-schema --test databases {} runs it again; a \
             script in tests/databases/cases keeps it",
            replay(engine)
        );
    }
    if !message.is_empty() {
        return format!("Generated DDL in {} (tests/databases/generate.rs):{message}", database.shown);
    }
    eprintln!(
        "{}: {valid} of {} generated sequences run in the database, and agree with the model",
        database.shown,
        seeds.len()
    );
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_table_never_takes_a_name_whose_key_a_renamed_table_keeps() {
        for seed in 0..200 {
            let avoid = Avoid {
                renamed_key: true,
                ..Avoid::default()
            };
            let mut generator = Generator::new(seed, Engine::Postgres, avoid);
            generator.create_table();
            let first = generator.tables[0].name.clone();
            generator.rename_table(0);
            generator.create_table();
            assert_ne!(generator.tables[1].name, first, "seed {seed}");
        }
    }

    #[test]
    fn a_renamed_column_s_checks_read_with_its_new_name() {
        assert_eq!(
            respelled("check  owner_id IS NOT NULL", "owner_id", "owner_id_9"),
            "check  owner_id_9 IS NOT NULL"
        );
        assert_eq!(respelled("check  owner_id_9 > 0", "owner_id", "x"), "check  owner_id_9 > 0");
        let avoid = Avoid {
            identical_constraints: true,
            ..Avoid::default()
        };
        let mut generator = Generator::new(1, Engine::Postgres, avoid);
        generator.create_table();
        generator.tables[0].columns = vec![Column {
            key: 99,
            name: "owner_id".to_owned(),
            kind: Kind::Integer,
            serial: false,
            in_check: true,
            in_predicate: false,
            references: None,
        }];
        generator.tables[0].unnamed = vec![("check  owner_id IS NOT NULL".to_owned(), false)];
        generator.rename_column(0);
        let renamed = generator.tables[0].columns[0].name.clone();
        let covers = generator.covers(0, "check", &[], &format!("{renamed} IS NOT NULL"));
        assert!(!generator.named(0, 0, &covers).is_empty(), "{covers}");
    }
}
