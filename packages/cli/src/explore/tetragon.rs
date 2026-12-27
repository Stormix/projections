//! `tetragon-policies` proposals need policies: its detection patterns match
//! every YAML file, so a candidate keeps only the files with a
//! `TracingPolicy` or `TracingPolicyNamespaced` document, wherever they live.

use super::policies::Policy;
use std::path::Path;

const EXTRACTOR: &str = "tetragon-policies";

/// Proposed only for the YAML files that hold a policy.
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR).detect(|scan, matched| policies(scan.id, scan.root, matched))];

/// The files of `matched` that hold a policy when `extractor` is
/// `tetragon-policies`, else `matched` unchanged.
pub(super) fn policies<'a>(extractor: &str, root: &Path, matched: Vec<(&'a str, &'a String)>) -> Vec<(&'a str, &'a String)> {
    if extractor != EXTRACTOR {
        return matched;
    }
    let project = crate::project::directory(root);
    matched
        .into_iter()
        .filter(|(_, file)| super::files::read(&project, file).is_some_and(|text| holds_policy(&text)))
        .collect()
}

/// Whether a YAML document of the text has a top-level `kind` of a Tetragon
/// policy and a `cilium.io` `apiVersion`. A CRD names the kinds indented, so it
/// doesn't count.
pub(super) fn holds_policy(text: &str) -> bool {
    let kind = regex::Regex::new(r#"(?m)^kind:[ \t]*["']?TracingPolicy(Namespaced)?["']?[ \t]*(#.*)?\r?$"#).expect("valid pattern");
    let api = regex::Regex::new(r#"(?m)^apiVersion:[ \t]*["']?cilium\.io/"#).expect("valid pattern");
    let separator = regex::Regex::new(r"(?m)^---.*$").expect("valid pattern");
    separator
        .split(text)
        .any(|document| kind.is_match(document) && api.is_match(document))
}

#[cfg(test)]
mod tests {
    use super::{holds_policy, policies};
    use std::fs;

    #[test]
    fn policies_are_found_by_kind_and_api_version_wherever_they_live() {
        assert!(holds_policy(
            "apiVersion: cilium.io/v1alpha1\nkind: TracingPolicy\nmetadata:\n  name: p\n"
        ));
        assert!(holds_policy(
            "# audit\n---\napiVersion: \"cilium.io/v1alpha1\"\nkind: TracingPolicyNamespaced # scoped\n"
        ));
        // The CRD that defines the kind, a policy of another project and prose are not policies.
        assert!(!holds_policy(
            "apiVersion: apiextensions.k8s.io/v1\nkind: CustomResourceDefinition\nspec:\n  group: cilium.io\n  names:\n    kind: TracingPolicy\n"
        ));
        assert!(!holds_policy("apiVersion: example.com/v1\nkind: TracingPolicy\n"));
        assert!(!holds_policy(
            "description: write a TracingPolicy with apiVersion cilium.io/v1alpha1\n"
        ));
        // Both in one document, not one in each.
        assert!(!holds_policy(
            "apiVersion: example.com/v1\nkind: TracingPolicy\n---\napiVersion: cilium.io/v2\nkind: CiliumNetworkPolicy\n"
        ));
        assert!(holds_policy(
            "apiVersion: v1\nkind: ConfigMap\n--- # policies\napiVersion: cilium.io/v1alpha1\nkind: TracingPolicy\n"
        ));

        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("security/policies")).unwrap();
        fs::write(
            root.path().join("security/policies/exec.yaml"),
            "apiVersion: cilium.io/v1alpha1\nkind: TracingPolicy\n",
        )
        .unwrap();
        fs::write(root.path().join("values.yaml"), "replicas: 1\n").unwrap();
        let files = ["security/policies/exec.yaml".to_owned(), "values.yaml".to_owned()];
        let matched = files.iter().map(|file| ("**/*.yaml", file)).collect::<Vec<_>>();
        let kept = policies("tetragon-policies", root.path(), matched.clone());
        assert_eq!(kept, vec![("**/*.yaml", &files[0])]);
        assert_eq!(policies("code-statistics", root.path(), matched.clone()), matched);
        #[cfg(unix)]
        {
            // A FIFO (or a link to one) is skipped rather than opened, which would block.
            let fifo = root.path().join("pipe.yaml");
            assert!(std::process::Command::new("mkfifo").arg(&fifo).status().unwrap().success());
            std::os::unix::fs::symlink(&fifo, root.path().join("link.yaml")).unwrap();
            let files = ["pipe.yaml".to_owned(), "link.yaml".to_owned()];
            let matched = files.iter().map(|file| ("**/*.yaml", file)).collect::<Vec<_>>();
            assert_eq!(policies("tetragon-policies", root.path(), matched), vec![]);
        }
    }
}
