//! Which of the calls the reader found are made on an ORM. A `Sync`, `Sync2` or `AutoMigrate` call, or one that sets
//! xorm's mappers, counts only when what it's called on is provably a value of that ORM's package, followed step by
//! step from the name declared in the nearest block around the call, or its package: a name declared with one of the ORM's types
//! (`x *xorm.Engine`) or assigned from an expression that is one (`gorm.Open(…)`, `x.NewSession()`), a field or method
//! of the struct type a name is declared with (`s.db` for `s *Store`, whose `db` is a `*gorm.DB`), a struct that embeds
//! one of the ORM's types, or a value or function a repository package declares (`database.DB`). A `RegisterModel`
//! call counts only when the package it names (its own, or the one it's qualified by) declares that function and
//! imports xorm, as a wrapper that keeps the list of xorm models does. A call on anything else (a plain function of
//! another package such as `localproxycfg.Sync`, or a value whose type the source read doesn't declare) declares
//! nothing.

use crate::model::{Module, package_directory};
use crate::read::{Binding, Bound, Call, File, Orm, REGISTRY, Scope, Step, Type};
use std::collections::{BTreeMap, BTreeSet};

/// What an expression is, as far as an ORM goes.
#[derive(Clone, Debug, PartialEq)]
enum Value {
    /// Something not provably an ORM's, nor a struct the source declares.
    Unknown,
    /// A value of an ORM's types, or obtained from one.
    Orm(Orm),
    /// An ORM's own package.
    OrmPackage(Orm),
    /// Another imported package, by its directory when it's the repository's.
    Package(Option<String>),
    /// A value of a named type: its package's directory and its name.
    Struct(String, String),
}

/// What one package (a directory) declares, across its files.
#[derive(Default)]
struct Package {
    /// Its package-level variables.
    values: BTreeMap<String, Value>,
    /// What its functions return, by name.
    functions: BTreeMap<String, Value>,
    /// What its methods return, by receiver type and name.
    methods: BTreeMap<(String, String), Value>,
    /// Its struct fields, by struct and name.
    fields: BTreeMap<(String, String), Value>,
    /// The ORM type each struct that embeds one embeds.
    embeds: BTreeMap<String, Orm>,
    /// The ORMs its files import.
    orms: BTreeSet<Orm>,
    declares_registry: bool,
}

/// Where an expression is: its block and its position in its file's tokens.
#[derive(Clone, Copy)]
struct Site {
    scope: Scope,
    position: usize,
}

struct Packages<'a> {
    packages: BTreeMap<&'a str, Package>,
    /// Each declaration of a name in a block, by its file's index, the block's and the name, at the position it's
    /// declared: its value, `None` when it can't be followed. It hides the same name outside the block from there on.
    locals: BTreeMap<(usize, usize, String), BTreeMap<usize, Option<Value>>>,
    modules: &'a [Module],
    directories: BTreeSet<&'a str>,
}

/// Keeps, in each file's `registrations`, `unnamed_registries` and `mappers`, what its calls made on an ORM name;
/// `modules` resolve the imports of the repository's packages.
pub fn prove(files: &mut [File], modules: &[Module]) {
    let kept: Vec<Vec<bool>> = {
        let packages = Packages::of(files, modules);
        files
            .iter()
            .enumerate()
            .map(|(index, file)| file.calls.iter().map(|call| packages.made_on_orm(index, file, call)).collect())
            .collect()
    };
    for (file, kept) in files.iter_mut().zip(kept) {
        file.registrations.clear();
        file.unnamed_registries.clear();
        file.mappers.clear();
        for (call, _) in file.calls.iter().zip(kept).filter(|(_, kept)| *kept) {
            if call.name == REGISTRY && call.models.is_empty() {
                file.unnamed_registries.push(call.line);
            }
            file.registrations.extend(call.models.iter().cloned());
            file.mappers.extend(call.mappers.iter().cloned());
        }
    }
}

impl<'a> Packages<'a> {
    fn of(files: &'a [File], modules: &'a [Module]) -> Self {
        let mut found = Packages {
            packages: BTreeMap::new(),
            locals: BTreeMap::new(),
            modules,
            directories: files.iter().map(|file| file.directory.as_str()).collect(),
        };
        for file in files {
            let package = found.packages.entry(file.directory.as_str()).or_default();
            package.orms.extend(file.imports.values().filter_map(|path| Orm::of_import(path)));
            package.declares_registry |= file.declares_registry;
        }
        // Code that imports no ORM has no value of one to follow.
        if found.packages.values().all(|package| package.orms.is_empty()) {
            return found;
        }
        for (index, file) in files.iter().enumerate() {
            found.declare(index, file);
        }
        found.assign(files);
        found
    }

    /// Adds what `file` declares with a type: its functions', methods' and struct fields' types, and its names.
    fn declare(&mut self, index: usize, file: &'a File) {
        let functions: Vec<_> = file
            .functions
            .iter()
            .map(|(name, declared)| (name.clone(), self.typed(declared, file)))
            .collect();
        let methods: Vec<_> = file
            .methods
            .iter()
            .map(|(key, declared)| (key.clone(), self.typed(declared, file)))
            .collect();
        let fields: Vec<_> = file
            .fields
            .iter()
            .map(|(key, declared)| (key.clone(), self.typed(declared, file)))
            .collect();
        let names: Vec<_> = file
            .bindings
            .iter()
            .map(|binding| match &binding.bound {
                Bound::Typed(declared) => (binding, Some(self.typed(declared, file))),
                Bound::Assigned(_) | Bound::Opaque => (binding, None),
            })
            .collect();
        let package = self.packages.entry(file.directory.as_str()).or_default();
        package.functions.extend(functions);
        package.methods.extend(methods);
        package.fields.extend(fields);
        package.embeds.extend(file.embeds.iter().map(|(name, orm)| (name.clone(), *orm)));
        for (binding, value) in names {
            match (binding.scope, value) {
                (Some(block), value) => {
                    let positions = self.locals.entry((index, block, binding.name.clone())).or_default();
                    positions.entry(binding.position).or_insert(value);
                }
                (None, Some(value)) => self.bind(index, file, binding, value),
                (None, None) => {}
            }
        }
    }

    /// What a value of the type `declared`, as `file` writes it, is.
    fn typed(&self, declared: &Type, file: &File) -> Value {
        match declared {
            Type::Orm(orm) => Value::Orm(*orm),
            Type::Named { path: None, name } => Value::Struct(file.directory.clone(), name.clone()),
            Type::Named { path: Some(path), name } => package_directory(path, self.modules, &self.directories)
                .map_or(Value::Unknown, |directory| Value::Struct(directory, name.clone())),
        }
    }

    /// Binds `binding`'s name in `file` (at `index`) to `value`: in its block from its position on, or in its package.
    fn bind(&mut self, index: usize, file: &'a File, binding: &Binding, value: Value) {
        match binding.scope {
            Some(block) => {
                let positions = self.locals.entry((index, block, binding.name.clone())).or_default();
                positions.insert(binding.position, Some(value));
            }
            None => {
                let package = self.packages.entry(file.directory.as_str()).or_default();
                package.values.entry(binding.name.clone()).or_insert(value);
            }
        }
    }

    /// Whether `binding`'s name already has a value where it's declared.
    fn is_bound(&self, index: usize, file: &File, binding: &Binding) -> bool {
        match binding.scope {
            Some(block) => self
                .locals
                .get(&(index, block, binding.name.clone()))
                .and_then(|positions| positions.get(&binding.position))
                .is_some_and(Option::is_some),
            None => self
                .package(&file.directory)
                .is_some_and(|package| package.values.contains_key(&binding.name)),
        }
    }

    /// Binds the names declared from expressions whose values are known, each evaluated where it's declared, until no
    /// more are.
    fn assign(&mut self, files: &'a [File]) {
        loop {
            let mut assigned = Vec::new();
            for (index, file) in files.iter().enumerate() {
                for binding in file.bindings.iter().filter(|binding| !self.is_bound(index, file, binding)) {
                    let Bound::Assigned(steps) = &binding.bound else {
                        continue;
                    };
                    let site = Site {
                        scope: binding.scope,
                        position: binding.position,
                    };
                    let value = self.value(index, file, site, steps);
                    if value != Value::Unknown {
                        assigned.push((index, file, binding, value));
                    }
                }
            }
            if assigned.is_empty() {
                return;
            }
            for (index, file, binding, value) in assigned {
                self.bind(index, file, binding, value);
            }
        }
    }

    fn package(&self, directory: &str) -> Option<&Package> {
        self.packages.get(directory)
    }

    /// Whether `call`, in the file `file` at `index`, is made on the ORM it belongs to.
    fn made_on_orm(&self, index: usize, file: &File, call: &Call) -> bool {
        let Some(receiver) = &call.receiver else {
            return false;
        };
        let site = Site {
            scope: call.scope,
            position: call.position,
        };
        if call.name == REGISTRY {
            let directory = match receiver.as_slice() {
                [] => Some(file.directory.clone()),
                [step] if !step.called => match self.first(index, file, site, step) {
                    Value::Package(directory) => directory,
                    _ => None,
                },
                _ => None,
            };
            return directory
                .and_then(|directory| self.package(&directory))
                .is_some_and(|package| package.declares_registry && package.orms.contains(&Orm::Xorm));
        }
        match self.value(index, file, site, receiver) {
            Value::Orm(orm) => orm == call.orm,
            Value::Struct(directory, name) => self
                .package(&directory)
                .is_some_and(|package| package.embeds.get(&name) == Some(&call.orm)),
            _ => false,
        }
    }

    /// What the expression `steps`, at `site` of the file `file` at `index`, is.
    fn value(&self, index: usize, file: &File, site: Site, steps: &[Step]) -> Value {
        let Some((first, rest)) = steps.split_first() else {
            return Value::Unknown;
        };
        rest.iter()
            .fold(self.first(index, file, site, first), |value, step| self.then(value, step))
    }

    /// What an expression's first name is: the name declared in the nearest block around it, else an import, else
    /// its package's variable or function.
    fn first(&self, index: usize, file: &File, site: Site, step: &Step) -> Value {
        if let Some(local) = self.local(index, file, site, &step.name) {
            return if step.called { Value::Unknown } else { local };
        }
        if let Some(path) = file.imports.get(&step.name) {
            return match Orm::of_import(path) {
                Some(orm) => Value::OrmPackage(orm),
                None => Value::Package(package_directory(path, self.modules, &self.directories)),
            };
        }
        self.package(&file.directory).map_or(Value::Unknown, |package| package.member(step))
    }

    /// The value of `name` at `site` as the nearest block around it that declares it before `site` binds it (unknown
    /// when it can't be followed), or `None` when no block does.
    fn local(&self, index: usize, file: &File, site: Site, name: &str) -> Option<Value> {
        let mut block = site.scope;
        while let Some(current) = block {
            let declared = self
                .locals
                .get(&(index, current, name.to_owned()))
                .and_then(|positions| positions.range(..site.position).next_back());
            if let Some((_, value)) = declared {
                return Some(value.clone().unwrap_or(Value::Unknown));
            }
            block = file.blocks.get(current).copied().flatten();
        }
        None
    }

    /// What `step` after `value` is: a call of an ORM's package, or a method of its value, gives an ORM's value; a
    /// repository package's name is the variable or function it declares; a struct's, its field or method (an embedded
    /// ORM type's methods being its own).
    fn then(&self, value: Value, step: &Step) -> Value {
        match value {
            Value::OrmPackage(orm) | Value::Orm(orm) if step.called => Value::Orm(orm),
            Value::Package(Some(directory)) => self.package(&directory).map_or(Value::Unknown, |package| package.member(step)),
            Value::Struct(directory, name) => self
                .package(&directory)
                .map_or(Value::Unknown, |package| package.struct_member(&name, step)),
            _ => Value::Unknown,
        }
    }
}

impl Package {
    /// The package-level variable, or the result of the function, `step` names.
    fn member(&self, step: &Step) -> Value {
        let names = if step.called { &self.functions } else { &self.values };
        names.get(&step.name).cloned().unwrap_or(Value::Unknown)
    }

    /// The field, or the result of the method, `step` names on a value of the struct `name`.
    fn struct_member(&self, name: &str, step: &Step) -> Value {
        let key = (name.to_owned(), step.name.clone());
        if !step.called {
            return self.fields.get(&key).cloned().unwrap_or(Value::Unknown);
        }
        match (self.methods.get(&key), self.embeds.get(name)) {
            (Some(value), _) => value.clone(),
            (None, Some(orm)) => Value::Orm(*orm),
            (None, None) => Value::Unknown,
        }
    }
}

#[cfg(test)]
mod tests;
