//! `azure-what-if` proposals run what-if for the deployment's Bicep template (`inputs.templateFile`, and
//! `inputs.scope` from its `targetScope`) rather than reading the template's placeholder what-if file, which no
//! repository has. What-if previews a deployment against a live Azure scope that no file names, so a proposal always
//! needs its target configured, and the template chosen when the project has several.

use super::policies::{Policy, configuration};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::LazyLock;

const EXTRACTOR: &str = "azure-what-if";

/// Proposed for the deployment's one template, or needing it named.
pub(super) const POLICIES: &[Policy] =
    &[Policy::template(EXTRACTOR).prepare(|definition, scan, matched, _| configuration(prepare(definition, scan.id, scan.root, matched)))];

/// The name Bicep's convention gives a deployment's entry template.
const ENTRY: &str = "main.bicep";

/// Prepares an `azure-what-if` proposal for the project at `root` from its detected Bicep files `matched` (pattern,
/// file): sets the template to deploy and its scope, and returns the configuration what-if needs. Nothing for any
/// other extractor.
pub(super) fn prepare(definition: &mut Value, extractor: &str, root: &Path, matched: &[(&str, &String)]) -> Vec<Value> {
    if extractor != EXTRACTOR {
        return Vec::new();
    }
    definition["inputs"] = json!({});
    // What-if asks Azure, a live service, which the definition says itself ([`crate::network::declared`]).
    definition["execution"]["network"] = json!(true);
    let alternative = "or set inputs.whatIfJsonPath to a saved `az deployment … what-if --no-pretty-print` result";
    let Some(template) = template(matched) else {
        let entries: Vec<&str> = matched.iter().map(|(_, file)| file.as_str()).take(5).collect();
        return vec![json!({"kind": "configuration", "message": format!(
            "no one Bicep file is the deployment's template ({}{}): set inputs.templateFile to it and its deployment scope's inputs, {alternative}",
            entries.join(", "), if matched.len() > entries.len() { ", …" } else { "" })})];
    };
    definition["inputs"]["templateFile"] = json!(template);
    let source = super::files::read(&crate::project::directory(root), template).unwrap_or_default();
    let (scope, target) = scope(&source);
    if scope != "group" {
        definition["inputs"]["scope"] = json!(scope);
    }
    vec![json!({"kind": "configuration", "message": format!(
        "what-if previews deploying {template} to a live Azure scope, signed in with `az login`: set {target}, {alternative}")})]
}

/// The deployment's entry template among the detected Bicep files: the one `main.bicep`, else the only Bicep file.
fn template<'a>(matched: &[(&str, &'a String)]) -> Option<&'a String> {
    let named: Vec<&String> = matched
        .iter()
        .map(|(_, file)| *file)
        .filter(|file| file.rsplit('/').next() == Some(ENTRY))
        .collect();
    match (named.as_slice(), matched) {
        ([one], _) => Some(one),
        ([], [(_, only)]) => Some(only),
        _ => None,
    }
}

/// The what-if scope (`inputs.scope`) a template's `targetScope` declares, and the inputs that scope needs.
fn scope(source: &str) -> (&'static str, &'static str) {
    static TARGET: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"(?m)^\s*targetScope\s*=\s*'(\w+)'").expect("valid pattern"));
    // Comments and multi-line strings, each matched whole, and one-line strings, which are kept, so that `//` or `/*`
    // in a string doesn't start a comment.
    static SKIPPED: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"(?s)'''.*?'''|'(?:[^'\\\n]|\\.)*'|/\*.*?\*/|//[^\n]*").expect("valid pattern"));
    let code = SKIPPED.replace_all(source, |found: &regex::Captures| {
        let text = &found[0];
        if text.starts_with('\'') && !text.starts_with("'''") {
            text.to_owned()
        } else {
            "\n".to_owned()
        }
    });
    match TARGET.captures(&code).as_ref().map(|found| &found[1]) {
        Some("subscription") => ("sub", "inputs.location"),
        Some("managementGroup") => ("mg", "inputs.managementGroupId and inputs.location"),
        Some("tenant") => ("tenant", "inputs.location"),
        _ => ("group", "inputs.resourceGroup"),
    }
}

#[cfg(test)]
mod tests {
    use super::prepare;
    use serde_json::json;
    use std::fs;

    #[test]
    fn what_if_deploys_the_main_template_never_a_placeholder_file() {
        let root = tempfile::tempdir().unwrap();
        let write = |file: &str, text: &str| {
            let path = root.path().join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        let template = || json!({"id": "azure-what-if", "inputs": {"whatIfJsonPath": ".projections/inputs/what-if.json"}});
        let main = "infra/main.bicep".to_owned();
        let module = "infra/modules/storage.bicep".to_owned();
        write(
            &main,
            "param location string = resourceGroup().location\nmodule storage 'modules/storage.bicep' = {}\n",
        );
        write(&module, "resource account 'Microsoft.Storage/storageAccounts@2023-01-01' = {}\n");
        let matched = [("**/*.bicep", &main), ("**/*.bicep", &module)];
        let mut definition = template();
        let needs = prepare(&mut definition, "azure-what-if", root.path(), &matched);
        assert_eq!(definition["inputs"], json!({"templateFile": "infra/main.bicep"}));
        assert_eq!(needs.len(), 1, "{needs:?}");
        assert_eq!(needs[0]["kind"], "configuration");
        assert!(
            needs[0]["message"].as_str().unwrap().contains("set inputs.resourceGroup"),
            "{needs:?}"
        );

        // A subscription deployment says its scope, and needs a location; a commented-out declaration isn't one.
        write(
            &main,
            "/*\ntargetScope = 'resourceGroup'\n*/\n// targetScope = 'tenant'\nvar url = 'https://example.com/*'\ntargetScope = 'subscription'\n",
        );
        let mut definition = template();
        let needs = prepare(&mut definition, "azure-what-if", root.path(), &matched);
        assert_eq!(definition["inputs"], json!({"templateFile": "infra/main.bicep", "scope": "sub"}));
        assert!(needs[0]["message"].as_str().unwrap().contains("set inputs.location"), "{needs:?}");

        // Without one main template, which to deploy is the user's to choose.
        let other = "network/main.bicep".to_owned();
        let several = [("**/*.bicep", &main), ("**/*.bicep", &other)];
        let mut definition = template();
        let needs = prepare(&mut definition, "azure-what-if", root.path(), &several);
        assert_eq!(definition["inputs"], json!({}));
        assert!(
            needs[0]["message"].as_str().unwrap().contains("set inputs.templateFile"),
            "{needs:?}"
        );
        assert!(prepare(&mut template(), "terraform-infrastructure", root.path(), &matched).is_empty());
    }
}
