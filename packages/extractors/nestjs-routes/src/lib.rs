//! NestJS routes: the routes a NestJS application's controllers declare, read from their TypeScript source without
//! Node, the TypeScript compiler, the repository's `node_modules` or running the application.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the public
//! `projections-extractor-nestjs-routing` library, and its extraction is that library's default composition,
//! `extract(cx, defaults)`, as a custom extractor that composes its own conventions on top runs it. This crate only
//! describes it.

use anyhow::Result;
use projections_extractor_nestjs_routing::{application, defaults, extract};
use projections_extractor_sdk::{Context, Descriptor, Trust};
use serde_json::{Value, json};

pub use projections_extractor_nestjs_routing::sources::{discovered as discovered_source, source_file};

pub const ID: &str = "nestjs-routes";

/// Whether a TypeScript source contains a global prefix whose value the route reader cannot infer: a computed
/// `setGlobalPrefix` argument, unless the call is proven to configure no application (NestJS's own
/// `this.config.setGlobalPrefix(prefix)` inside its `setGlobalPrefix`).
pub fn computed_global_prefix(source: &str) -> Result<bool> {
    let scanned = projections_extractor_nestjs_routing::scan(source)?;
    Ok(scanned.calls.iter().any(|call| {
        call.method() == "setGlobalPrefix"
            && application::global_prefix(call).is_err()
            && !application::not_on_an_application(&scanned, call)
    }))
}

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "NestJS routes",
        description: "A NestJS application's controllers: each route's method, path, controller handler, version and guards",
        schema: "api/v0",
        renderer: "api",
        trust: Trust::None,
        access: projections_extractor_sdk::Access::Files,
        determinism: projections_extractor_sdk::Determinism::Pure,
        inputs: json!({
            "sources": "TypeScript files, folders or globs to read; otherwise every .ts file outside node_modules, build output and tests",
            "globalPrefix": "The global prefix every route has, in place of what setGlobalPrefix sets (\"\" for none); otherwise read from each application's setGlobalPrefix call",
        }),
        template_inputs: None,
        template_execution: None,
        detects: &[
            "*.controller.ts",
            "**/*.controller.ts",
            "*.controller.mts",
            "**/*.controller.mts",
            "*.controller.cts",
            "**/*.controller.cts",
        ],
    }
}

pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let sources = globs(inputs, &["sources"]);
    if sources.is_empty() {
        under(".", &["**/*.ts", "**/*.mts", "**/*.cts"])
    } else {
        sources
    }
}

/// The default pipeline of the `nestjs-routing` library's stages.
pub fn collect(cx: &Context) -> Result<Value> {
    extract(cx, defaults)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computed_prefix_detection_uses_the_route_scanner() {
        for (source, computed) in [
            ("app.setGlobalPrefix(config.get('prefix'), {exclude: ['/']})", true),
            ("app.setGlobalPrefix('api' + suffix)", true),
            ("app.setGlobalPrefix(`api/${version}`)", true),
            ("app.setGlobalPrefix('api', {exclude: ['/']})", false),
            (
                "// app.setGlobalPrefix(config.value)\nconst text = 'app.setGlobalPrefix(value)'",
                false,
            ),
        ] {
            assert_eq!(computed_global_prefix(source).unwrap(), computed, "{source}");
        }
    }

    #[test]
    fn a_computed_prefix_proven_on_no_application_is_not_one_to_configure() {
        // NestJS's own implementation of the method forwards it to its configuration.
        let framework = "export class NestApplication {\n  setGlobalPrefix(prefix: string): this {\n    this.config.setGlobalPrefix(prefix);\n    return this;\n  }\n}\n";
        assert!(!computed_global_prefix(framework).unwrap());
        // An application a factory returns, or a helper named as the method, may be the deployed one.
        for source in [
            "const app = await createApp();\napp.setGlobalPrefix(prefix);\n",
            "export function setGlobalPrefix(app) {\n  app.setGlobalPrefix(prefix);\n}\n",
        ] {
            assert!(computed_global_prefix(source).unwrap(), "{source}");
        }
    }
}
