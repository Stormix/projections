//! What reads a proposal's sources, which decides what of the repository's packages it imports must be there for the
//! build need rule ([`super::imports::needed`]): the TypeScript compiler reads declarations, Node loads JavaScript.

use super::entries;
use super::imports::Workspace;
use super::runtime::Mode;
use super::source_text::Operation;
use super::tsconfig;

/// What reads a proposal's sources.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::explore) enum Reader {
    /// The TypeScript compiler (`typescript-public-api`): every source, type-only imports included; an import reaches
    /// the package's declarations or sources, and a package whose project the tsconfig references is read from its
    /// sources.
    Compiler,
    /// Node, loading the application in its package's `Mode` (`nestjs-di`): the TypeScript and JavaScript sources that
    /// load, each in its own module system, and only the imports that do, reaching the files Node loads
    /// ([`super::runtime::Runtime`]); a project reference changes nothing, as the loader reads only the compiler
    /// options.
    Node(Mode),
}

/// Declaration files, which the compiler reads and Node never loads.
const DECLARATIONS: [&str; 3] = [".d.ts", ".d.mts", ".d.cts"];

/// JavaScript sources the loader runs.
const JAVASCRIPT: [&str; 4] = [".js", ".mjs", ".cjs", ".jsx"];

/// A statement that imports or exports only types (`import type {A} from 'a'`, `export type {B} from 'b'`), which the
/// compiler erases, so Node never loads what it names.
static TYPE_ONLY: std::sync::LazyLock<Option<regex::Regex>> =
    std::sync::LazyLock::new(|| regex::Regex::new(r#"(?m)^[ \t]*(?:import|export)[ \t]+type\b[^;'"]*?\bfrom[ \t]*['"][^'"\n]+['"]"#).ok());

impl Reader {
    /// Whether a package whose project the tsconfig references needs nothing built, being read from its sources.
    pub(super) fn reads_referenced_sources(self) -> bool {
        self == Reader::Compiler
    }

    /// Whether a committed `file` that tsconfig `paths` map an import to stands in for the package: for the compiler any
    /// source or declaration, for Node, whose loader falls back to the package when the compiler resolves only
    /// declarations, a source it can load.
    pub(super) fn accepts_mapped(self, file: &str) -> bool {
        self == Reader::Compiler || !DECLARATIONS.iter().any(|extension| file.ends_with(extension))
    }

    /// Whether it reads the source `file`: the compiler TypeScript, Node JavaScript too but never declarations.
    pub(in crate::explore) fn reads(self, file: &str) -> bool {
        match self {
            Reader::Compiler => tsconfig::source(file),
            Reader::Node(_) => {
                (tsconfig::source(file) || JAVASCRIPT.iter().any(|extension| file.ends_with(extension)))
                    && !DECLARATIONS.iter().any(|extension| file.ends_with(extension))
            }
        }
    }

    /// The module specifiers it follows in the source `text`: for Node, none that only types are imported from.
    pub(in crate::explore) fn imports(self, text: &str) -> Vec<String> {
        match (self, TYPE_ONLY.as_ref()) {
            (Reader::Node(_), Some(types)) => super::source_text::specifiers(&types.replace_all(text, "")),
            _ => super::source_text::specifiers(text),
        }
    }

    /// The module specifiers Node loads in the source `text` of a file in its `Mode`, as [`Reader::imports`] reads
    /// them, each with the module system it is resolved in: `require(…)` CommonJS's, `import(…)` an ES module's, and
    /// a static import the file's own.
    pub(in crate::explore) fn loads(mode: Mode, text: &str) -> Vec<(String, Mode)> {
        let text = TYPE_ONLY
            .as_ref()
            .map_or(std::borrow::Cow::Borrowed(text), |types| types.replace_all(text, ""));
        super::source_text::operations(&text)
            .into_iter()
            .map(|(specifier, operation)| {
                let mode = match operation {
                    Operation::Require => Mode::Require,
                    Operation::Dynamic => Mode::Import,
                    Operation::Static => mode,
                };
                (specifier, mode)
            })
            .collect()
    }

    /// The files of `package` an import of its `subpath` names, in the order it tries them, and every file whose being
    /// there would do.
    pub(super) fn reached(self, package: &Workspace, subpath: &str) -> (Vec<String>, Vec<String>) {
        self.reached_under(package, subpath, &[])
    }

    /// [`Reader::reached`], Node resolving `exports` with the `conditions` a command adds too.
    pub(super) fn reached_under(self, package: &Workspace, subpath: &str, conditions: &[String]) -> (Vec<String>, Vec<String>) {
        match self {
            Reader::Compiler => {
                let targets = package.targets(subpath);
                let reached = targets
                    .iter()
                    .flat_map(|target| std::iter::once(target.clone()).chain(entries::discoverable(target)))
                    .collect();
                (targets, reached)
            }
            Reader::Node(mode) => {
                let targets = package.runtime.targets_under(subpath, mode, conditions);
                (targets.clone(), targets)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn node_follows_only_the_imports_that_load() {
        let text = "import type {Options} from '@acme/sdk'\nexport type {\n  Shape,\n} from '@acme/shapes'\nimport {type A, b} from '@acme/b'\nimport {c} from '@acme/c'\n";
        assert_eq!(Reader::Compiler.imports(text), ["@acme/sdk", "@acme/shapes", "@acme/b", "@acme/c"]);
        assert_eq!(Reader::Node(Mode::Require).imports(text), ["@acme/b", "@acme/c"]);
        assert!(Reader::Compiler.reads("src/types.d.ts"));
        assert!(!Reader::Node(Mode::Import).reads("src/types.d.ts"));
        assert!(Reader::Node(Mode::Import).reads("src/app.module.ts"));
        assert!(Reader::Node(Mode::Import).reads("src/legacy/service.mjs"));
        assert!(Reader::Compiler.accepts_mapped("packages/sdk/index.d.ts"));
        assert!(!Reader::Node(Mode::Require).accepts_mapped("packages/sdk/index.d.ts"));
        assert!(Reader::Node(Mode::Require).accepts_mapped("packages/sdk/src/index.ts"));
        assert!(!Reader::Compiler.reads("src/legacy/service.mjs"));
        assert_eq!(Mode::Require.of_file("src/root.module.mts"), Mode::Import);
        assert_eq!(Mode::Import.of_file("src/legacy.cjs"), Mode::Require);
        assert_eq!(Mode::Import.of_file("src/app.module.ts"), Mode::Import);
    }
}
