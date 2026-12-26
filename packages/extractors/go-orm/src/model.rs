//! The models the code registers, as tables: each registered struct resolved through its file's imports, its fields
//! (and embedded structs' fields) read as columns, keys and indexes by its ORM's tags and naming, and GORM's
//! associations.

use crate::naming::{self, Mapper};
use crate::read::{Field, File, MapperTarget, Orm, Struct, declares};
use crate::tags::{self, Spec};
use std::collections::{BTreeMap, BTreeSet};

/// A struct's identity: its package's directory and its name.
pub type Key = (String, String);

#[derive(Clone, Debug, PartialEq)]
pub struct Column {
    pub name: String,
    /// The Go field it is read from (`Owner.ID` for an embedded struct's).
    pub field: String,
    /// The field's Go type as written.
    pub r#type: String,
    pub sql_type: Option<String>,
    pub primary_key: bool,
    pub auto_increment: bool,
    pub nullable: Option<bool>,
    pub default: Option<String>,
    pub role: Option<&'static str>,
    pub source: String,
    pub line: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Index {
    pub name: Option<String>,
    pub unique: bool,
    pub columns: Vec<String>,
    pub source: String,
    pub line: usize,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Shape {
    /// One `T` or `*T`: GORM's belongs-to, or has-one when the key is on the other model.
    One,
    /// `[]T`: GORM's has-many, or many-to-many with a `many2many` join table.
    Many,
}

/// A GORM association field.
#[derive(Clone, Debug, PartialEq)]
pub struct Association {
    pub field: String,
    pub shape: Shape,
    pub target: Key,
    pub spec: Spec,
    pub source: String,
    pub line: usize,
}

#[derive(Clone, Debug)]
pub struct Model {
    pub key: Key,
    pub orm: Orm,
    pub table: String,
    /// Whether a `TableName()` method names the table, rather than the ORM's naming.
    pub named: bool,
    /// The table as its `TableName()` or the ORM's naming names it, before any stage renames it: a `<name>_id` column
    /// is linked to the table by this name too, so a team's naming strategy keeps the foreign keys inferred.
    pub given: String,
    pub columns: Vec<Column>,
    pub indexes: Vec<Index>,
    pub associations: Vec<Association>,
    pub source: String,
    pub line: usize,
}

impl Model {
    /// The Go type, `<package>.<Name>`, by its directory's last segment.
    pub fn go_type(&self) -> String {
        let package = self.key.0.rsplit('/').next().unwrap_or(&self.key.0);
        if package.is_empty() {
            self.key.1.clone()
        } else {
            format!("{package}.{}", self.key.1)
        }
    }

    pub fn column_of_field(&self, field: &str) -> Option<&Column> {
        self.columns.iter().find(|column| column.field == field)
    }

    /// Its primary key, when it is one column.
    pub fn key_column(&self) -> Option<&Column> {
        let mut keys = self.columns.iter().filter(|column| column.primary_key);
        match (keys.next(), keys.next()) {
            (Some(key), None) => Some(key),
            _ => None,
        }
    }
}

/// Every model and what couldn't be resolved: each `(file, line, why)`.
pub struct Models {
    pub models: Vec<Model>,
    pub unresolved: Vec<(String, usize, String)>,
}

/// Go types that hold one value, though they are structs: never an association or embedded table.
const VALUE_TYPES: [&str; 6] = [
    "time.Time",
    "sql.NullString",
    "sql.NullInt64",
    "sql.NullTime",
    "decimal.Decimal",
    "gorm.DeletedAt",
];

/// The fields GORM's embedded `gorm.Model` adds: name, type, primary key, role and whether it is indexed.
const GORM_MODEL: [(&str, &str, bool, Option<&str>, bool); 4] = [
    ("ID", "uint", true, None, false),
    ("CreatedAt", "time.Time", false, Some("created"), false),
    ("UpdatedAt", "time.Time", false, Some("updated"), false),
    ("DeletedAt", "gorm.DeletedAt", false, Some("deleted"), true),
];

/// The column a model's key defaults to when no field is tagged as one.
const DEFAULT_KEY: &str = "id";

/// A Go module: its directory in the repository (`""` at the root) and its module path, from its `go.mod`.
#[derive(Clone, Debug, PartialEq)]
pub struct Module {
    pub directory: String,
    pub path: String,
}

/// The directory of the package an import path names: under the module whose path it starts with (the longest
/// such), else the directory of `directories` the import path ends with, the longest such.
pub(crate) fn package_directory(path: &str, modules: &[Module], directories: &BTreeSet<&str>) -> Option<String> {
    let module = modules
        .iter()
        .filter(|module| path == module.path || path.starts_with(&format!("{}/", module.path)))
        .max_by_key(|module| module.path.len());
    if let Some(module) = module {
        let inner = path[module.path.len()..].trim_start_matches('/');
        return Some(match (module.directory.as_str(), inner) {
            ("", inner) => inner.to_owned(),
            (directory, "") => directory.to_owned(),
            (directory, inner) => format!("{directory}/{inner}"),
        });
    }
    directories
        .iter()
        .filter(|directory| !directory.is_empty() && (path == **directory || path.ends_with(&format!("/{directory}"))))
        .max_by_key(|directory| directory.len())
        .map(|directory| (*directory).to_owned())
}

struct Resolver<'a> {
    structs: BTreeMap<Key, (&'a File, &'a Struct)>,
    /// Each `TableName()` method's table, by its package's directory and its receiver, whichever file declares it.
    table_names: BTreeMap<Key, String>,
    directories: BTreeSet<&'a str>,
    modules: &'a [Module],
    tables: Mapper,
    columns: Mapper,
    singular: bool,
    registered: BTreeMap<Key, Orm>,
}

/// xorm's table and column mappers, as the code sets them: `SetMapper` sets both, `SetTableMapper` and
/// `SetColumnMapper` one each; a later call wins. `SnakeMapper`, xorm's default, for either the code doesn't set.
fn mappers(files: &[File]) -> (Mapper, Mapper) {
    let (mut tables, mut columns) = (Mapper::Snake, Mapper::Snake);
    for (target, name) in files.iter().flat_map(|file| &file.mappers) {
        let Some(mapper) = Mapper::named(name) else {
            continue;
        };
        if matches!(target, MapperTarget::Tables | MapperTarget::Both) {
            tables = mapper;
        }
        if matches!(target, MapperTarget::Columns | MapperTarget::Both) {
            columns = mapper;
        }
    }
    (tables, columns)
}

pub fn models(files: &[File], modules: &[Module]) -> Models {
    let (tables, columns) = mappers(files);
    let mut resolver = Resolver {
        structs: BTreeMap::new(),
        table_names: BTreeMap::new(),
        directories: files.iter().map(|file| file.directory.as_str()).collect(),
        modules,
        tables,
        columns,
        singular: files.iter().any(|file| file.singular_tables),
        registered: BTreeMap::new(),
    };
    for file in files {
        for declared in &file.structs {
            resolver
                .structs
                .insert((file.directory.clone(), declared.name.clone()), (file, declared));
        }
        for (receiver, (table, _)) in &file.table_names {
            resolver
                .table_names
                .insert((file.directory.clone(), receiver.clone()), table.clone());
        }
    }
    let mut unresolved = Vec::new();
    let mut order = Vec::new();
    let declares = declares(files);
    for file in files {
        unresolved.extend(file.unnamed_registries.iter().map(|line| {
            (
                file.path.clone(),
                *line,
                "calls RegisterModel with no model named as new(T), &T{} or T{}, so its models aren't read".to_owned(),
            )
        }));
        for registration in file.registrations.iter().filter(|registration| declares(registration)) {
            match resolver.resolve(file, registration.qualifier.as_deref(), &registration.name) {
                Some(key) if resolver.structs.contains_key(&key) => {
                    if !resolver.registered.contains_key(&key) {
                        order.push(key.clone());
                    }
                    resolver.registered.entry(key).or_insert(registration.orm);
                }
                _ => unresolved.push((
                    file.path.clone(),
                    registration.line,
                    format!(
                        "registers {}, which no Go file read declares as a struct",
                        registration
                            .qualifier
                            .as_ref()
                            .map_or(registration.name.clone(), |q| format!("{q}.{}", registration.name))
                    ),
                )),
            }
        }
    }
    let models = order.iter().map(|key| resolver.model(key, &mut unresolved)).collect();
    Models { models, unresolved }
}

impl Resolver<'_> {
    /// The struct a type name in `file` names: in its own package, or the imported package `qualifier` names.
    fn resolve(&self, file: &File, qualifier: Option<&str>, name: &str) -> Option<Key> {
        let Some(qualifier) = qualifier else {
            return Some((file.directory.clone(), name.to_owned()));
        };
        let path = file.imports.get(qualifier)?;
        Some((package_directory(path, self.modules, &self.directories)?, name.to_owned()))
    }

    fn model(&self, key: &Key, unresolved: &mut Vec<(String, usize, String)>) -> Model {
        let (file, declared) = self.structs[key];
        let orm = self.orm_of(declared).unwrap_or(self.registered[key]);
        let mut model = Model {
            key: key.clone(),
            orm,
            table: String::new(),
            named: false,
            given: String::new(),
            columns: Vec::new(),
            indexes: Vec::new(),
            associations: Vec::new(),
            source: file.path.clone(),
            line: declared.line,
        };
        let mut indexes: Vec<(Option<String>, bool, String, String, usize)> = Vec::new();
        self.fields(
            file,
            declared,
            orm,
            "",
            "",
            &mut model,
            &mut indexes,
            unresolved,
            &mut BTreeSet::new(),
        );
        model.table = self.table_name(key, orm, &mut model.named);
        model.given = model.table.clone();
        // A model with no key tagged keys `id`.
        if !model.columns.iter().any(|column| column.primary_key)
            && let Some(column) = model.columns.iter_mut().find(|column| column.name == DEFAULT_KEY)
        {
            column.primary_key = true;
        }
        for column in model.columns.iter_mut().filter(|column| column.primary_key) {
            column.nullable = Some(false);
        }
        model.indexes = group_indexes(indexes);
        model
    }

    /// The ORM a struct's tags are written for, when any are.
    fn orm_of(&self, declared: &Struct) -> Option<Orm> {
        declared
            .fields
            .iter()
            .filter_map(|field| field.tag.as_deref())
            .find_map(tags::orm_of)
    }

    /// Its table: what its `TableName()` method returns, else the ORM's name for it.
    fn table_name(&self, key: &Key, orm: Orm, named: &mut bool) -> String {
        if let Some(table) = self.table_names.get(key) {
            *named = true;
            return table.clone();
        }
        match orm {
            Orm::Xorm => self.tables.map(&key.1),
            Orm::Gorm if self.singular => naming::gorm(&key.1),
            Orm::Gorm => naming::plural(&naming::gorm(&key.1)),
        }
    }

    fn column_name(&self, orm: Orm, field: &str) -> String {
        match orm {
            Orm::Xorm => self.columns.map(field),
            Orm::Gorm => naming::gorm(field),
        }
    }

    /// Reads `declared`'s fields into `model`, an embedded struct's (`path` the fields leading to it, `prefix` its
    /// columns' prefix) as its own.
    #[allow(clippy::too_many_arguments)]
    fn fields(
        &self,
        file: &File,
        declared: &Struct,
        orm: Orm,
        path: &str,
        prefix: &str,
        model: &mut Model,
        indexes: &mut Vec<(Option<String>, bool, String, String, usize)>,
        unresolved: &mut Vec<(String, usize, String)>,
        seen: &mut BTreeSet<Key>,
    ) {
        for field in &declared.fields {
            let spec = tags::spec(field.tag.as_deref(), orm);
            if spec.skip {
                continue;
            }
            let base = base_type(&field.r#type);
            if flattens(orm, field, &spec) {
                self.embedded(file, field, &spec, orm, path, prefix, model, indexes, unresolved, seen);
                continue;
            }
            for name in field_names(field)
                .iter()
                .filter(|name| name.starts_with(|c: char| c.is_ascii_uppercase()))
            {
                if let Some(target) = self.association_target(file, orm, &spec, &base) {
                    model.associations.push(Association {
                        field: name.clone(),
                        shape: if field.r#type.trim_start_matches('*').starts_with("[]") {
                            Shape::Many
                        } else {
                            Shape::One
                        },
                        target,
                        spec: spec.clone(),
                        source: file.path.clone(),
                        line: field.line,
                    });
                    continue;
                }
                let column = format!("{prefix}{}", spec.name.clone().unwrap_or_else(|| self.column_name(orm, name)));
                let nullable = spec
                    .nullable
                    .or_else(|| (orm == Orm::Gorm && field.r#type.starts_with('*')).then_some(true));
                for (index, unique) in &spec.indexes {
                    indexes.push((index.clone(), *unique, column.clone(), file.path.clone(), field.line));
                }
                model.columns.push(Column {
                    name: column,
                    field: format!("{path}{name}"),
                    r#type: field.r#type.clone(),
                    sql_type: spec.sql_type.clone(),
                    primary_key: spec.primary_key,
                    auto_increment: spec.auto_increment,
                    nullable,
                    default: spec.default.clone(),
                    role: spec.role,
                    source: file.path.clone(),
                    line: field.line,
                });
            }
        }
    }

    /// An embedded struct's fields, as the table's own: GORM's `gorm.Model`, or a struct the repository declares.
    #[allow(clippy::too_many_arguments)]
    fn embedded(
        &self,
        file: &File,
        field: &Field,
        spec: &Spec,
        orm: Orm,
        path: &str,
        prefix: &str,
        model: &mut Model,
        indexes: &mut Vec<(Option<String>, bool, String, String, usize)>,
        unresolved: &mut Vec<(String, usize, String)>,
        seen: &mut BTreeSet<Key>,
    ) {
        let base = base_type(&field.r#type);
        let prefix = format!("{prefix}{}", spec.prefix.clone().unwrap_or_default());
        if base == "gorm.Model" {
            for (name, r#type, primary_key, role, indexed) in GORM_MODEL {
                let column = format!("{prefix}{}", naming::gorm(name));
                if indexed {
                    indexes.push((None, false, column.clone(), file.path.clone(), field.line));
                }
                model.columns.push(Column {
                    name: column,
                    field: format!("{path}{name}"),
                    r#type: r#type.to_owned(),
                    sql_type: None,
                    primary_key,
                    auto_increment: primary_key,
                    nullable: None,
                    default: None,
                    role,
                    source: file.path.clone(),
                    line: field.line,
                });
            }
            return;
        }
        let (qualifier, name) = base.split_once('.').map_or((None, base.as_str()), |(q, n)| (Some(q), n));
        let found = self
            .resolve(file, qualifier, name)
            .and_then(|key| Some((self.structs.get(&key)?, key)));
        let Some((&(inner_file, inner), key)) = found else {
            unresolved.push((
                file.path.clone(),
                field.line,
                format!("embeds {base}, which no Go file read declares"),
            ));
            return;
        };
        if !seen.insert(key.clone()) {
            return;
        }
        let path = match field.names.first() {
            Some(name) => format!("{path}{name}."),
            None => path.to_owned(),
        };
        self.fields(inner_file, inner, orm, &path, &prefix, model, indexes, unresolved, seen);
        seen.remove(&key);
    }

    /// The registered model a GORM field's base type names, when it is one and GORM reads the field as an
    /// association: not when its tag gives it a type or a serializer, which GORM stores in one column.
    fn association_target(&self, file: &File, orm: Orm, spec: &Spec, base: &str) -> Option<Key> {
        if orm != Orm::Gorm || spec.typed() || VALUE_TYPES.contains(&base) {
            return None;
        }
        let (qualifier, name) = base.split_once('.').map_or((None, base), |(q, n)| (Some(q), n));
        let key = self.resolve(file, qualifier, name)?;
        self.registered.contains_key(&key).then_some(key)
    }
}

/// Whether the ORM reads a field's struct as the table's own columns. xorm does only for `extends`: any other field,
/// embedded or not, is one column (a struct tagged `JSON` is stored encoded in it). GORM does for `embedded` and for
/// every embedded field.
fn flattens(orm: Orm, field: &Field, spec: &Spec) -> bool {
    spec.embed || (field.names.is_empty() && orm == Orm::Gorm)
}

/// A field's names: an embedded field's is its type's name without package or pointer (`*db.Config` is `Config`).
fn field_names(field: &Field) -> Vec<String> {
    if !field.names.is_empty() {
        return field.names.clone();
    }
    let base = base_type(&field.r#type);
    vec![base.rsplit('.').next().unwrap_or(&base).to_owned()]
}

/// A field type without pointers and slices: `[]*Order` is `Order`.
fn base_type(r#type: &str) -> String {
    r#type.trim_start_matches(['*', '[', ']']).to_owned()
}

/// Indexes from each column's tag: those sharing a name are one, in field order; an unnamed one is its column's own.
fn group_indexes(entries: Vec<(Option<String>, bool, String, String, usize)>) -> Vec<Index> {
    let mut indexes: Vec<Index> = Vec::new();
    for (name, unique, column, source, line) in entries {
        match indexes.iter_mut().find(|index| name.is_some() && index.name == name) {
            Some(index) => {
                index.unique |= unique;
                index.columns.push(column);
            }
            None => indexes.push(Index {
                name,
                unique,
                columns: vec![column],
                source,
                line,
            }),
        }
    }
    indexes
}
