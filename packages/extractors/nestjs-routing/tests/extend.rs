//! The extension conformance test (docs/design/built-ins-from-public-parts.md): a team's controller decorator composed
//! on top of the built-in's default composition, through the public library alone, without changing the built-in. Its
//! stage is the example the README's "Extending" section shows.

use projections_extractor_nestjs_routing::{
    Controller, Nest, Options, STAGE_APPLICATIONS, STAGE_CONTROLLERS, STAGE_FILES, Stage, applications, controllers_stage, defaults,
    extract, nest_packages, pipeline::Pipeline,
};
use projections_extractor_sdk::{repository_files, testing};
use serde_json::{Map, Value, json};
use std::fs;

const MAIN: &str =
    "import { NestFactory } from '@nestjs/core';\nconst app = await NestFactory.create(AppModule);\napp.setGlobalPrefix('api');\n";

const ORDERS: &str = r#"import { Controller, Get } from '@nestjs/common';

@Controller('orders')
export class OrdersController {
  @Get()
  list() {}
}
"#;

/// A controller declared with the team's own decorator, `applyDecorators(Controller(path), UseGuards(ApiKeyGuard))`.
const REPORTS: &str = r#"import { Get } from '@nestjs/common';
import { ApiController } from '../common/api-controller';

@ApiController('reports')
export class ReportsController {
  @Get(':id')
  show() {}
}
"#;

/// The team's convention: a class `@ApiController` decorates is a controller, with its arguments, behind the API key
/// guard.
fn api_controllers() -> Stage {
    Stage::new("api-controllers", |routing| {
        let packages = nest_packages();
        for file in &routing.files {
            let nest = Nest::of(&file.scanned.imports, &packages);
            for class in &file.scanned.classes {
                if let Some(decorator) = class.decorators.iter().find(|decorator| decorator.name == "ApiController") {
                    let mut controller = Controller::with(&file.path, class, &nest, decorator);
                    controller.enhancers.guards.insert(0, "ApiKeyGuard".to_owned());
                    routing.controllers.push(controller);
                }
            }
        }
        Ok(())
    })
}

/// The conventions on top of the built-in.
fn compose(options: &Options) -> Pipeline {
    defaults(options).after(STAGE_CONTROLLERS, [api_controllers()])
}

/// The entities `pipeline` draws of an application with both controllers, by ID.
fn entities(compose: impl FnOnce(&Options) -> Pipeline) -> Map<String, Value> {
    let root = tempfile::tempdir().unwrap();
    for (path, text) in [
        ("src/main.ts", MAIN),
        ("src/orders/orders.controller.ts", ORDERS),
        ("src/reports/reports.controller.ts", REPORTS),
    ] {
        let path = root.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
    let definition = json!({"id": "routes", "extractor": "nestjs-routes", "inputs": {}});
    let cx = testing::context(root.path(), definition).with_files(repository_files(root.path()).unwrap());
    let extraction = testing::extract(&cx, |cx| extract(cx, compose)).unwrap();
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entity| (entity["id"].as_str().unwrap().to_owned(), entity.clone()))
        .collect()
}

#[test]
fn a_teams_controller_decorator_composes_on_the_default() {
    let built_in = entities(defaults);
    let extended = entities(compose);

    // The built-in can't know the team's decorator: the reports controller has no routes.
    assert_eq!(built_in.keys().collect::<Vec<_>>(), ["route:/api/orders GET"]);

    let reports = &extended["route:/api/reports/:id GET"];
    assert_eq!(reports["data"]["controller"], "ReportsController");
    assert_eq!(reports["data"]["guards"], json!(["ApiKeyGuard"]));
    assert_eq!(reports["evidence"][0]["location"]["line"], 7);

    // Everything else the built-in draws is there, as the built-in draws it.
    for (id, entity) in &built_in {
        assert_eq!(extended.get(id), Some(entity), "{id}");
    }
}

#[test]
fn a_package_that_re_exports_nest_s_decorators_is_read_as_nest() {
    let mut re_exported = nest_packages();
    re_exported.push("../common/api-controller".to_owned());
    let source = REPORTS
        .replace("ApiController", "Controller")
        .replace("{ Get } from '@nestjs/common'", "{ Get } from '../common/api-controller'");
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("src")).unwrap();
    fs::write(root.path().join("src/reports.controller.ts"), source).unwrap();
    let cx = || {
        let definition = json!({"id": "routes", "extractor": "nestjs-routes", "inputs": {}});
        testing::context(root.path(), definition).with_files(repository_files(root.path()).unwrap())
    };
    let built_in = testing::extract(&cx(), |cx| extract(cx, defaults)).unwrap();
    assert_eq!(built_in["presence"], "absent");
    let extended = testing::extract(&cx(), |cx| {
        extract(cx, |options| {
            defaults(options)
                .replace(STAGE_CONTROLLERS, controllers_stage(re_exported.clone()))
                .replace(STAGE_APPLICATIONS, applications(options.global_prefix.clone(), re_exported))
        })
    })
    .unwrap();
    assert_eq!(extended["entities"][0]["id"], "route:/reports/:id GET");
}

#[test]
fn a_composition_naming_a_stage_it_lacks_fails() {
    let root = tempfile::tempdir().unwrap();
    let definition = json!({"id": "routes", "extractor": "nestjs-routes", "inputs": {}});
    let cx = testing::context(root.path(), definition).with_files(vec![]);
    let error = extract(&cx, |options| defaults(options).after("controllers", [api_controllers()]))
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("a stage after `controllers`")
            && error.contains("nestjs-routes/files, nestjs-routes/scan, nestjs-routes/controllers, nestjs-routes/values, nestjs-routes/applications, nestjs-routes/routes, nestjs-routes/entities"),
        "{error}"
    );
}

#[test]
fn a_missing_stage_fails_the_composition_before_an_earlier_stage_that_fails() {
    let root = tempfile::tempdir().unwrap();
    let definition = json!({"id": "routes", "extractor": "nestjs-routes", "inputs": {}});
    let cx = testing::context(root.path(), definition).with_files(vec![]);
    let failing = Stage::new("fails", |_| anyhow::bail!("an earlier stage failed"));
    let error = extract(&cx, |options| {
        defaults(options)
            .before(STAGE_FILES, [failing])
            .after("controllers", [api_controllers()])
    })
    .unwrap_err()
    .to_string();
    assert!(error.contains("a stage after `controllers`, which it doesn't have"), "{error}");
}
