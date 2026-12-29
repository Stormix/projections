//! What doctor says about a renderer named by its package (`{source}`): its `renderer.json`, where its output comes
//! from, and whether it's there. It never runs the build.

use std::path::Path;

use serde_json::Value;

use super::{item, lookup::find_trusted};
use crate::{
    dev_server,
    renderer_source::{self, Location, Output, SOURCE_FILE},
    scaffold,
};

/// The renderer items for `definition` in the checkout at `root`: a built-in renderer, a renderer package, or a
/// bundle, with what its package needs updating.
pub(super) fn items(root: &Path, definition: &Value) -> Vec<Value> {
    let renderer = &definition["renderer"];
    let mut items = Vec::new();
    if let Some(name) = renderer.as_str() {
        items.push(item("pass", "Renderer", format!("Built-in renderer {name}")));
        return items;
    }
    if renderer["source"].is_string() {
        items.push(package(root, definition));
    } else if let Some(bundle) = renderer["bundle"].as_str() {
        items.push(custom_renderer(root, definition, bundle));
    } else {
        return items;
    }
    if let Some(message) = renderer_package(root, definition) {
        items.push(item("warn", "Renderer package", message));
    }
    items
}

/// The renderer item for `definition`'s renderer package in the checkout at `root`.
pub(super) fn package(root: &Path, definition: &Value) -> Value {
    let named = renderer_source::named(definition);
    let Ok(Some(Location::Package(package))) = renderer_source::location(definition) else {
        return item("fail", "Renderer", format!("The renderer package {named} leaves the repository"));
    };
    let source = match std::fs::read(root.join(renderer_source::join(&package, SOURCE_FILE))) {
        Err(_) => {
            return item(
                "fail",
                "Renderer",
                format!("The renderer package {package} has no {SOURCE_FILE}: it gives the renderer's manifest and its output or build"),
            );
        }
        Ok(bytes) => match renderer_source::parse_bytes(&bytes) {
            Ok(source) => source,
            Err(error) => return item("fail", "Renderer", format!("{package}/{SOURCE_FILE} is invalid: {error:#}")),
        },
    };
    let output = renderer_source::join(&package, source.output_path());
    let present = match source.output {
        Output::Directory(_) => root.join(&output).join("index.html").is_file() && root.join(&output).join("renderer.json").is_file(),
        Output::Document(_) => root.join(&output).is_file(),
    };
    if let Some((url, _)) = dev_server::package(root, definition).as_deref().and_then(dev_server::find) {
        return item(
            "pass",
            "Renderer",
            format!("Custom renderer {package}; its development server runs at {url}"),
        );
    }
    let Some(build) = &source.build else {
        return if present {
            item("pass", "Renderer", format!("Custom renderer {package}, its output {output}"))
        } else {
            item(
                "fail",
                "Renderer",
                format!("The custom renderer {package}'s output {output} isn't there"),
            )
        };
    };
    let program = &build.command[0];
    if find_trusted(&root.join(&package), program).is_none() {
        return item(
            "fail",
            "Renderer",
            format!(
                "The custom renderer {package} is built by `{}`, and {program} isn't on PATH; Projections never installs it",
                build.display()
            ),
        );
    }
    let state = if present {
        format!("its output {output} is there")
    } else {
        "it isn't built yet: with --trust, the viewer, images and check build it".to_owned()
    };
    item(
        "pass",
        "Renderer",
        format!("Custom renderer {package}, built by `{}` into {output}; {state}", build.display()),
    )
}

/// Whether the custom renderer is built or its development server runs.
fn custom_renderer(root: &Path, definition: &Value, bundle: &str) -> Value {
    let directory = crate::project::renderer_bundle(definition)
        .ok()
        .flatten()
        .map(|bundle| root.join(bundle));
    let built = directory.is_some_and(|directory| directory.join("index.html").is_file() && directory.join("renderer.json").is_file());
    let package = dev_server::package(root, definition);
    let live = package.as_deref().and_then(dev_server::find);
    match (built, &package, live) {
        (_, _, Some((url, _))) => item(
            "pass",
            "Renderer",
            format!("Custom renderer {bundle}; its development server runs at {url}"),
        ),
        (true, _, None) => item("pass", "Renderer", format!("Custom renderer {bundle}")),
        (false, Some(package), None) => item(
            "fail",
            "Renderer",
            format!(
                "The custom renderer {bundle} isn't built: run npm install && npm run build in {}{}",
                package.strip_prefix(root).unwrap_or(package).display(),
                if find_trusted(root, "npm").is_none() {
                    " (npm isn't on PATH: custom renderers are built with Node and npm)"
                } else {
                    ""
                }
            ),
        ),
        (false, None, None) => item(
            "fail",
            "Renderer",
            format!("The custom renderer bundle {bundle} has no index.html and renderer.json"),
        ),
    }
}

/// Why the custom renderer's package needs updating: its
/// `@githubnext/projections-sdk` is a `file:` path only this machine has, or
/// isn't this CLI's version.
fn renderer_package(root: &Path, definition: &Value) -> Option<String> {
    let package = dev_server::package(root, definition)?;
    let shown = package.strip_prefix(root).unwrap_or(&package).display().to_string();
    scaffold::renderer_package_problems(&package, root, &shown)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_renderer_package_says_where_its_output_comes_from_without_building_it() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("r")).unwrap();
        let write = |fields: Value| {
            let mut source = json!({"format": "projections.renderer", "version": 0, "name": "flags", "title": "Flags", "handles": []});
            source.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
            std::fs::write(root.path().join("r/renderer.json"), source.to_string()).unwrap();
        };
        let definition = json!({"renderer": {"source": "r"}});
        write(json!({"build": {"command": ["node", "build.js"], "output": "out"}}));
        let built = package(root.path(), &definition);
        assert_eq!(built["status"], "pass", "{built}");
        assert!(
            built["message"]
                .as_str()
                .unwrap()
                .contains("built by `node build.js` into r/out; it isn't built yet"),
            "{built}"
        );
        assert!(!root.path().join("r/out").exists(), "doctor runs nothing");
        write(json!({"build": {"command": ["no-such-program-anywhere"], "output": "out"}}));
        assert_eq!(package(root.path(), &definition)["status"], "fail");
        write(json!({"output": "page.html"}));
        assert_eq!(package(root.path(), &definition)["status"], "fail");
        std::fs::write(root.path().join("r/page.html"), "<p>page</p>").unwrap();
        assert_eq!(package(root.path(), &definition)["status"], "pass");
    }
}
