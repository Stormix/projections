use super::{Expr, scan};

const SOURCE: &str = r#"
import { Controller, Get as Fetch, Post, UseGuards } from '@nestjs/common';
import * as common from '@nestjs/common';
import type { Request } from 'express';
import Default, { Injectable } from './injectable';

@Controller({ path: 'orders', version: ['1', '2'], host: 'api.example.com' })
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class OrdersController {
  private readonly cache = new Map<string, number>()
  static label = 'orders'
  handler = async () => {
    return { ok: true }
  }

  constructor(@Inject(TOKEN) private readonly orders: OrdersService) {}

  @Fetch(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string, @Query() query: Record<string, number>): Promise<{ id: string }> {
    const route = '@Get(not-this)';
    return this.orders.find(id);
  }

  @common.Post()
  create(@Body() dto: CreateOrderDto): void;
  create(dto: CreateOrderDto) {}

  get count(): number { return 0 }

  @Get([`a`, 'b']) static legacy() {}
}

const app = await NestFactory.create<NestExpressApplication>(AppModule);
app.setGlobalPrefix('api', { exclude: [{ path: 'health', method: RequestMethod.GET }] });
"#;

#[test]
fn a_file_s_imports_classes_methods_and_calls() {
    let scanned = scan(SOURCE).unwrap();
    let imports: Vec<(&str, &str, &str)> = scanned
        .imports
        .iter()
        .map(|import| (import.local.as_str(), import.imported.as_str(), import.source.as_str()))
        .collect();
    assert_eq!(
        imports,
        [
            ("Controller", "Controller", "@nestjs/common"),
            ("Fetch", "Get", "@nestjs/common"),
            ("Post", "Post", "@nestjs/common"),
            ("UseGuards", "UseGuards", "@nestjs/common"),
            ("common", "*", "@nestjs/common"),
            ("Request", "Request", "express"),
            ("Default", "default", "./injectable"),
            ("Injectable", "Injectable", "./injectable"),
        ]
    );

    let [class] = scanned.classes.as_slice() else {
        panic!("{:?}", scanned.classes);
    };
    assert_eq!((class.name.as_str(), class.line), ("OrdersController", 9));
    assert_eq!(class.decorators[1].text, "@UseGuards(AuthGuard('jwt'), RolesGuard)");
    let options = &class.decorators[0].arguments.as_ref().unwrap()[0];
    assert_eq!(options.property("path"), Ok(Some(&Expr::Str("orders".into()))));
    assert_eq!(
        options.property("version").unwrap(),
        Some(&Expr::Array(vec![Expr::Str("1".into()), Expr::Str("2".into())]))
    );

    let methods: Vec<(&str, usize, bool)> = class
        .methods
        .iter()
        .map(|method| (method.name.as_str(), method.decorators.len(), method.is_static))
        .collect();
    assert_eq!(
        methods,
        [
            ("constructor", 0, false),
            ("findOne", 1, false),
            ("create", 1, false),
            ("create", 0, false),
            ("count", 0, false),
            ("legacy", 1, true)
        ]
    );
    let find = &class.methods[1];
    assert_eq!(find.line, 19);
    assert_eq!(find.returns.as_deref(), Some("Promise<{ id: string }>"));
    let parameters: Vec<String> = find.parameters.iter().map(|parameter| parameter.written()).collect();
    assert_eq!(
        parameters,
        ["@Param('id', ParseUUIDPipe) id: string", "@Query() query: Record<string, number>"]
    );
    assert_eq!(class.methods[2].decorators[0].name, "common.Post");
    assert_eq!(class.methods[2].returns.as_deref(), Some("void"));

    let calls: Vec<(&str, usize)> = scanned.calls.iter().map(|call| (call.callee.as_str(), call.line)).collect();
    assert_eq!(calls, [("NestFactory.create", 33), ("app.setGlobalPrefix", 34)]);
    let exclude = scanned.calls[1].arguments[1].property("exclude").unwrap().unwrap();
    assert_eq!(exclude.written(), "[{ path: 'health', method: RequestMethod.GET }]");
}

#[test]
fn computed_arguments_are_kept_as_written() {
    let scanned = scan("@Controller(`${BASE}/orders`)\nclass A {\n  @Get(ROUTES.one) @Post(path(), ...rest) one() {}\n}\n").unwrap();
    let class = &scanned.classes[0];
    assert_eq!(
        class.decorators[0].arguments.as_ref().unwrap()[0],
        Expr::Other("`${BASE}/orders`".into())
    );
    let decorators = &class.methods[0].decorators;
    assert_eq!(decorators[0].arguments.as_ref().unwrap()[0], Expr::Other("ROUTES.one".into()));
    assert_eq!(decorators[1].arguments.as_ref().unwrap()[1], Expr::Other("...rest".into()));
}

#[test]
fn a_class_s_base_is_its_extends_clause_when_that_is_a_name() {
    let scanned = scan("class A<T extends X> extends Base<T> implements I {}\nclass B extends mixin(Base) {}\nclass C {}\n").unwrap();
    let bases: Vec<(Option<&str>, Option<&str>)> = scanned
        .classes
        .iter()
        .map(|class| (class.extends.as_deref(), class.base()))
        .collect();
    assert_eq!(bases, [(Some("Base<T>"), Some("Base")), (Some("mixin(Base)"), None), (None, None)]);
}

/// Fails when `read` takes longer than `seconds`, as a quadratic scan of a large input would.
fn finishes_within(seconds: u64, read: impl FnOnce() + Send + 'static) {
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        read();
        let _ = sender.send(());
    });
    assert!(
        receiver.recv_timeout(std::time::Duration::from_secs(seconds)).is_ok(),
        "took over {seconds} s"
    );
}

#[test]
fn a_malformed_import_is_a_problem_not_a_panic() {
    let scanned =
        scan("import {} {x} from '@nestjs/common';\nimport { Get, a-b } from '@nestjs/common';\nimport { Post } from '@nestjs/common';\n")
            .unwrap();
    let imported: Vec<&str> = scanned.imports.iter().map(|import| import.local.as_str()).collect();
    assert_eq!(imported, ["Post"]);
    let problems: Vec<(usize, &str)> = scanned
        .problems
        .iter()
        .map(|problem| (problem.line, problem.message.as_str()))
        .collect();
    assert_eq!(
        problems,
        [
            (1, "an import declaration isn't read, as its bindings aren't followed by `from '…'`"),
            (2, "an import declaration isn't read, as `a-b` isn't a binding"),
        ]
    );
    assert!(
        scan("import { Get from '@nestjs/common'").unwrap().problems[0]
            .message
            .contains("never closed")
    );
}

#[test]
fn many_uncalled_or_unclosed_decorators_and_declarations_scan_in_linear_time() {
    // Unclosed parentheses nest past the limit, so that file is an error, quickly too.
    for unit in [
        "@D\n",
        "@D(\n",
        "x.create<\n",
        "class \n",
        "import \n",
        "class A extends B<\n",
        "class A<const \n",
        "class A<\n",
    ] {
        let source = format!("{}class C {{}}", unit.repeat(200_000));
        finishes_within(20, move || {
            let _ = scan(&source);
        });
    }
}

#[test]
fn a_regular_expression_after_a_control_head_doesn_t_close_the_class() {
    let source = "class A {\n  @Get('a') a() { if (true) /}/.test('x'); }\n  @Get('b') b() {}\n}\n";
    let scanned = scan(source).unwrap();
    let methods: Vec<&str> = scanned.classes[0].methods.iter().map(|method| method.name.as_str()).collect();
    assert_eq!(methods, ["a", "b"]);
}

#[test]
fn a_spread_may_set_any_property_it_comes_before() {
    let scanned = scan("@C({ ...options }) @C({ path: 'safe', ...options }) @C({ ...options, path: 'set' }) class A {}").unwrap();
    let options: Vec<&Expr> = scanned.classes[0]
        .decorators
        .iter()
        .map(|decorator| &decorator.arguments.as_ref().unwrap()[0])
        .collect();
    assert_eq!(options[0].property("path"), Err("...options".to_owned()));
    assert_eq!(options[1].property("path"), Err("...options".to_owned()));
    assert_eq!(options[2].property("path"), Ok(Some(&Expr::Str("set".into()))));
    assert_eq!(options[2].property("version"), Err("...options".to_owned()));
    assert_eq!(Expr::Other("config".into()).property("path"), Err("config".to_owned()));
}

#[test]
fn const_in_and_out_type_parameters_are_a_class_s_header() {
    let source =
        "class C<const T extends string> {\n  @Get() list() {}\n}\nclass D<in out T, const U> extends Base<T> {\n  @Get() one() {}\n}\n";
    let scanned = scan(source).unwrap();
    let methods: Vec<(&str, &str)> = scanned
        .classes
        .iter()
        .flat_map(|class| class.methods.iter().map(move |method| (class.name.as_str(), method.name.as_str())))
        .collect();
    assert_eq!(methods, [("C", "list"), ("D", "one")]);
    assert_eq!(scanned.classes[1].base(), Some("Base"));
}

#[test]
fn functions_declared_by_name_and_their_bodies() {
    let source = "export function configure(app: INestApplication): void {\n  app.use(x);\n}\nconst versions = async (application) => application.enableVersioning();\nexport const swagger = app => SwaggerModule.setup('docs', app, document);\nclass NestApplication {\n  constructor(private readonly config: ApplicationConfig) {}\n  public setGlobalPrefix(prefix: string, options?: GlobalPrefixOptions): this {\n    this.config.setGlobalPrefix(prefix);\n    return this;\n  }\n}\nconst plain = function (app) {};\nif (ready(app)) {\n  run(app);\n}\n[1].map((x) => x);\n";
    let scanned = scan(source).unwrap();
    let names: Vec<&str> = scanned.functions.iter().map(|function| function.name.as_str()).collect();
    assert_eq!(
        names,
        ["configure", "versions", "swagger", "constructor", "setGlobalPrefix", "plain"]
    );
    // A call inside a method of its own name is inside that method's body.
    let forwarded = scanned
        .calls
        .iter()
        .find(|call| call.callee == "this.config.setGlobalPrefix")
        .unwrap();
    assert!(scanned.functions[4].body.contains(&forwarded.at));
    let enable = scanned.calls.iter().find(|call| call.method() == "enableVersioning").unwrap();
    assert!(scanned.functions[1].body.contains(&enable.at));
    assert!(!scanned.functions[2].body.contains(&enable.at));
}

#[test]
fn generic_functions_and_arrows_without_semicolons() {
    let source = "function configure<T extends Map<string, number>>(app: T) {}\nconfigure<INestApplication>(app);\nconst cors = app => app.enableCors()\nfunction unused(app) {\n  app.setGlobalPrefix(prefix)\n}\nconst versions = (app) =>\n  app\n    .enableVersioning()\n";
    let scanned = scan(source).unwrap();
    let names: Vec<&str> = scanned.functions.iter().map(|function| function.name.as_str()).collect();
    assert_eq!(names, ["configure", "cors", "unused", "versions"]);
    // A line break ends an arrow's expression body where the statement can't go on, and nowhere else.
    let (cors, unused, versions) = (&scanned.functions[1], &scanned.functions[2], &scanned.functions[3]);
    assert!(cors.body.end <= unused.body.start, "{cors:?} {unused:?}");
    let enable = scanned.calls.iter().find(|call| call.method() == "enableVersioning").unwrap();
    assert!(versions.body.contains(&enable.at), "{versions:?}");
}

#[test]
fn bindings_name_function_expressions_and_object_return_types_are_not_bodies() {
    let source = "const configure = function apply(app) {};\nconst typed: Configure = async (app) => {};\nfunction ready(app): { ready: boolean } { app.setGlobalPrefix('api'); }\nclass Wrapper {\n  setGlobalPrefix = (prefix: string) => this.app.setGlobalPrefix(prefix);\n}\n";
    let scanned = scan(source).unwrap();
    let names: Vec<&str> = scanned.functions.iter().map(|function| function.name.as_str()).collect();
    assert_eq!(names, ["configure", "typed", "ready", "setGlobalPrefix"]);
    // An object return type isn't the function's body.
    assert!(scanned.functions[2].body.contains(&scanned.calls[0].at));
    assert!(scanned.functions[3].body.contains(&scanned.calls[1].at));
}

#[test]
fn top_level_constants_enums_and_exports_are_read_as_written() {
    let source = r#"
import { Base } from './base';
export const PREFIX: Record<string, string> = 'api' as const
export const A = 'a', B = Base.Rest, C = compute()
const { destructured } = options;
let mutable = 'm';
export const enum ApiPath { Rest = 'rest', Nested = `${Rest}/nested`, Bare }
function inner() { const hidden = 'h'; }
export { A as Alias, type Hidden, mutable };
export * from './all';
export * as admin from './admin';
export { Rest as Renamed } from './paths.js';
export type { Only } from './types';
"#;
    let scanned = scan(source).unwrap();
    let constants: Vec<(&str, Option<&str>)> = scanned
        .constants
        .iter()
        .map(|constant| (constant.name.as_str(), constant.value.as_deref()))
        .collect();
    assert_eq!(
        constants,
        [
            ("PREFIX", Some("'api'")),
            ("A", Some("'a'")),
            ("B", Some("Base.Rest")),
            ("C", None),
            ("destructured", None)
        ]
    );
    assert_eq!(scanned.enums.len(), 1);
    assert_eq!(
        scanned.enums[0].members,
        [
            ("Rest".to_owned(), Some("'rest'".to_owned())),
            ("Nested".to_owned(), Some("`${Rest}/nested`".to_owned())),
            ("Bare".to_owned(), None),
        ]
    );
    let exports: Vec<(&str, &str, Option<&str>)> = scanned
        .exports
        .iter()
        .map(|export| (export.exported.as_str(), export.local.as_str(), export.source.as_deref()))
        .collect();
    assert_eq!(
        exports,
        [
            ("Alias", "A", None),
            ("mutable", "mutable", None),
            ("*", "*", Some("./all")),
            ("admin", "*", Some("./admin")),
            ("Renamed", "Rest", Some("./paths.js")),
        ]
    );
}
