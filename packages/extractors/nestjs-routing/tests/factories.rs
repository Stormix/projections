//! The factories and helpers work as their inputs do: they reject what the definition's inputs reject, and read the
//! global prefix as `inputs.globalPrefix` is read.

use projections_extractor_nestjs_routing::pipeline::Pipeline;
use projections_extractor_nestjs_routing::{
    Options, applications, controllers_stage, defaults, entities_stage, extract, files, global_prefix, nest_packages, options,
    routes_stage, scan_stage, sources, values_stage,
};
use projections_extractor_sdk::{Diagnostic, Failed, Summaries, repository_files, testing};
use serde_json::{Value, json};
use std::fs;
use std::path::Path;

fn run(root: &Path, compose: impl FnOnce(&Options) -> Pipeline) -> anyhow::Result<Value> {
    let definition = json!({"id": "routes", "extractor": "nestjs-routes", "inputs": {}});
    let cx = testing::context(root, definition).with_files(repository_files(root).unwrap());
    testing::extract(&cx, |cx| extract(cx, compose))
}

fn by_hand(sources: Option<Vec<String>>, prefix: Option<&str>) -> Pipeline {
    Pipeline::from(vec![
        files(sources),
        scan_stage(),
        controllers_stage(nest_packages()),
        values_stage(),
        applications(prefix.map(str::to_owned), nest_packages()),
        routes_stage(),
        entities_stage(),
    ])
}

#[test]
fn the_files_stage_and_select_reject_what_inputs_sources_rejects() {
    let root = tempfile::tempdir().unwrap();
    let list = |sources: &[&str]| sources.iter().map(|source| (*source).to_owned()).collect::<Vec<_>>();
    for (given, inputs) in [
        (list(&[]), json!({"sources": []})),
        (list(&[""]), json!({"sources": ""})),
        (list(&[" "]), json!({"sources": " "})),
        (list(&["src", "a\0b"]), json!({"sources": ["src", "a\0b"]})),
    ] {
        let input = options(&json!({"inputs": inputs})).unwrap_err();
        let failure = run(root.path(), |_| by_hand(Some(given.clone()), None)).expect_err(&inputs.to_string());
        assert_eq!(format!("{failure:#}"), format!("{input:#}"), "{inputs}");
        let definition = json!({"id": "routes", "extractor": "nestjs-routes", "inputs": {}});
        let cx = testing::context(root.path(), definition).with_files(vec![]);
        let helper = sources::select(&cx, Some(&given)).expect_err(&inputs.to_string());
        assert_eq!(format!("{helper:#}"), format!("{input:#}"), "{inputs}");
    }
    // Its summary is the built-in's own words; what's wrong with the input is its first error.
    let failed = Failed::summarized(&options(&json!({"inputs": {"sources": []}})).unwrap_err(), Summaries::Sdk);
    assert_eq!(
        failed.summary,
        "inputs.sources names nothing: name at least one file, folder or glob, or leave it out to find the controllers"
    );
    assert_eq!(
        failed.first,
        Some(Diagnostic::new("inputs.sources must name at least one file, folder or glob"))
    );
}

#[test]
fn the_applications_stage_reads_its_prefix_as_inputs_global_prefix_is() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("src")).unwrap();
    let controller = "import { Controller, Get } from '@nestjs/common';\n\n@Controller('orders')\nexport class OrdersController {\n  @Get()\n  list() {}\n}\n";
    fs::write(root.path().join("src/orders.controller.ts"), controller).unwrap();
    for prefix in ["api", "", "/"] {
        let declared = Options {
            global_prefix: Some(prefix.into()),
            ..Options::default()
        };
        let built_in = run(root.path(), |_| defaults(&declared)).unwrap();
        assert_eq!(run(root.path(), |_| by_hand(None, Some(prefix))).unwrap(), built_in, "{prefix:?}");
    }
    assert_eq!(global_prefix(Some("//")), Some(None));
    assert_eq!(global_prefix(Some("api")), Some(Some("api".to_owned())));
    assert_eq!(global_prefix(None), None);
}

#[test]
fn the_files_stage_s_selection_decides_presence_as_inputs_sources_does() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("src")).unwrap();
    fs::write(root.path().join("src/main.ts"), "export const port = 3000;\n").unwrap();
    let selected = Options {
        sources: Some(vec!["src".into()]),
        ..Options::default()
    };
    let definition = json!({"id": "routes", "extractor": "nestjs-routes", "inputs": {"sources": ["src"]}});
    let cx = testing::context(root.path(), definition).with_files(repository_files(root.path()).unwrap());
    let declared = testing::extract(&cx, |cx| extract(cx, defaults)).unwrap();
    assert_eq!(run(root.path(), |_| defaults(&selected)).unwrap(), declared);
    // And a pipeline that discovers the files decides presence as a definition without sources does.
    let definition = json!({"id": "routes", "extractor": "nestjs-routes", "inputs": {"sources": ["src"]}});
    let cx = testing::context(root.path(), definition).with_files(repository_files(root.path()).unwrap());
    let discovered = testing::extract(&cx, |cx| extract(cx, |_| defaults(&Options::default()))).unwrap();
    assert_eq!(discovered, run(root.path(), defaults).unwrap());
}

#[test]
fn the_controllers_and_applications_stages_read_nest_from_the_packages_they_were_made_with() {
    use projections_extractor_nestjs_routing::{STAGE_APPLICATIONS, STAGE_CONTROLLERS};
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("src")).unwrap();
    let controller = "import { Controller, Get } from '../common/nest';\n\n@Controller('reports')\nexport class ReportsController {\n  @Get(':id')\n  show() {}\n}\n";
    fs::write(root.path().join("src/reports.controller.ts"), controller).unwrap();
    let packages = || {
        let mut packages = nest_packages();
        packages.push("../common/nest".to_owned());
        packages
    };
    let routes = |extraction: Value| -> Vec<Value> {
        let entities = extraction["entities"].as_array().unwrap().iter();
        entities
            .filter(|entity| entity["kind"] == "route")
            .map(|entity| entity["id"].clone())
            .collect()
    };
    assert!(routes(run(root.path(), defaults).unwrap()).is_empty());
    let made = Pipeline::from(vec![
        files(None),
        scan_stage(),
        controllers_stage(packages()),
        values_stage(),
        applications(None, packages()),
        routes_stage(),
        entities_stage(),
    ]);
    let by_hand = routes(run(root.path(), |_| made).unwrap());
    assert_eq!(by_hand, [json!("route:/reports/:id GET")]);
    let replaced = run(root.path(), |options| {
        defaults(options)
            .replace(STAGE_CONTROLLERS, controllers_stage(packages()))
            .replace(STAGE_APPLICATIONS, applications(options.global_prefix.clone(), packages()))
    });
    assert_eq!(routes(replaced.unwrap()), by_hand);
}
