//! The resolved data model: models, fields, enums, relations and indexes.

use crate::parse::{Arg, Arity, Block, Span};
use serde_json::Value;

#[derive(Debug, Default)]
pub struct Schema {
    pub provider: Option<String>,
    pub enums: Vec<Enum>,
    pub models: Vec<Model>,
}

#[derive(Debug)]
pub struct Enum {
    pub name: String,
    pub db_name: Option<String>,
    /// The database schema (`@@schema`), with multiSchema.
    pub namespace: Option<String>,
    /// Value names and their database names.
    pub values: Vec<(String, Option<String>)>,
    /// Original contract values when any member is non-string, in `values` order. When present, drawing uses these
    /// values; a stage changing the members must keep both lists in sync. `None` for schema enums.
    pub stored_values: Option<Vec<Value>>,
    pub span: Span,
    /// Its documentation comments.
    pub docs: Vec<String>,
}

impl Enum {
    pub fn database_name(&self) -> &str {
        self.db_name.as_deref().unwrap_or(&self.name)
    }
}

#[derive(Debug)]
pub struct Model {
    pub name: String,
    /// Whether this is a `view` block rather than a `model`.
    pub view: bool,
    pub db_name: Option<String>,
    pub namespace: Option<String>,
    pub ignored: bool,
    pub fields: Vec<ModelField>,
    pub indexes: Vec<Index>,
    pub span: Span,
    /// Its documentation comments.
    pub docs: Vec<String>,
}

impl Model {
    pub fn database_name(&self) -> &str {
        self.db_name.as_deref().unwrap_or(&self.name)
    }
    pub fn field(&self, name: &str) -> Option<&ModelField> {
        self.fields.iter().find(|field| field.name == name)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Kind {
    Scalar(String),
    /// Index into [`Schema::enums`].
    Enum(usize),
    /// Index into [`Schema::models`].
    Relation(usize),
    Composite,
    Unsupported,
}

#[derive(Debug)]
pub struct ModelField {
    pub name: String,
    pub db_name: Option<String>,
    pub kind: Kind,
    pub arity: Arity,
    pub ignored: bool,
    pub default: Option<Value>,
    pub native_type: Option<(String, Vec<String>)>,
    pub updated_at: bool,
    pub relation: Option<Relation>,
    /// The `@relation` arguments of a relation field, resolved with all models.
    pub(super) relation_args: Option<Vec<Arg>>,
    pub span: Span,
    /// Its documentation comments.
    pub docs: Vec<String>,
}

impl ModelField {
    pub fn database_name(&self) -> &str {
        self.db_name.as_deref().unwrap_or(&self.name)
    }
    /// Whether the field is a database column in the extraction.
    pub fn is_column(&self) -> bool {
        !self.ignored && matches!(self.kind, Kind::Scalar(_) | Kind::Enum(_))
    }
}

#[derive(Debug, Default)]
pub struct Relation {
    pub name: String,
    pub fields: Vec<String>,
    pub references: Vec<String>,
    pub on_delete: Option<String>,
    pub on_update: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IndexKind {
    Id,
    Unique,
    Normal,
    Fulltext,
}

/// A primary key, unique constraint or index. More fields may come, so build one with [`Index::new`] and set the rest.
#[derive(Debug)]
#[non_exhaustive]
pub struct Index {
    pub kind: IndexKind,
    pub db_name: Option<String>,
    pub fields: Vec<IndexField>,
    pub algorithm: Option<String>,
    pub clustered: Option<bool>,
    pub span: Span,
    /// A Prisma 8 contract's index that Prisma named itself: the prefix it hashed into the name (`orders_placed_at_idx`
    /// of `orders_placed_at_idx_3f9a0c21`). Such an index is identified by its columns with their orders and its
    /// qualifiers ([`Index::method`], [`Index::options`], [`Index::predicate`]), or by its [`Index::expression`] in place
    /// of columns, as Prisma identifies it (two with one prefix and different content are two indexes).
    pub prefix: Option<String>,
    /// A Prisma 8 contract's index type as the contract writes it (`hash`, `fullText`).
    pub method: Option<String>,
    /// A partial index's predicate, the SQL of its `where:`.
    pub predicate: Option<String>,
    /// An expression index's SQL, in place of fields.
    pub expression: Option<String>,
    /// A Prisma 8 contract's options of the index's type (`{"fillfactor": "70"}`), as the contract writes them.
    pub options: Option<Value>,
}

impl Index {
    /// An index of `kind` declared at `span`, with no name, fields, algorithm or Prisma 8 qualifiers yet.
    ///
    /// ```
    /// use projections_extractor_prisma::{Index, IndexKind, Span};
    ///
    /// let mut index = Index::new(IndexKind::Normal, Span { file: 0, line: 1 });
    /// index.db_name = Some("posts_slug".to_owned());
    /// assert!(index.fields.is_empty());
    /// ```
    pub fn new(kind: IndexKind, span: Span) -> Self {
        Index {
            kind,
            db_name: None,
            fields: Vec::new(),
            algorithm: None,
            clustered: None,
            span,
            prefix: None,
            method: None,
            predicate: None,
            expression: None,
            options: None,
        }
    }
}

#[derive(Debug)]
pub struct IndexField {
    /// The Prisma field name.
    pub name: String,
    /// `asc` or `desc`, with a Prisma 8 nulls placement after it when the index gives one (`desc nulls last`, `nulls
    /// first`).
    pub sort: Option<&'static str>,
    pub length: Option<u64>,
    pub operator_class: Option<String>,
}

/// One schema file's blocks, with its repository-relative path.
#[derive(Clone, Debug)]
pub struct File {
    pub path: String,
    pub blocks: Vec<Block>,
}
