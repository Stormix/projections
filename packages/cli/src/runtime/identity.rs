//! What identifies an extraction for the persistent cache, scope
//! verification and reusing cached or CI extractions.

use std::{fs, path::PathBuf, sync::atomic::Ordering};

use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::{Runner, determinism, document::Origin, effective_scope, placement::Placement, revision::Revision, utc_now};
use crate::{artifact, extractors};

impl Runner {
    /// A parity check: projection `id` at the commit `reference` (with that
    /// commit's definition) extracted here, without the cache or artifacts, and
    /// CI's extraction of the same commit and definition from the configured
    /// artifacts; `None` when no artifact has it. Different digests mean the
    /// local environment drifted from CI's.
    pub fn parity(&self, id: &str, reference: &str) -> Result<Option<(Value, Value)>> {
        let revision = self.capture(reference)?;
        ensure!(
            revision.is_commit(),
            "A parity check compares a commit with CI's artifact; name a commit, not the working tree"
        );
        let definition = self.definition(&revision, id)?;
        self.require_trust(&definition, super::TrustRequired::One)?;
        let digest = self.definition_digest(&definition, &revision)?;
        let commit = revision.repository["commit"].as_str().unwrap_or_default();
        let crate::ci_artifacts::Lookup::Found(ci, _) = self.artifacts.find(self, commit, id, &digest)? else {
            return Ok(None);
        };
        let extracted = self.uncached().extract(&revision, &definition, &revision)?;
        Ok(Some((extracted, ci)))
    }

    /// The working tree's current identity for projection `id`, which a result
    /// of it can be compared with to tell whether it is out of date:
    /// `{"tree", "definitionDigest"}`, and the scope's identity, the declared
    /// build outputs and the configuration files (`{path, sha256}` each) where
    /// it has them. It runs nothing.
    pub fn working_identity(&self, id: &str) -> Result<Value> {
        let revision = self.capture("working-tree")?;
        let definition = self.definition(&revision, id)?;
        let digest = self.definition_digest(&definition, &revision)?;
        let mut identity = json!({"tree": self.identity(&revision)?, "definitionDigest": digest});
        if let Some(scope) = effective_scope(&definition) {
            let files_only = definition["extractor"]
                .as_str()
                .is_some_and(|id| extractors::reads_files_only(id, &definition["inputs"]));
            identity["scope"] = json!(scope);
            identity["scopedTree"] = json!(self.scoped_tree(&revision, &definition)?);
            identity["scopeVerified"] = json!(files_only || self.scope_verified(&definition, &digest)?);
        }
        // Build outputs aren't in the tree: rebuilding them leaves it as it was.
        if !super::build_outputs::declared(&definition).is_empty() {
            identity["buildOutputs"] = json!(super::build_outputs::current(&self.repository_root()?, &definition)?);
        }
        // Configuration files shape a result without being in its scope: editing one leaves the scope's identity as it was.
        if !super::configuration::declared(&definition).is_empty() {
            identity["configuration"] = self.configuration_record(&revision, &definition)?["files"].take();
        }
        Ok(identity)
    }

    /// A revision's Git tree: a commit's, or the working tree's identity, taken
    /// once per located revision.
    pub(super) fn identity(&self, revision: &Revision) -> Result<String> {
        if let Some(tree) = &revision.tree {
            return Ok(tree.clone());
        }
        if let Some(identity) = revision.identity.get() {
            return Ok(identity.clone());
        }
        let identity = self.working_tree()?;
        let _ = revision.identity.set(identity.clone());
        Ok(identity)
    }

    /// The persistent cache key of an extraction (see [`super::cache_key::KeyParts`]):
    /// who makes it, the definition digest (and a nested definition's project), the
    /// examined tree (and the definition revision's, when it differs), the access
    /// mode, the environment the extractor receives and the executables it runs
    /// from absolute paths.
    pub(super) fn cache_key(
        &self,
        examined: &Revision,
        program: &Revision,
        definition: &Value,
        digest: &str,
        files_only: bool,
    ) -> Result<String> {
        // A pure extraction is a function of the files; an environmental one
        // also of the environment it ran in.
        let mut environment = match determinism(definition) {
            projections_extractor_sdk::Determinism::Pure => None,
            _ => Some(json!([
                self.fingerprint(definition)?,
                self.dependencies(examined, program, definition, files_only)?
            ])),
        };
        if let Some(allowed) = self.remote_network(definition) {
            environment = Some(json!([environment, {"network": allowed}]));
        }
        // A custom program from another revision may read files it doesn't declare.
        let program_tree = if program.repository == examined.repository || definition["extractor"].is_string() {
            None
        } else {
            Some(self.identity(program)?)
        };
        let tree = self.keyed_tree(examined, definition, digest, files_only)?;
        let executables = super::executables::identities(definition);
        super::cache_key::cache_key(&super::cache_key::KeyParts {
            producer: super::cache_key::Producer::of(definition),
            definition_digest: digest,
            tree: &tree,
            program: program_tree.as_deref(),
            files_only,
            environment,
            isolation: self.isolation.as_ref().map(|(engine, image)| format!("{engine} {image}")),
            project: crate::project::prefix(),
            executables,
        })
    }

    /// Whether `definition`'s extractor may use the network, for one whose need only `--remote` meets
    /// ([`projections_extractor_sdk::Network::remote_only`]): what it reads then differs (a chart's locked dependencies
    /// rather than the ones it vendors), so a run with it never reuses one without it, pure or not.
    pub(super) fn remote_network(&self, definition: &Value) -> Option<bool> {
        crate::extractors::network(definition)
            .is_some_and(|need| need.remote_only)
            .then(|| crate::network::declared::allowed(self, definition, self.isolation.is_some()))
    }

    /// What a toolchain extraction of `examined` would use as dependencies, for
    /// the cache key: the prepare steps' keys at a commit when they run
    /// (trusted), the runner's own install of its Node packages when it runs
    /// (trusted, and a lockfile governing the extraction, which concerns it, differs: as placement decides), else the
    /// working tree's lockfiles it borrows. The steps come from the environment
    /// file in `program` (the definition revision).
    pub(super) fn dependencies(&self, examined: &Revision, program: &Revision, definition: &Value, files_only: bool) -> Result<Value> {
        if files_only || !examined.is_commit() {
            return Ok(Value::Null);
        }
        // A command that only reads files depends on nothing prepared.
        if crate::environment::reads_files(definition) {
            return Ok(Value::Null);
        }
        if let Some(environment) = self.environment_of(program)?
            && let selected = crate::environment::selected(definition, &environment.prepare)
            && !selected.is_empty()
            && self.trust
        {
            // In the order the steps run: a later step can overwrite what an earlier one wrote.
            let keys = self.prepare_keys(examined, &environment)?;
            let prepared: Vec<Value> = selected.iter().map(|step| json!([step.id, keys.get(&step.id)])).collect();
            return Ok(json!({"prepared": prepared}));
        }
        // Held fixed, it borrows the working tree's packages rather than install its own.
        if self.trust
            && !self.holds_extractor()
            && let Some(install) = self.node_install(examined, definition, &self.borrowed_lockfiles_for(examined, definition)?)
        {
            let keys = self.prepare_keys(examined, &install.environment)?;
            return Ok(json!({"installed": keys}));
        }
        let root = self.repository_root()?;
        let lockfiles = self.working_lockfiles()?;
        // What the run reads through them: a linked lockfile's target's content, not its link.
        let ids = crate::environment::contents(self, &root, &lockfiles.iter().collect::<Vec<_>>())?;
        Ok(json!({"borrowed": ids}))
    }

    /// The tree an extraction is keyed by: the scope's subtrees when the scope
    /// is enforced (a built-in reading files through the SDK) or `check`
    /// verified it, so an edit outside it is a hit; otherwise the whole tree.
    fn keyed_tree(&self, examined: &Revision, definition: &Value, digest: &str, files_only: bool) -> Result<String> {
        if effective_scope(definition).is_some() && (files_only || self.scope_verified(definition, digest)?) {
            return self.scoped_tree(examined, definition);
        }
        self.identity(examined)
    }

    /// A revision's scope identity: each of the definition's scope paths, as the revision holds them (its globs
    /// resolved: [`Revision::scope`]), with its Git object in the revision's tree (or its absence), hashed; and, for a
    /// scope with globs, the scope as declared, so the paths a glob matches are told from those a path names.
    fn scoped_tree(&self, revision: &Revision, definition: &Value) -> Result<String> {
        let tree = self.identity(revision)?;
        let root = self.repository_root()?;
        let mut hasher = Sha256::new();
        let declared = effective_scope(definition).unwrap_or_default();
        if declared.iter().any(|path| super::scope::is_glob(path)) {
            for glob in &declared {
                hasher.update(glob.as_bytes());
                hasher.update(b"\0");
            }
        }
        let paths = revision.scope(definition).unwrap_or_default();
        // A file's blob is the one the commit's tree lists. Asking Git for it would read the blob, which a partial
        // clone fetches from the remote, one request at a time, before anything has fetched them in one.
        let listed = |path: &str| {
            revision.tree.as_ref()?;
            revision.entries.get(path).and_then(|(_, blob)| blob.as_deref())
        };
        // Every other path's object (a directory's tree, or none) in one Git process, however many a glob matched:
        // `<object> <type> <size>`, or `missing`.
        let queries: String = paths
            .iter()
            .filter(|path| listed(path).is_none())
            .map(|path| format!("{tree}:{path}\n"))
            .collect();
        let found = self.git(&root, &["cat-file", "--batch-check"], Some(queries.as_bytes()), super::MAX_BYTES)?;
        let found = String::from_utf8_lossy(&found);
        let mut found = found.lines();
        for path in &paths {
            let object = match listed(path) {
                Some(blob) => blob,
                None => match found.next().and_then(|line| line.split_once(' ')) {
                    Some((object, kind)) if !kind.ends_with("missing") => object,
                    _ => "absent",
                },
            };
            hasher.update(path.as_bytes());
            hasher.update(b"=");
            hasher.update(object.as_bytes());
            hasher.update(b"\0");
        }
        Ok(format!("sha256:{:x}", hasher.finalize()))
    }

    /// Where verified scopes are recorded: definition digest → scope.
    fn scopes_file(&self) -> Result<PathBuf> {
        Ok(self.cache_base()?.join("scopes").join(format!(
            "{}.json",
            crate::extraction_cache::repository_name(&self.common_directory()?)
        )))
    }

    /// Whether `projections check` verified this definition's scope: a run
    /// limited to the scope matched a full one.
    fn scope_verified(&self, definition: &Value, digest: &str) -> Result<bool> {
        let Some(scope) = effective_scope(definition) else {
            return Ok(false);
        };
        let recorded: Value = fs::read(self.scopes_file()?)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or(Value::Null);
        Ok(recorded[digest]["scope"] == json!(scope))
    }

    /// Verifies projection `id`'s scope in the working tree: extracts it in
    /// full and again from a copy holding only the scope. Extractions that agree
    /// up to their declared volatile fields
    /// record the scope as verified (cache keys may then use it), unless the
    /// packages lent to the copy link to the repository's own source outside the
    /// scope and the definition's own files, which the scoped run could read from
    /// the working tree: those come third, as `name → path`. Returns how they
    /// differ. `None` when the projection declares no scope.
    pub fn verify_scope(&self, id: &str) -> Result<Option<ScopeVerification>> {
        let working = self.capture("working-tree")?;
        let definition = self.definition(&working, id)?;
        let Some(scope) = effective_scope(&definition) else {
            return Ok(None);
        };
        self.require_trust(&definition, super::TrustRequired::One)?;
        let runner = self.uncached();
        let full = runner.extract(&working, &definition, &working)?;
        // Only the scope, as the working tree holds it, materialized; the definition's program from the working tree.
        let held = working.scope(&definition).unwrap_or_else(|| scope.clone());
        let copy = self.materialize_paths("working-tree", Some(&held))?;
        let digest = self.definition_digest(&definition, &working)?;
        let key = digest.clone();
        *self.current.lock().expect("revision lock") = working.repository.clone();
        let repository = self.repository_root()?;
        // The full run's build outputs, copied in: they're in the scope, but not in Git.
        let build_outputs = full["provenance"]["execution"]["buildOutputs"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        // The copy's own files, listed before the build outputs join them.
        let files = Some(super::listing::files_list(&copy.files)?);
        super::build_outputs::copy_into(&repository, copy.root(), &build_outputs)?;
        // Its dependencies are borrowed: the project's modules the extractor loads from the copy, the build outputs
        // among them, import the working tree's installed packages, as they do in place. Lent once the build outputs
        // are copied, so none is copied through a link.
        let mut lending = copy.files.clone();
        lending.extend(build_outputs.iter().filter_map(|output| output["path"].as_str().map(str::to_owned)));
        let lent = super::lending::lend(&repository, copy.root(), &lending, None)?;
        let own = super::own_files::extractor_code(&definition);
        let linked = lent.linked_source(|path| super::scope::within(&held, path) || super::own_files::is_own(&own, path));
        let mut placement = Placement {
            mode: "materialized",
            root: Some(copy.root().to_path_buf()),
            cwd: repository.clone(),
            checkout: Some(repository),
            git: None,
            source: "local-materialized",
            strategy: Some("sparse"),
            fidelity: "exact",
            tree: None,
            limitations: ["Extracted from the scope alone, to verify it.".to_owned()]
                .into_iter()
                .chain(lent.limitations())
                .collect(),
            check: None,
            prepared: Vec::new(),
            build_outputs,
            files,
            install_failed: false,
            borrowed: None,
            unprepared: None,
            _lent: vec![lent],
            _lease: None,
            _scratch: Vec::new(),
            _held: Vec::new(),
            scope: Some(held),
        };
        let argv = self.extractor_argv(&definition, &working, &placement)?;
        let request = self.placed_request(&definition, &mut placement)?;
        let extraction = self.run_request(&definition, &argv, request, &placement)?;
        let scoped = self.extraction_document(&copy, &working, &definition, digest, extraction, Origin::Ran(&placement))?;
        let variation = crate::determinism::variation(&full, &scoped)?;
        let verified = variation.reproducible() && linked.is_empty();
        // Rejected for loading source outside it, an earlier verification no longer stands, so the cache stops using it.
        if verified || !linked.is_empty() {
            let file = self.scopes_file()?;
            crate::cache::private_directory(file.parent().context("scopes directory")?)?;
            let mut recorded: Value = fs::read(&file)
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                .filter(Value::is_object)
                .unwrap_or_else(|| json!({}));
            if verified {
                recorded[&key] = json!({"scope": scope, "at": utc_now()});
            } else if let Some(recorded) = recorded.as_object_mut() {
                recorded.remove(&key);
            }
            fs::write(&file, crate::json_text::pretty(&recorded)?)?;
        }
        Ok(Some((scope, variation, linked)))
    }

    /// The environment an extractor of `definition` runs in, as a `sha256:`
    /// fingerprint: the version this build reports, `PATH` and the granted
    /// variables' values (hashed, never stored).
    pub(super) fn fingerprint(&self, definition: &Value) -> Result<String> {
        let mut hasher = Sha256::new();
        hasher.update(crate::VERSION.as_bytes());
        hasher.update(b"\0");
        hasher.update(self.toolchain_identity().as_bytes());
        hasher.update(b"\0");
        let names: Vec<String> = definition["execution"]["environment"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|name| name.as_str().map(str::to_owned))
            .collect();
        // As the extractor gets it: offline, with the ecosystems' offline variables, so an offline run's extraction is
        // never reused online, nor the other way round.
        let mut environment = self.environment(&names)?;
        crate::network::declared::add_offline_variables(self, &mut environment);
        for (name, value) in environment {
            hasher.update(name.as_bytes());
            hasher.update(b"=");
            hasher.update(value.as_bytes());
            hasher.update(b"\0");
        }
        Ok(format!("sha256:{:x}", hasher.finalize()))
    }

    /// The cached extraction under `key`, revalidated and given this run's
    /// revision and definition (which may differ in presentation only).
    pub(super) fn cached(&self, key: &str, examined: &Revision, definition: &Value, digest: &str) -> Option<Value> {
        let cache = self.cache.as_ref()?;
        let mut document = cache.get(key)?;
        // CI's extractions (cached by earlier versions) come from artifacts,
        // under the current artifact policy, never from this cache.
        // Its key names its producer; an entry recording another one is refused all the same.
        if document["provenance"]["definitionDigest"] != digest
            || document["projection"]["id"] != definition["id"]
            || !super::cache_key::Producer::of(definition).made(&document)
            || document["provenance"]["execution"]["source"] == "ci"
        {
            return None;
        }
        // An entry that names a host directory is refused as a fresh run would be.
        self.ensure_portable(&document["extraction"], examined.directory()).ok()?;
        Self::restamp(&mut document, examined, definition);
        let document = artifact::validate_extraction(&document).ok()?;
        self.cache_hits.fetch_add(1, Ordering::SeqCst);
        Some(document)
    }

    /// Gives a reused extraction this run's revision record and definition.
    pub(super) fn restamp(document: &mut Value, examined: &Revision, definition: &Value) {
        let id = definition["id"].as_str().unwrap_or_default();
        document["provenance"]["revision"] = examined.repository.clone();
        document["provenance"]["definition"] = artifact::recorded_definition(definition);
        document["projection"] = json!({"id": id,
            "title": definition["title"].as_str().unwrap_or(id), "renderer": definition["renderer"]});
    }
}

/// What [`Runner::verify_scope`] found: the scope, how the scoped run differed, and the lent packages linked to
/// source outside it.
pub type ScopeVerification = (Vec<String>, crate::determinism::Variation, Vec<String>);

#[cfg(test)]
mod tests;
