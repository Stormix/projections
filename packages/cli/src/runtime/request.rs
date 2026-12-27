//! The request an extractor reads on stdin, for a run where [`Runner::place`] put it.

use anyhow::Result;
use serde_json::{Value, json};

use super::{Runner, placement::Placement};

impl Runner {
    /// The request for an extractor run where `placement` puts it, with a link-free copy of its files when its
    /// definition declares one for this operating system ([`Placement::link_free`]), held by `placement`.
    pub(super) fn placed_request(&self, definition: &Value, placement: &mut Placement) -> Result<Value> {
        let revision = self.current.lock().expect("revision lock").clone();
        let mut repository = json!({"mode": placement.mode, "revision": revision, "project": crate::project::prefix()});
        if let Some(root) = &placement.root {
            repository["root"] = json!(root);
        }
        if let Some((directory, tree)) = &placement.git {
            repository["git"] = json!({"directory": directory, "tree": tree});
        }
        if let Some(checkout) = &placement.checkout
            && let Ok(checkout) = projections_extractor_sdk::canonical(checkout)
        {
            repository["checkout"] = json!(checkout);
        }
        if let Some(scope) = &placement.scope {
            repository["scope"] = json!(super::scope::with_outputs(scope, &placement.build_outputs));
            // A glob that matches nothing here drops out of `scope`, so the SDKs check anchors against it as declared.
            if let Some(declared) =
                super::effective_scope(definition).filter(|declared| declared.iter().any(|path| super::scope::is_glob(path)))
            {
                repository["declaredScope"] = json!(declared);
            }
        }
        placement.describe_files(&mut repository);
        if let Some(link_free) = placement.link_free(definition, &|| self.check_cancelled())? {
            repository["linkFree"] = link_free;
        }
        Ok(
            json!({"protocolVersion":0,"projection":{"id":definition["id"],"definition":definition},
            "repository":repository,
            "capabilities":{"trusted":self.trust,"network":crate::network::declared::allowed(self, definition, self.isolation.is_some())}}),
        )
    }
}
