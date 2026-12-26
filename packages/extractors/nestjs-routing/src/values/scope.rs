//! What a name means in a module: a `const`, an enum's member, or what an import binds, followed to the module that
//! exports it through its export lists and re-exports.

use super::{Seen, Values, lookup};
use crate::constants::MAX_REFERENCES;
use crate::scan::Scanned;

impl Values<'_> {
    /// The value `names` has in `file`'s own scope: a sibling member of the enum `within`, a `const`, an enum's member,
    /// or what an import binds.
    pub(super) fn local(&mut self, file: &str, names: &[String], within: Option<&str>, depth: usize, seen: &mut Seen) -> Option<String> {
        if depth > MAX_REFERENCES || !seen.insert((file.to_owned(), lookup(names, within))) {
            return None;
        }
        self.deepest = self.deepest.max(depth);
        let module = self.module(file)?;
        let (first, rest) = names.split_first()?;
        if let (Some(within), []) = (within, rest)
            && let Some(value) = member(&module, within, first)
        {
            return self.evaluate(file, value.as_ref()?, Some(within), depth + 1, seen);
        }
        // An enum before a namespace it merges with (`enum Paths` and `namespace Paths`), whose own exports aren't read.
        if module.enums.iter().any(|declared| &declared.name == first) {
            let [name] = rest else {
                return None;
            };
            let value = member(&module, first, name)??;
            return self.evaluate(file, &value, Some(first), depth + 1, seen);
        }
        if let Some(constant) = module.constants.iter().find(|constant| &constant.name == first) {
            let value = constant.value.as_ref().filter(|_| rest.is_empty())?;
            return self.evaluate(file, value, None, depth + 1, seen);
        }
        let import = module.imports.iter().find(|import| &import.local == first)?;
        let target = self.resolve(file, &import.source)?;
        match import.imported.as_str() {
            "default" => None,
            "*" => self.exported(&target, rest, depth + 1, seen),
            imported => self.exported(&target, &prepended(imported, rest), depth + 1, seen),
        }
    }

    /// The value of what the module `path` exports as `names`: through its export lists and re-exports, its own
    /// declarations, then each module it re-exports everything from.
    fn exported(&mut self, path: &str, names: &[String], depth: usize, seen: &mut Seen) -> Option<String> {
        let (first, rest) = names.split_first()?;
        if depth > MAX_REFERENCES || !seen.insert((path.to_owned(), format!("export {}", names.join(".")))) {
            return None;
        }
        self.deepest = self.deepest.max(depth);
        let module = self.module(path)?;
        if let Some(export) = module.exports.iter().find(|export| &export.exported == first) {
            return match &export.source {
                None => self.local(path, &prepended(&export.local, rest), None, depth + 1, seen),
                Some(source) => {
                    let target = self.resolve(path, source)?;
                    let names = if export.local == "*" {
                        rest.to_vec()
                    } else {
                        prepended(&export.local, rest)
                    };
                    self.exported(&target, &names, depth + 1, seen)
                }
            };
        }
        // Only an exported declaration is the module's export: a private one never hides what it re-exports.
        let declared = module.constants.iter().any(|constant| constant.exported && &constant.name == first)
            || module.enums.iter().any(|declared| declared.exported && &declared.name == first);
        if declared {
            return self.local(path, names, None, depth + 1, seen);
        }
        let everything: Vec<String> = module
            .exports
            .iter()
            .filter(|export| export.exported == "*")
            .filter_map(|export| export.source.clone())
            .collect();
        for source in everything {
            if let Some(target) = self.resolve(path, &source)
                && let Some(value) = self.exported(&target, names, depth + 1, seen)
            {
                return Some(value);
            }
        }
        None
    }
}

/// `first` before `rest`.
fn prepended(first: &str, rest: &[String]) -> Vec<String> {
    std::iter::once(first.to_owned()).chain(rest.iter().cloned()).collect()
}

/// The initializer of the member `name` of the enum `declared` in `module` (merged declarations included), when it has
/// that member: `Some(None)` for one without an initializer.
fn member(module: &Scanned, declared: &str, name: &str) -> Option<Option<String>> {
    module
        .enums
        .iter()
        .filter(|candidate| candidate.name == declared)
        .flat_map(|candidate| &candidate.members)
        .find(|(member, _)| member == name)
        .map(|(_, value)| value.clone())
}
