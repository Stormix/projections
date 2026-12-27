//! Which of the caches Projections keeps for extractors an extraction gets ([`crate::toolchain_caches`]), and how the
//! request names its extractor cache.

use super::Runner;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

impl Runner {
    /// Points `environment` at the caches the extraction of `definition` gets, names its extractor cache in `request`
    /// (`cache.directory`) when it gets one, and holds them until the returned lease is dropped.
    pub(super) fn lease_caches(
        &self,
        definition: &Value,
        request: &mut Value,
        root: &Path,
        program: &Path,
        custom: bool,
        environment: &mut BTreeMap<String, String>,
    ) -> crate::toolchain_caches::Lease {
        let scope = self.cache_scope(definition, request, root, program, custom);
        let caches = crate::toolchain_caches::Lease::acquire(self.cache_base().ok().as_deref(), &scope, environment);
        if let Some(directory) = caches.extractor_cache() {
            request["cache"] = json!({"directory": directory});
        }
        caches
    }

    /// What decides which directories of the toolchain caches an extraction gets: its projection, for a custom
    /// extractor's own cache, and the places it builds from, for Cargo's, unless one of them is a temporary copy. The
    /// examined revision outlives the extraction in place and in a workspace, and the program's directory when it is
    /// in the examined revision or the user's checkout. Nothing that can't be found fails an extraction: its caches
    /// are then private to it.
    fn cache_scope(
        &self,
        definition: &Value,
        request: &Value,
        root: &Path,
        program: &Path,
        custom: bool,
    ) -> crate::toolchain_caches::Scope {
        let Ok(projection) = self.common_directory().map(|common| {
            crate::toolchain_caches::projection_key(&common, crate::project::prefix(), definition["id"].as_str().unwrap_or_default())
        }) else {
            return crate::toolchain_caches::Scope::default();
        };
        let canonical = |path: &Path| projections_extractor_sdk::canonical(path).ok();
        let lasting = matches!(request["repository"]["mode"].as_str(), Some("in-place" | "workspace"));
        let location = (|| {
            let (root, program) = (canonical(root)?, canonical(program)?);
            let checkout = self.repository_root().ok();
            let program_lasts = program.starts_with(&root) || checkout.is_some_and(|checkout| program.starts_with(checkout));
            (lasting && program_lasts).then(|| crate::toolchain_caches::location_key(&projection, &[&root, &program]))
        })();
        crate::toolchain_caches::Scope {
            location,
            projection: custom.then_some(projection),
        }
    }

    /// The `projections` Python module's directory, unpacked in this runner's
    /// cache. A cache that can't hold it never fails an extraction: the module
    /// is then missing, and an extractor that imports it says so.
    pub(super) fn python_module(&self) -> Option<PathBuf> {
        crate::python::directory_in(&self.cache_base().ok()?).ok()
    }

    /// The directory of `@githubnext/projections-sdk/extractor` for Node, unpacked
    /// in this runner's cache; like [`Self::python_module`], never a failure.
    pub(super) fn node_module(&self) -> Option<PathBuf> {
        crate::node::directory_in(&self.cache_base().ok()?).ok()
    }

    /// The Java extractor SDK's jar ([`crate::java::jar_in`]), unpacked in this runner's cache, when a custom
    /// extractor's `argv` takes it on its class path ([`crate::java::takes_class_path`]) and the launcher options its
    /// `environment` passes name none, or the failure that says this CLI was built without it. Interim,
    /// `.decisions/0091-sdks-bundled-until-their-registry-publishes.md`.
    pub(super) fn java_sdk(
        &self,
        custom: bool,
        argv: &[String],
        environment: &BTreeMap<String, String>,
    ) -> anyhow::Result<Option<PathBuf>> {
        use anyhow::Context as _;
        let options = environment.get(crate::java::OPTIONS_VARIABLE).map(String::as_str);
        if !custom || !crate::java::takes_class_path(argv) || crate::java::options_name_class_path(options) {
            return Ok(None);
        }
        let jar = crate::java::jar_in(self.cache_base().ok().as_deref())?.context(crate::java::MISSING)?;
        Ok(Some(jar))
    }
}
