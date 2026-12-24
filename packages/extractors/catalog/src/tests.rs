use super::*;

#[test]
fn descriptors_match_their_registered_ids_and_ids_are_unique() {
    let mut seen = std::collections::BTreeSet::new();
    for (id, extractor) in IDS.iter().zip(EXTRACTORS) {
        assert_eq!((extractor.descriptor)().id, *id);
        assert_eq!(extractor.id, *id);
        assert!(seen.insert(*id), "{id} is registered twice");
        // An extractor that only reads files is a function of them.
        let descriptor = (extractor.descriptor)();
        if descriptor.access == projections_extractor_sdk::Access::Files {
            assert_eq!(descriptor.determinism, projections_extractor_sdk::Determinism::Pure, "{id}");
        }
    }
    assert_eq!(IDS.len(), EXTRACTORS.len());
}

#[test]
fn every_built_in_that_may_run_a_tool_says_whose_packages_it_reads() {
    for (id, extractor) in IDS.iter().zip(EXTRACTORS) {
        let checkout = (extractor.descriptor)().access == projections_extractor_sdk::Access::Checkout;
        assert!(
            !checkout || PACKAGES.iter().any(|(listed, _)| listed == id),
            "{id} is missing from PACKAGES"
        );
    }
    for (id, _) in PACKAGES {
        assert!(IDS.contains(id), "{id} is no built-in extractor");
    }
    assert_eq!(packages("dotnet-public-api"), Packages::Of(&[Ecosystem::DotNet]));
    assert_eq!(packages("github-actions-jobs"), Packages::Of(&[]));
    assert_eq!(packages("no-such-extractor"), Packages::Any);
}

#[test]
fn every_built_in_that_runs_a_tool_says_what_it_reaches_over_the_network() {
    for (id, extractor) in IDS.iter().zip(EXTRACTORS) {
        let runs_tools = (extractor.descriptor)().trust == projections_extractor_sdk::Trust::WhenExecutingTools;
        assert!(
            !runs_tools || TOOLS.iter().any(|(listed, ..)| listed == id),
            "{id} is missing from TOOLS"
        );
    }
    for (id, ..) in TOOLS {
        assert!(IDS.contains(id), "{id} is no built-in extractor");
    }
    let definition = |extractor: &str, inputs: Value| json!({"extractor": extractor, "inputs": inputs});
    // A live service, unless a saved result is read.
    let live = network(&definition("azure-what-if", json!({"templateFile": "main.bicep"}))).unwrap();
    assert_eq!(live.kind, projections_extractor_sdk::NetworkKind::LiveService);
    assert!(network(&definition("azure-what-if", json!({"whatIfJsonPath": "w.json"}))).is_none());
    assert_eq!(
        network(&definition("terraform-infrastructure", json!({}))).unwrap().kind,
        projections_extractor_sdk::NetworkKind::LiveService
    );
    assert!(network(&definition("terraform-infrastructure", json!({"planPath": "p.tfplan"}))).is_none());
    // A registry, with an offline mode or none.
    let cargo = network(&definition("cargo-dependencies", json!({}))).unwrap();
    assert_eq!(cargo.offline, projections_extractor_sdk::Offline::Supported);
    let restore = network(&definition("nuget-dependencies", json!({}))).unwrap();
    assert!(matches!(restore.offline, projections_extractor_sdk::Offline::Unavailable(Some(_))));
    assert!(network(&definition("nuget-dependencies", json!({"assetsPaths": ["a.json"]}))).is_none());
    // Nothing, for a built-in that reads files or runs only the project's own compiler, or a custom extractor.
    assert!(network(&definition("typescript-public-api", json!({}))).is_none());
    assert!(network(&definition("github-actions-jobs", json!({}))).is_none());
    assert!(network(&json!({"extractor": {"command": ["npx", "-y", "tool"]}})).is_none());
}

#[test]
fn identity_versions_name_registered_extractors() {
    for (id, version) in IDENTITY_VERSIONS {
        assert!(IDS.contains(id), "{id} is no built-in extractor");
        assert!(version.parse::<u32>().is_ok_and(|number| number > 1), "{id}: {version}");
    }
    assert_eq!(identity_version("cargo-dependencies"), "2");
    assert_eq!(identity_version("nestjs-di"), "4");
    assert_eq!(identity_version("spring-di"), "2");
    assert_eq!(identity_version("dotnet-public-api"), "3");
    assert_eq!(identity_version("dotnet-di"), "3");
    assert_eq!(identity_version("aspire-app-model"), "2");
    assert_eq!(identity_version("workspace-dependencies"), "1");
}

#[test]
fn extractors_that_only_read_files_keep_the_static_timeout_and_toolchains_get_minutes() {
    for extractor in EXTRACTORS {
        let descriptor = (extractor.descriptor)();
        let id = extractor.id;
        assert!(extractor.timeout_ms <= 3_600_000, "{id} exceeds the longest execution.timeoutMs");
        if descriptor.access == projections_extractor_sdk::Access::Files && descriptor.trust == Trust::None {
            assert_eq!(extractor.timeout_ms, STATIC_TIMEOUT_MS, "{id}");
        } else if descriptor.trust != Trust::None {
            // Minutes: three to five, or what a cold run on a small machine was seen to need.
            assert!(
                (180_000..=300_000).contains(&extractor.timeout_ms)
                    || [GO_PUBLIC_API_TIMEOUT_MS, NUGET_DEPENDENCIES_TIMEOUT_MS].contains(&extractor.timeout_ms),
                "{id}"
            );
        }
        // A proposal relies on the default rather than writing a shorter timeout of its own.
        if let Some(timeout) = descriptor
            .template_execution
            .as_ref()
            .and_then(|execution| execution["timeoutMs"].as_u64())
        {
            assert!(timeout >= extractor.timeout_ms, "{id}'s template shortens its default");
        }
    }
    assert_eq!(default_timeout_ms("dotnet-di"), Some(300_000));
    assert_eq!(default_timeout_ms("github-actions-jobs"), Some(STATIC_TIMEOUT_MS));
    assert_eq!(default_timeout_ms("no-such-extractor"), None);
}

#[test]
fn public_api_templates_name_the_api_compatibility_comparator() {
    let catalog = catalog();
    let comparator = |id: &str| {
        catalog["extractors"]
            .as_array()
            .unwrap()
            .iter()
            .find(|extractor| extractor["id"] == id)
            .unwrap()["template"]["comparator"]
            .clone()
    };
    for (id, _) in COMPARATORS {
        assert_eq!(comparator(id), "api-compatibility", "{id}");
    }
    // Only the ecosystems the comparator has rules for.
    assert!(comparator("swift-public-api").is_null());
    assert!(comparator("workspace-dependencies").is_null());
}
