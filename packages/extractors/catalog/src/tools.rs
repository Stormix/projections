//! The built-ins that run a tool: the programs each runs and what they reach over the network, given its inputs.

use serde_json::Value;

/// What a built-in's tools need, given its inputs: the programs it runs and what they reach over the network.
type Programs = fn(&Value) -> Vec<projections_extractor_sdk::Program>;
type Reaches = fn(&Value) -> Option<projections_extractor_sdk::Network>;

/// For a built-in whose tools reach nothing over the network.
fn reaches_nothing(_inputs: &Value) -> Option<projections_extractor_sdk::Network> {
    None
}

/// For a built-in whose programs `projections doctor` checks itself (the .NET extractors' `dotnet` and its SDK).
fn checked_by_doctor(_inputs: &Value) -> Vec<projections_extractor_sdk::Program> {
    Vec::new()
}

/// Every built-in that runs a tool, with the programs it runs and what they reach over the network. Each entry says
/// both, so a built-in that runs a tool can't leave its network use unsaid ([no surprise network
/// use](../../../../docs/design/proposals/network.md)).
pub(crate) const TOOLS: &[(&str, Programs, Reaches)] = &[
    (
        projections_extractor_terraform_infrastructure::ID,
        projections_extractor_terraform_infrastructure::programs,
        projections_extractor_terraform_infrastructure::network,
    ),
    (
        projections_extractor_azure_what_if::ID,
        projections_extractor_azure_what_if::programs,
        projections_extractor_azure_what_if::network,
    ),
    (
        projections_extractor_cargo_dependencies::ID,
        projections_extractor_cargo_dependencies::programs,
        projections_extractor_cargo_dependencies::network,
    ),
    (
        projections_extractor_rust_public_api::ID,
        projections_extractor_rust_public_api::programs,
        projections_extractor_rust_public_api::network,
    ),
    (
        projections_extractor_go_public_api::ID,
        projections_extractor_go_public_api::programs,
        projections_extractor_go_public_api::network,
    ),
    (
        projections_extractor_go_request_flows::ID,
        projections_extractor_go_request_flows::programs,
        projections_extractor_go_request_flows::network,
    ),
    // Its program uses only Go's standard library, so building it fetches nothing.
    (
        projections_extractor_go_orm_schema::ID,
        projections_extractor_go_orm_schema::programs,
        reaches_nothing,
    ),
    // Its program is a prebuilt jar of first-party code, which reads the revision's files and fetches nothing.
    (
        projections_extractor_jpa_schema::ID,
        projections_extractor_jpa_schema::programs,
        reaches_nothing,
    ),
    (
        projections_extractor_swift_package_dependencies::ID,
        projections_extractor_swift_package_dependencies::programs,
        projections_extractor_swift_package_dependencies::network,
    ),
    (
        projections_extractor_swift_public_api::ID,
        projections_extractor_swift_public_api::programs,
        projections_extractor_swift_public_api::network,
    ),
    // Its program only reads files, so it reaches nothing.
    (
        projections_extractor_aspire_app_model::ID,
        projections_extractor_aspire_app_model::programs,
        reaches_nothing,
    ),
    (
        projections_extractor_python_public_api::ID,
        projections_extractor_python_public_api::programs,
        reaches_nothing,
    ),
    // Its program reads the package's source with PHP's built-in extensions alone.
    (
        projections_extractor_php_public_api::ID,
        projections_extractor_php_public_api::programs,
        reaches_nothing,
    ),
    // Its program reads the migrations and schema dumps with PHP's built-in extensions alone.
    (
        projections_extractor_laravel_schema::ID,
        projections_extractor_laravel_schema::programs,
        reaches_nothing,
    ),
    // Its program reads the route files and routing registrations with PHP's built-in extensions alone.
    (
        projections_extractor_laravel_routes::ID,
        projections_extractor_laravel_routes::programs,
        reaches_nothing,
    ),
    (
        projections_extractor_django_migrations::ID,
        projections_extractor_django_migrations::programs,
        reaches_nothing,
    ),
    (
        projections_extractor_ecto_schema::ID,
        projections_extractor_ecto_schema::programs,
        reaches_nothing,
    ),
    (
        projections_extractor_phoenix_routes::ID,
        projections_extractor_phoenix_routes::programs,
        reaches_nothing,
    ),
    // Importing the project runs whatever it does on import, which rarely reaches the network: offline, it gets the
    // offline variables like any other.
    (
        projections_extractor_django_schema::ID,
        projections_extractor_django_schema::programs,
        reaches_nothing,
    ),
    // These run the command or server the definition names, which declares its own network use (execution.network).
    (
        projections_extractor_scip_file_references::ID,
        projections_extractor_scip_file_references::programs,
        reaches_nothing,
    ),
    (
        projections_extractor_command_output::ID,
        projections_extractor_command_output::programs,
        reaches_nothing,
    ),
    (
        projections_extractor_mcp_server::ID,
        projections_extractor_mcp_server::programs,
        reaches_nothing,
    ),
    (
        projections_extractor_tetragon_policies::ID,
        projections_extractor_tetragon_policies::programs,
        projections_extractor_tetragon_policies::network,
    ),
    // `helm template` of a chart in the repository, and, only with `--remote`, `helm dependency build` of the
    // dependencies its `charts/` directory lacks.
    (
        projections_extractor_kubernetes_resources::ID,
        projections_extractor_kubernetes_resources::programs,
        projections_extractor_kubernetes_resources::network,
    ),
    // The project's own TypeScript compiler, from its installed packages, which downloads nothing.
    (
        projections_extractor_typescript_public_api::ID,
        projections_extractor_typescript_public_api::programs,
        reaches_nothing,
    ),
    (
        projections_extractor_effect_di::ID,
        projections_extractor_effect_di::programs,
        reaches_nothing,
    ),
    (
        projections_extractor_nestjs_di::ID,
        projections_extractor_nestjs_di::programs,
        reaches_nothing,
    ),
    // Node.js alone, running the built-in's own library over the revision's files.
    (
        projections_extractor_nestjs_routes::ID,
        projections_extractor_nestjs_routes::programs,
        reaches_nothing,
    ),
    (
        projections_extractor_spring_di::ID,
        projections_extractor_spring_di::programs,
        projections_extractor_spring_di::network,
    ),
    (
        projections_extractor_nuget_dependencies::ID,
        checked_by_doctor,
        projections_extractor_nuget_dependencies::network,
    ),
    (
        projections_extractor_dotnet_public_api::ID,
        checked_by_doctor,
        projections_extractor_dotnet_public_api::network,
    ),
    (
        projections_extractor_dotnet_di::ID,
        checked_by_doctor,
        projections_extractor_dotnet_di::network,
    ),
    (
        projections_extractor_efcore_schema::ID,
        checked_by_doctor,
        projections_extractor_efcore_schema::network,
    ),
];

/// The built-in that runs a tool `definition` names, from [`TOOLS`].
fn tools(definition: &Value) -> Option<&'static (&'static str, Programs, Reaches)> {
    let id = definition["extractor"].as_str()?;
    TOOLS.iter().find(|(tool, ..)| *tool == id)
}

/// The programs the built-in extractor a `definition` names runs with its inputs, which Projections never installs:
/// none for one that runs nothing, or that isn't built in. The .NET extractors' `dotnet`, and the SDK it needs, are
/// checked by `projections doctor` itself.
pub fn programs(definition: &Value) -> Vec<projections_extractor_sdk::Program> {
    tools(definition).map_or_else(Vec::new, |(_, programs, _)| programs(&definition["inputs"]))
}

/// What the tools of the built-in extractor a `definition` names reach over the network with its inputs: none for one
/// that reaches nothing, or that isn't built in (a custom extractor declares its own with `execution.network`).
pub fn network(definition: &Value) -> Option<projections_extractor_sdk::Network> {
    tools(definition).and_then(|(_, _, network)| network(&definition["inputs"]))
}
