use crate::Database;
use anyhow::{Result, bail};

/// Finds the migrations folder and reads its snapshots.
pub const PASS_FILES: &str = "files";
/// Reconstructs the DDL rows for the latest migration.
pub const PASS_ROWS: &str = "rows";
/// Builds the typed [`Schema`](crate::Schema) that custom passes can edit.
pub const PASS_SCHEMA: &str = "schema";
/// Emits `database/v0` entities and relationships.
pub const PASS_ENTITIES: &str = "entities";

type Run = dyn Fn(&mut Database) -> Result<()>;

pub struct Pass {
    pub name: String,
    run: Box<Run>,
    failure: Option<String>,
}

impl Pass {
    pub fn new(name: &str, run: impl Fn(&mut Database) -> Result<()> + 'static) -> Self {
        Pass {
            name: name.to_owned(),
            run: Box::new(run),
            failure: None,
        }
    }

    pub(crate) fn run(&self, database: &mut Database) -> Result<()> {
        (self.run)(database)
    }
}

#[derive(Default)]
pub struct Passes(pub Vec<Pass>);

impl Passes {
    fn index(&self, name: &str) -> Option<usize> {
        self.0.iter().position(|pass| pass.failure.is_none() && pass.name == name)
    }

    fn missing(mut self, place: &str, name: &str) -> Self {
        if self.0.iter().any(|pass| pass.failure.is_some()) {
            return self;
        }
        let names: Vec<&str> = self.0.iter().map(|pass| pass.name.as_str()).collect();
        let failure = format!(
            "the composition was to run a pass {place} `{name}`, which it doesn't have; its passes are {}",
            names.join(", ")
        );
        let message = failure.clone();
        let pass = Pass::new(&format!("missing {name}"), move |_| bail!("{message}"));
        self.0.insert(
            0,
            Pass {
                failure: Some(failure),
                ..pass
            },
        );
        self
    }

    /// Reports the first missing pass before any input is read.
    pub fn check(&self) -> Result<()> {
        match self.0.iter().find_map(|pass| pass.failure.as_deref()) {
            Some(failure) => bail!("{failure}"),
            None => Ok(()),
        }
    }

    pub fn before(mut self, name: &str, add: impl IntoIterator<Item = Pass>) -> Self {
        let Some(at) = self.index(name) else {
            return self.missing("before", name);
        };
        self.0.splice(at..at, add);
        self
    }

    pub fn after(mut self, name: &str, add: impl IntoIterator<Item = Pass>) -> Self {
        let Some(at) = self.index(name) else {
            return self.missing("after", name);
        };
        self.0.splice(at + 1..at + 1, add);
        self
    }

    pub fn replace(mut self, name: &str, with: Pass) -> Self {
        let Some(at) = self.index(name) else {
            return self.missing("in place of", name);
        };
        self.0[at] = with;
        self
    }

    pub fn without(mut self, name: &str) -> Self {
        let Some(at) = self.index(name) else {
            return self.missing("without", name);
        };
        self.0.remove(at);
        self
    }
}

pub fn defaults() -> Passes {
    Passes(vec![
        Pass::new(PASS_FILES, |database| database.read_files()),
        Pass::new(PASS_ROWS, |database| database.read_rows()),
        Pass::new(PASS_SCHEMA, |database| database.read_schema()),
        Pass::new(PASS_ENTITIES, |database| database.draw()),
    ])
}
