use super::*;

/// A listing of `files`, as explore lists them.
fn listing(files: &[String]) -> crate::explore::Listing<'_> {
    crate::explore::Listing {
        files,
        subjects: files,
        every: files,
    }
}

#[test]
fn only_a_project_that_uses_nest_is_proposed() {
    let root = tempfile::tempdir().unwrap();
    let write = |path: &str, text: &str| {
        let path = root.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    // An Angular client's `@NgModule`s.
    write("client/package.json", r#"{"dependencies": {"@angular/core": "^20.0.0"}}"#);
    write(
        "client/src/app/app.module.ts",
        "import {NgModule} from '@angular/core'\n@NgModule({})\nexport class AppModule {}\n",
    );
    let mut files: Vec<String> = ["client/package.json", "client/src/app/app.module.ts"].map(str::to_owned).into();
    let module = files[1].clone();
    let matched = vec![("**/*.module.ts", &module)];
    assert!(excluded(EXTRACTOR, root.path(), &files, &matched));
    assert!(!excluded("typescript-public-api", root.path(), &files, &matched));
    // A package that depends on Nest proposes it, as does a bootstrap file without one (a vendored install).
    write("server/package.json", r#"{"devDependencies": {"@nestjs/core": "^11.0.0"}}"#);
    files.push("server/package.json".to_owned());
    assert!(!excluded(EXTRACTOR, root.path(), &files, &matched));
    files.pop();
    write("client/src/main.ts", "NestFactory.create(AppModule)\n");
    files.push("client/src/main.ts".to_owned());
    assert!(!excluded(EXTRACTOR, root.path(), &files, &matched));
}

#[test]
fn routes_are_proposed_for_nest_controllers_and_not_angularjs_ones() {
    let root = tempfile::tempdir().unwrap();
    let write = |path: &str, text: &str| {
        let path = root.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    write("web/package.json", r#"{"dependencies": {"angular": "^1.8.0"}}"#);
    write(
        "web/app/cart.controller.ts",
        "angular.module('shop').controller('Cart', CartController)\n",
    );
    let mut files: Vec<String> = ["web/package.json", "web/app/cart.controller.ts"].map(str::to_owned).into();
    let controller = files[1].clone();
    let matched = vec![("**/*.controller.ts", &controller)];
    assert!(excluded(ROUTES, root.path(), &files, &matched));
    // A package that depends on `@nestjs/common` alone is enough: the extractor reads only its decorators.
    write("api/package.json", r#"{"dependencies": {"@nestjs/common": "^11.0.0"}}"#);
    files.push("api/package.json".to_owned());
    assert!(!excluded(ROUTES, root.path(), &files, &matched));
    assert!(excluded(EXTRACTOR, root.path(), &files, &matched));
}

#[test]
fn routes_with_a_computed_global_prefix_need_configuration() {
    let root = tempfile::tempdir().unwrap();
    let root = std::fs::canonicalize(root.path()).unwrap();
    let initialized = std::process::Command::new("git")
        .args(["init", "-q", "--template="])
        .current_dir(&root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .unwrap();
    assert!(initialized.status.success(), "{initialized:?}");
    for (file, text) in [
        ("package.json", r#"{"dependencies":{"@nestjs/common":"^11.0.0"}}"#),
        (
            "src/orders.controller.ts",
            "import {Controller, Get} from '@nestjs/common'; @Controller('orders') class Orders { @Get() list() {} }",
        ),
        (
            "src/main.ts",
            "const app = await NestFactory.create(AppModule); app.setGlobalPrefix(config.get('prefix'), {exclude: ['/']});",
        ),
    ] {
        let path = root.join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    let candidates = crate::explore::candidates(&crate::runtime::Runner::new(root.clone(), false), &root).unwrap();
    let routes = candidates.iter().find(|candidate| candidate["extractor"] == ROUTES).unwrap();
    assert!(
        routes["needs"]
            .as_array()
            .is_some_and(|needs| needs.iter().any(|need| need["kind"] == "configuration"
                && need["message"]
                    .as_str()
                    .is_some_and(|message| message.contains("inputs.globalPrefix")))),
        "{routes}"
    );
}

#[test]
fn routes_only_need_a_prefix_for_selected_computed_calls_without_an_override() {
    let root = tempfile::tempdir().unwrap();
    for (file, text) in [
        ("src/main.ts", "app.setGlobalPrefix(config.get('prefix'), {exclude: ['/']});"),
        ("src/literal.ts", "app.setGlobalPrefix('api'); // app.setGlobalPrefix(computed)"),
        ("src/main.spec.ts", "app.setGlobalPrefix(computed);"),
    ] {
        let path = root.path().join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    let files: Vec<String> = ["src/main.ts", "src/literal.ts", "src/main.spec.ts"].map(str::to_owned).into();
    let needs = |inputs: Value| routes(root.path(), &files, &[], &json!({"inputs": inputs}));
    assert!(needs(json!({})).is_some());
    assert!(needs(json!({"globalPrefix": "api"})).is_none());
    assert!(needs(json!({"globalPrefix": ""})).is_none());
    assert!(needs(json!({"sources": "src/literal.ts"})).is_none());
    assert!(needs(json!({"sources": "src/main.ts"})).is_some());
    assert!(needs(json!({"sources": "src"})).is_some());
    assert!(needs(json!({"sources": "**/*.spec.ts"})).is_some());
    let scoped = |scope: Value| {
        routes(
            root.path(),
            &files,
            &[],
            &json!({"extractor": ROUTES, "execution": {"scope": scope}}),
        )
    };
    assert!(scoped(json!(["src/literal.ts"])).is_none());
    assert!(scoped(json!(["src/main.ts"])).is_some());
    assert!(scoped(json!(["other/**"])).is_none());
    assert!(scoped(json!(["src/*.ts"])).is_some());
    // A file past the cap isn't read, and the need says so rather than nothing.
    let mut many = vec!["src/literal.ts".to_owned(); MOST_READ];
    many.push("src/main.ts".to_owned());
    let partial = routes(root.path(), &many, &[], &json!({"extractor": ROUTES})).unwrap();
    assert!(partial[0]["message"].as_str().unwrap().contains("leaving 1 unread"), "{partial:?}");
    std::fs::remove_file(root.path().join("src/main.ts")).unwrap();
    assert!(needs(json!({})).is_none());
}

#[test]
fn nest_s_own_forwarding_call_reads_as_a_computed_prefix() {
    // Explore reads the text without Node, so it can't tell which object a call is on: NestJS's own implementation of
    // the method, which forwards it to its configuration and sets no application's prefix, reads as a computed one, and
    // the proposal asks for inputs.globalPrefix. The route reader, which reads the program, sets no prefix from it.
    let root = tempfile::tempdir().unwrap();
    let file = "src/nest-application.ts";
    let text = "export class NestApplication {\n  setGlobalPrefix(prefix: string): this {\n    this.config.setGlobalPrefix(prefix);\n    return this;\n  }\n}\n";
    std::fs::create_dir_all(root.path().join("src")).unwrap();
    std::fs::write(root.path().join(file), text).unwrap();
    let files = vec![file.to_owned()];
    let needs = routes(root.path(), &files, &[], &json!({"inputs": {}})).unwrap();
    assert_eq!(
        needs[0]["message"],
        "src/nest-application.ts sets a computed global prefix: set inputs.globalPrefix to its value if it applies to every application, so routes can be resolved"
    );
    assert!(routes(root.path(), &files, &[], &json!({"inputs": {"globalPrefix": ""}})).is_none());
}

#[test]
fn a_computed_prefix_past_the_cap_is_read_beside_its_bootstrap_or_reported_unread() {
    let root = tempfile::tempdir().unwrap();
    let controller = "apps/worker/src/app/health/health.controller.ts".to_owned();
    for (file, text) in [
        ("libs/shared/src/constants.ts", "export const CONTEXT_PATH = '';"),
        (
            "apps/worker/src/bootstrap.ts",
            "import {NestFactory} from '@nestjs/core'; const app = await NestFactory.create(WorkerModule); configure(app);",
        ),
        (
            "apps/worker/src/setup.ts",
            "export function configure(app) { app.setGlobalPrefix(`${CONTEXT_PATH}v1`); }",
        ),
        (
            controller.as_str(),
            "import {Controller, Get} from '@nestjs/common'; @Controller('health') class Health { @Get() check() {} }",
        ),
    ] {
        let path = root.path().join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    // The application's files come after more files than the cap, as novu's worker does.
    let mut files = vec!["libs/shared/src/constants.ts".to_owned(); MOST_READ];
    files.extend(["apps/worker/src/bootstrap.ts", "apps/worker/src/setup.ts", controller.as_str()].map(str::to_owned));
    let matched = [("**/*.controller.ts", &controller)];
    let needs = routes(root.path(), &files, &matched, &json!({"extractor": ROUTES})).unwrap();
    let message = needs[0]["message"].as_str().unwrap();
    assert!(
        message.starts_with("apps/worker/src/setup.ts sets a computed global prefix"),
        "{message}"
    );
    // Without a controller to find the bootstrap by, the cap leaves the application's files unread, and the need says so.
    let needs = routes(root.path(), &files, &[], &json!({"extractor": ROUTES})).unwrap();
    let message = needs[0]["message"].as_str().unwrap();
    assert!(
        message.contains("leaving 3 unread") && message.contains("inputs.globalPrefix"),
        "{message}"
    );
}

#[test]
fn a_bootstrap_is_read_only_as_a_small_enough_file() {
    let root = tempfile::tempdir().unwrap();
    let controller = "src/health.controller.ts".to_owned();
    let large = format!("NestFactory.create(AppModule);{}", " ".repeat(MAX_SOURCE_BYTES as usize));
    for (file, text) in [("src/main.ts", large.as_str()), (controller.as_str(), "export class Health {}")] {
        std::fs::create_dir_all(root.path().join("src")).unwrap();
        std::fs::write(root.path().join(file), text).unwrap();
    }
    let files: Vec<String> = ["src/main.ts", controller.as_str()].map(str::to_owned).into();
    assert!(bootstraps(root.path(), &files, &[("**/*.controller.ts", &controller)]).is_empty());
}

#[test]
fn an_application_in_a_workspace_package_is_found_with_its_own_typescript() {
    let root = tempfile::tempdir().unwrap();
    let write = |path: &str, text: &str| {
        let path = root.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    write("package.json", r#"{"name": "repo", "private": true}"#);
    write("pnpm-lock.yaml", "");
    write("server/package.json", r#"{"name": "server"}"#);
    write(
        "server/src/main.ts",
        "import {NestFactory} from '@nestjs/core'\nimport {AppModule} from './app.module'\nNestFactory.create(AppModule)\n",
    );
    write("server/src/app.module.ts", "export class AppModule {}");
    write("server/src/users/users.module.ts", "export class UsersModule {}");
    write("server/src/main.spec.ts", "NestFactory.create(AppModule)");
    let files: Vec<String> = [
        "package.json",
        "server/package.json",
        "server/src/main.ts",
        "server/src/main.spec.ts",
        "server/src/app.module.ts",
        "server/src/users/users.module.ts",
    ]
    .map(str::to_owned)
    .into();
    let matched: Vec<(&str, &String)> = vec![("**/*.module.ts", &files[4]), ("**/*.module.ts", &files[5])];
    let mut definition = json!({"id": EXTRACTOR, "extractor": EXTRACTOR, "renderer": "dependency-injection"});
    // Nothing is installed: the proposal needs TypeScript and NestJS, each from the server package.
    let needs = prepare(
        &mut definition,
        EXTRACTOR,
        root.path(),
        &listing(&files),
        &matched,
        &Committed::working_tree(root.path()),
        None,
    )
    .unwrap();
    assert_eq!(definition["inputs"]["entry"], "server/src/main.ts");
    let messages: Vec<&str> = needs.iter().map(|need| need["message"].as_str().unwrap()).collect();
    assert_eq!(
        messages,
        [
            "the repository's own TypeScript isn't installed: run pnpm install",
            "the application's own @nestjs/core isn't installed: run pnpm install"
        ]
    );
    // TypeScript and NestJS installed in the workspace package, not at the root, are found there.
    write(
        "server/node_modules/typescript/package.json",
        r#"{"name": "typescript", "version": "5.9.3"}"#,
    );
    write(
        "server/node_modules/@nestjs/core/package.json",
        r#"{"name": "@nestjs/core", "version": "10.4.0"}"#,
    );
    let mut definition = json!({"id": EXTRACTOR, "extractor": EXTRACTOR, "renderer": "dependency-injection"});
    assert_eq!(
        prepare(
            &mut definition,
            EXTRACTOR,
            root.path(),
            &listing(&files),
            &matched,
            &Committed::working_tree(root.path()),
            None
        )
        .unwrap(),
        Vec::<Value>::new()
    );
    // Upgraded only in the working tree, it is still too old at every revision that installs what the last commit
    // declares.
    let commit = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(commit.path().join("server")).unwrap();
    std::fs::write(
        commit.path().join("server/package.json"),
        r#"{"dependencies": {"@nestjs/core": "^8.4.7", "typescript": "^5.9.3"}}"#,
    )
    .unwrap();
    let needs = prepare(
        &mut definition,
        EXTRACTOR,
        root.path(),
        &listing(&files),
        &matched,
        &Committed::working_tree(commit.path()),
        None,
    )
    .unwrap();
    assert_eq!(
        needs,
        [json!({"kind": "install", "message": format!(
            "the application's @nestjs/core is ^8.4.7 in server/package.json, older than 9.3, which has the preview mode the extractor reads: upgrade it (upgraded only in this working tree: {})",
            super::super::committed::EVERY_REVISION)})]
    );
    // Installed only in the working tree, while the last commit's lockfile has none, every revision lacks it.
    std::fs::write(
        commit.path().join("server/pnpm-lock.yaml"),
        "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies: {}\n",
    )
    .unwrap();
    let needs = prepare(
        &mut definition,
        EXTRACTOR,
        root.path(),
        &listing(&files),
        &matched,
        &Committed::working_tree(commit.path()),
        None,
    )
    .unwrap();
    let messages: Vec<&str> = needs.iter().map(|need| need["message"].as_str().unwrap()).collect();
    assert!(
        messages.iter().any(|message| message.starts_with(
            "the application's own @nestjs/core isn't in server/pnpm-lock.yaml: add it (installed only in this working tree: "
        )),
        "{messages:?}"
    );
    // A NestJS too old for preview mode is a need.
    write(
        "server/node_modules/@nestjs/core/package.json",
        r#"{"name": "@nestjs/core", "version": "8.4.7"}"#,
    );
    let needs = prepare(
        &mut definition,
        EXTRACTOR,
        root.path(),
        &listing(&files),
        &matched,
        &Committed::working_tree(root.path()),
        None,
    )
    .unwrap();
    assert!(needs[0]["message"].as_str().unwrap().contains("older than 9.3"), "{needs:?}");
    // Two bootstrap files need configuration.
    write("server/src/worker.ts", "NestFactory.createMicroservice(AppModule)");
    let files: Vec<String> = files.iter().cloned().chain(["server/src/worker.ts".to_owned()]).collect();
    let matched: Vec<(&str, &String)> = vec![("**/*.module.ts", &files[4])];
    let mut definition = json!({"id": EXTRACTOR, "extractor": EXTRACTOR, "renderer": "dependency-injection"});
    let needs = prepare(
        &mut definition,
        EXTRACTOR,
        root.path(),
        &listing(&files),
        &matched,
        &Committed::working_tree(root.path()),
        None,
    )
    .unwrap();
    assert!(definition["inputs"].get("entry").is_none());
    assert_eq!(needs[0]["kind"], "configuration");
    assert!(
        needs[0]["message"]
            .as_str()
            .unwrap()
            .contains("server/src/main.ts, server/src/worker.ts"),
        "{needs:?}"
    );
    assert!(
        prepare(
            &mut definition,
            "spring-di",
            root.path(),
            &listing(&files),
            &matched,
            &Committed::working_tree(root.path()),
            None
        )
        .is_none()
    );
    // A bootstrap file at the root is found from a module below it.
    write("main.ts", "NestFactory.create(AppModule)");
    let files: Vec<String> = ["main.ts".to_owned(), "app/app.module.ts".to_owned()].into();
    let matched: Vec<(&str, &String)> = vec![("**/*.module.ts", &files[1])];
    let mut definition = json!({"id": EXTRACTOR, "extractor": EXTRACTOR, "renderer": "dependency-injection"});
    prepare(
        &mut definition,
        EXTRACTOR,
        root.path(),
        &listing(&files),
        &matched,
        &Committed::working_tree(root.path()),
        None,
    )
    .unwrap();
    assert_eq!(definition["inputs"]["entry"], "main.ts");
}

#[test]
fn an_application_whose_bootstrap_files_are_beside_its_modules_is_judged_by_its_package() {
    let root = tempfile::tempdir().unwrap();
    let write = |path: &str, text: &str| {
        let path = root.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    // A workspace whose server runs as native ES modules, bootstraps from a directory beside its modules, and has
    // TypeScript and NestJS installed only in its own package.
    write("package.json", r#"{"name": "repo", "private": true}"#);
    write("pnpm-lock.yaml", "");
    write("server/package.json", r#"{"name": "server", "type": "module"}"#);
    write(
        "server/node_modules/typescript/package.json",
        r#"{"name": "typescript", "version": "6.0.2"}"#,
    );
    write(
        "server/node_modules/@nestjs/core/package.json",
        r#"{"name": "@nestjs/core", "version": "12.0.0"}"#,
    );
    write("server/src/workers/api.ts", "await NestFactory.create(ApiModule)");
    write(
        "server/src/workers/microservices.ts",
        "await NestFactory.createApplicationContext(AppModule)",
    );
    let files: Vec<String> = [
        "package.json",
        "server/package.json",
        "server/src/app.module.ts",
        "server/src/workers/api.ts",
        "server/src/workers/microservices.ts",
    ]
    .map(str::to_owned)
    .into();
    let matched: Vec<(&str, &String)> = vec![("**/*.module.ts", &files[2])];
    let template = json!({"id": EXTRACTOR, "extractor": EXTRACTOR, "renderer": "dependency-injection"});
    let committed = Committed::working_tree(root.path());
    let mut definition = template.clone();
    let needs = prepare(
        &mut definition,
        EXTRACTOR,
        root.path(),
        &listing(&files),
        &matched,
        &committed,
        None,
    )
    .unwrap();
    // Only the configuration: no TypeScript install at the root, which none would put there, and nothing about ES
    // modules, which load as they run.
    assert_eq!(
        needs,
        [json!({"kind": "configuration", "message":
            "several files call NestFactory (server/src/workers/api.ts, server/src/workers/microservices.ts): set inputs.entry to the application's main file"})]
    );
    // Adopted with its entry, it needs nothing.
    let adopted = json!({"id": EXTRACTOR, "extractor": EXTRACTOR, "inputs": {"entry": "server/src/workers/api.ts"}});
    let needs = prepare(
        &mut template.clone(),
        EXTRACTOR,
        root.path(),
        &listing(&files),
        &matched,
        &committed,
        Some(&adopted),
    );
    assert_eq!(needs.unwrap(), Vec::<Value>::new());
    // What its package lacks is a need, wherever the configuration points.
    std::fs::remove_dir_all(root.path().join("server/node_modules/typescript")).unwrap();
    let needs = prepare(
        &mut template.clone(),
        EXTRACTOR,
        root.path(),
        &listing(&files),
        &matched,
        &committed,
        None,
    )
    .unwrap();
    assert_eq!(needs.len(), 2, "{needs:?}");
    assert_eq!(
        needs[1]["message"],
        "the repository's own TypeScript isn't installed: run pnpm install"
    );
    let module = json!({"id": EXTRACTOR, "extractor": EXTRACTOR, "inputs": {"module": "server/src/app.module.ts#AppModule"}});
    let needs = prepare(
        &mut template.clone(),
        EXTRACTOR,
        root.path(),
        &listing(&files),
        &matched,
        &committed,
        Some(&module),
    )
    .unwrap();
    assert_eq!(needs.len(), 1, "{needs:?}");
    // A snapshot runs nothing.
    let snapshot = json!({"id": EXTRACTOR, "extractor": EXTRACTOR, "inputs": {"snapshot": "nestjs.json"}});
    let needs = prepare(
        &mut template.clone(),
        EXTRACTOR,
        root.path(),
        &listing(&files),
        &matched,
        &committed,
        Some(&snapshot),
    );
    assert_eq!(needs.unwrap(), Vec::<Value>::new());
}

#[test]
fn an_application_that_imports_unbuilt_workspace_packages_needs_them_built() {
    let root = tempfile::tempdir().unwrap();
    let write = |path: &str, text: &str| {
        let path = root.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    write("package.json", r#"{"name": "repo", "private": true}"#);
    write("pnpm-lock.yaml", "");
    // An SDK whose declarations are committed but whose JavaScript is build output, a napi-rs package whose entry
    // point is build output, and a package whose entry point is committed.
    write(
        "packages/sdk/package.json",
        r#"{"name": "@acme/sdk", "exports": {".": {"types": "./index.d.ts", "default": "./dist/index.js"}}}"#,
    );
    write("packages/sdk/index.d.ts", "export declare const sdk: number\n");
    write("packages/sdk/tsconfig.json", "{}");
    write("packages/sdk/src/index.ts", "export const sdk = 1\n");
    write(
        "packages/native/package.json",
        r#"{"name": "@acme/native", "main": "dist/index.js", "napi": {"binaryName": "native"}, "devDependencies": {"@napi-rs/cli": "^3.0.0"}}"#,
    );
    write("packages/native/src/lib.rs", "");
    write("packages/util/package.json", r#"{"name": "@acme/util", "main": "src/index.ts"}"#);
    write("packages/util/src/index.ts", "export const util = 1\n");
    write(
        "server/package.json",
        r#"{"name": "server", "dependencies": {"@acme/sdk": "workspace:*", "@acme/native": "workspace:*", "@acme/util": "workspace:*", "@nestjs/core": "^11.0.0"}}"#,
    );
    // A project reference builds nothing and leaves Node loading the SDK's build output.
    write("server/tsconfig.json", r#"{"references": [{"path": "../packages/sdk"}]}"#);
    write(
        "server/src/main.ts",
        "import {NestFactory} from '@nestjs/core'\nimport {AppModule} from './app.module'\nNestFactory.create(AppModule)\n",
    );
    write(
        "server/src/app.module.ts",
        "import {sdk} from '@acme/sdk'\nimport {native} from '@acme/native'\nimport {util} from '@acme/util'\nexport class AppModule {}\n",
    );
    write(
        "server/node_modules/typescript/package.json",
        r#"{"name": "typescript", "version": "5.9.3"}"#,
    );
    write(
        "server/node_modules/@nestjs/core/package.json",
        r#"{"name": "@nestjs/core", "version": "11.1.0"}"#,
    );
    let files: Vec<String> = [
        "package.json",
        "packages/native/package.json",
        "packages/native/src/lib.rs",
        "packages/sdk/index.d.ts",
        "packages/sdk/package.json",
        "packages/sdk/src/index.ts",
        "packages/sdk/tsconfig.json",
        "packages/util/package.json",
        "packages/util/src/index.ts",
        "server/package.json",
        "server/src/app.module.ts",
        "server/src/main.ts",
        "server/tsconfig.json",
    ]
    .map(str::to_owned)
    .into();
    let matched: Vec<(&str, &String)> = vec![("**/*.module.ts", &files[10])];
    let mut definition = json!({"id": EXTRACTOR, "extractor": EXTRACTOR, "renderer": "dependency-injection"});
    let needs = prepare(
        &mut definition,
        EXTRACTOR,
        root.path(),
        &listing(&files),
        &matched,
        &Committed::working_tree(root.path()),
        None,
    )
    .unwrap();
    let builds: Vec<&str> = needs
        .iter()
        .filter(|need| need["kind"] == "build")
        .map(|need| need["message"].as_str().unwrap())
        .collect();
    assert_eq!(builds.len(), 2, "{needs:?}");
    assert!(
        builds[0].starts_with("its sources import @acme/native, a package of this repository whose entry point isn't committed (packages/native/dist/index.js is build output; its build compiles native code, which needs a Rust toolchain, for napi-rs): every revision a sweep or comparison reads needs packages/native built first"),
        "{}",
        builds[0]
    );
    assert!(
        builds[0].ends_with("compilerOptions.paths in server/tsconfig.json"),
        "{}",
        builds[0]
    );
    assert!(
        builds[1].starts_with("its sources import @acme/sdk, a package of this repository whose entry point isn't committed (packages/sdk/dist/index.js is build output)"),
        "{}",
        builds[1]
    );
    assert_eq!(needs.len(), 2, "nothing else is missing: {needs:?}");
}
