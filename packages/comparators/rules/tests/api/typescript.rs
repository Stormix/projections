//! TypeScript: assignability for callers and implementers.

use crate::testing::{api, classify_pair, entity, function_value, member, verdict};
use serde_json::{Value, json};

fn ty(text: &str) -> Value {
    fn primitive(item: &str) -> Option<&str> {
        match item {
            "string" | "number" | "boolean" | "bigint" | "symbol" | "null" | "undefined" | "void" => Some(item),
            _ if item.starts_with('"') => Some("string"),
            _ if item.parse::<f64>().is_ok() => Some("number"),
            "true" | "false" => Some("boolean"),
            _ => None,
        }
    }
    let union: Vec<Value> = text
        .split(" | ")
        .map(|item| match primitive(item) {
            Some(primitive) => json!({"text": item, "primitive": primitive}),
            None => json!({"text": item}),
        })
        .collect();
    json!({"text": text, "union": union})
}

fn parameter(name: &str, text: &str, optional: bool) -> Value {
    json!({"name": name, "type": ty(text), "optional": optional, "variadic": false})
}

fn function(id: &str, parameters: Vec<Value>, returns: &str) -> Value {
    entity(
        id,
        "export",
        id,
        json!({"declaration": "function", "term": "function", "signatures": [{"parameters": parameters, "returns": ty(returns)}]}),
    )
}

fn pair(before: Vec<Value>, after: Vec<Value>) -> Value {
    classify_pair(&api("typescript", before), &api("typescript", after), json!({}))
}

/// The rules' `typescriptAssignable`.
fn assignable(source: &Value, target: &Value) -> String {
    function_value(&format!("typescriptAssignable({source}, {target})"))
        .as_str()
        .unwrap()
        .to_owned()
}

#[test]
fn assignability_over_constituents() {
    assert_eq!(assignable(&ty("\"a\""), &ty("string")), "yes");
    assert_eq!(assignable(&ty("\"a\" | \"b\""), &ty("\"a\" | \"b\" | \"c\"")), "yes");
    assert_eq!(assignable(&ty("string | number"), &ty("string")), "no");
    assert_eq!(assignable(&ty("string"), &ty("unknown")), "yes");
    assert_eq!(assignable(&ty("Options"), &ty("Settings")), "undecided");
    assert_eq!(assignable(&ty("number"), &ty("string | Buffer")), "undecided");
    assert_eq!(assignable(&ty("undefined"), &ty("void")), "yes");
    assert_eq!(assignable(&ty("string"), &ty("\"a\"")), "no");
}

#[test]
fn function_signatures_for_callers() {
    let comparison = pair(
        vec![
            function("parse", vec![parameter("text", "string", false)], "Node"),
            function(
                "load",
                vec![parameter("path", "string", false), parameter("encoding", "string", true)],
                "string",
            ),
            function("format", vec![parameter("value", "string | number", false)], "string | undefined"),
            function("stringify", vec![parameter("value", "string", false)], "string"),
        ],
        vec![
            function(
                "parse",
                vec![parameter("text", "string", false), parameter("options", "ParseOptions", true)],
                "Node",
            ),
            function("load", vec![parameter("path", "string", false)], "string"),
            function("format", vec![parameter("value", "string", false)], "string"),
            function("stringify", vec![parameter("value", "string | number", false)], "string | null"),
        ],
    );
    assert_eq!(
        verdict(&comparison, "parse"),
        (
            "additive".into(),
            vec!["parameter-added".into()],
            "Optional parameter `options` was added".into()
        )
    );
    assert_eq!(verdict(&comparison, "load").1, ["parameter-removed"]);
    let (level, rules, reason) = verdict(&comparison, "format");
    assert_eq!(level, "breaking");
    assert_eq!(rules, ["parameter-narrowed"]);
    assert_eq!(reason, "Parameter `value` no longer accepts `string | number` (now `string`)");
    let (level, rules, _) = verdict(&comparison, "stringify");
    assert_eq!((level.as_str(), rules), ("breaking", vec!["return-widened".to_owned()]));
}

#[test]
fn required_parameters_and_overloads() {
    let overloads = |count: usize| {
        let signatures: Vec<Value> = (0..count)
            .map(|index| json!({"parameters": [parameter("value", ["string", "number"][index], false)], "returns": ty("void")}))
            .collect();
        entity(
            "on",
            "export",
            "on",
            json!({"declaration": "function", "term": "function", "signatures": signatures}),
        )
    };
    let comparison = pair(
        vec![function("connect", vec![parameter("url", "string", false)], "void"), overloads(1)],
        vec![
            function(
                "connect",
                vec![parameter("url", "string", false), parameter("token", "string", false)],
                "void",
            ),
            overloads(2),
        ],
    );
    assert_eq!(verdict(&comparison, "connect").2, "Parameter `token` is now required");
    assert_eq!(
        verdict(&comparison, "on"),
        ("additive".into(), vec!["overloads".into()], "Gained an overload".into())
    );
}

#[test]
fn interface_and_class_members() {
    let interface = |id: &str| entity(id, "type", id, json!({"declaration": "interface", "term": "interface"}));
    let class = |id: &str| entity(id, "export", id, json!({"declaration": "class", "term": "class"}));
    let property = |id: &str, parent: &str, text: &str, optional: bool, readonly: bool| {
        member(
            id,
            parent,
            "member",
            id,
            json!({"declaration": "property", "term": "property", "type": ty(text), "optional": optional, "readonly": readonly}),
        )
    };
    let comparison = pair(
        vec![
            interface("Options"),
            property("Options.retries", "Options", "number", true, false),
            property("Options.mode", "Options", "\"fast\" | \"safe\"", false, false),
            property("Options.delay", "Options", "number", false, false),
            class("Client"),
            property("Client.url", "Client", "string", false, true),
        ],
        vec![
            interface("Options"),
            property("Options.retries", "Options", "number", true, false),
            property("Options.mode", "Options", "\"fast\" | \"safe\" | \"auto\"", false, false),
            property("Options.delay", "Options", "number | undefined", true, false),
            property("Options.timeout", "Options", "number", false, false),
            property("Options.signal", "Options", "AbortSignal", true, false),
            class("Client"),
            property("Client.url", "Client", "\"https://a\"", false, true),
            property("Client.headers", "Client", "Headers", false, true),
        ],
    );
    assert_eq!(verdict(&comparison, "Options.timeout").1, ["member-added"]);
    assert_eq!(verdict(&comparison, "Options.timeout").0, "breaking");
    assert_eq!(verdict(&comparison, "Options.signal").0, "additive");
    assert_eq!(verdict(&comparison, "Options.mode").0, "breaking");
    assert_eq!(verdict(&comparison, "Client.headers").0, "additive");
    assert_eq!(
        verdict(&comparison, "Options.delay"),
        (
            "breaking".into(),
            vec!["optionality".into()],
            "Became optional; code reading it must handle `undefined`".into()
        )
    );
    assert_eq!(verdict(&comparison, "Client.url").0, "compatible");
}

#[test]
fn aliases_widen_additively_and_narrow_breakingly() {
    let alias = |id: &str, text: &str| entity(id, "type", id, json!({"declaration": "alias", "term": "alias", "type": ty(text)}));
    let comparison = pair(
        vec![
            alias("Mode", "\"a\" | \"b\""),
            alias("Level", "\"low\" | \"high\""),
            alias("Shape", "Circle | Square"),
        ],
        vec![
            alias("Mode", "\"a\" | \"b\" | \"c\""),
            alias("Level", "\"low\""),
            alias("Shape", "Circle | Polygon"),
        ],
    );
    assert_eq!(verdict(&comparison, "Mode").1, ["alias-widened"]);
    assert_eq!(verdict(&comparison, "Level").1, ["alias-narrowed"]);
    assert_eq!(verdict(&comparison, "Shape").0, "unknown");
}

#[test]
fn static_companion_members_on_interfaces_do_not_trigger_implementer_rules() {
    let interface = |id: &str| entity(id, "export", id, json!({"declaration": "interface", "term": "interface"}));
    let method = |id: &str, parent: &str, is_static: bool| {
        member(
            id,
            parent,
            "member",
            id,
            json!({
                "declaration": "method",
                "term": "method",
                "static": is_static,
                "signatures": [{"parameters": [], "returns": ty("Companion")}]
            }),
        )
    };
    let property = |id: &str, parent: &str, text: &str, is_static: bool, optional: bool, readonly: bool| {
        member(
            id,
            parent,
            "member",
            id,
            json!({
                "declaration": "property",
                "term": "property",
                "static": is_static,
                "type": ty(text),
                "optional": optional,
                "readonly": readonly
            }),
        )
    };
    let ctor = |id: &str, parent: &str| {
        member(
            id,
            parent,
            "member",
            id,
            json!({
                "declaration": "constructor",
                "term": "constructor",
                "signatures": [{"parameters": [], "returns": ty("Companion")}]
            }),
        )
    };
    let comparison = pair(
        vec![
            interface("Companion"),
            property("Companion.id", "Companion", "string", false, false, true),
            property("Companion.tag", "Companion", "string | number", true, false, true),
            property("Companion.mode", "Companion", "string", true, true, false),
        ],
        vec![
            interface("Companion"),
            property("Companion.id", "Companion", "string", false, false, true),
            property("Companion.tag", "Companion", "string", true, false, true),
            property("Companion.mode", "Companion", "string", true, false, false),
            method("Companion.create", "Companion", true),
            ctor("Companion.constructor", "Companion"),
            property("Companion.extra", "Companion", "number", false, false, false),
        ],
    );
    // Adding static companion method or constructor to an interface is additive, never breaking.
    assert_eq!(verdict(&comparison, "Companion.create").0, "additive");
    assert_eq!(verdict(&comparison, "Companion.constructor").0, "additive");
    // Adding a required instance property to the same interface remains breaking.
    assert_eq!(verdict(&comparison, "Companion.extra").0, "breaking");
    assert_eq!(verdict(&comparison, "Companion.extra").1, ["member-added"]);
    // Narrowing a static readonly companion property is compatible (consumers only read it).
    assert_eq!(verdict(&comparison, "Companion.tag").0, "compatible");
    // A static optional companion property becoming required is compatible (not an implementer obligation).
    assert_eq!(verdict(&comparison, "Companion.mode").0, "compatible");
}

#[test]
fn numeric_private_member_names() {
    let numeric = |name: &str| function_value(&format!("typescriptNumericName({})", serde_json::to_string(name).unwrap()));
    // The extractor writes a number's name unquoted, as TypeScript tells one; any other non-identifier is quoted.
    for name in ["0", "15", "1.5", "-1", "1e+21", "Infinity", "NaN"] {
        assert_eq!(numeric(name), json!(true), "{name}");
    }
    for name in ["\"a-b\"", "\"1-2\"", "\"01\"", "\"\"", "secret", "[ key ]", "#private"] {
        assert_eq!(numeric(name), json!(false), "{name}");
    }
}

#[test]
fn private_member_names_of_nominal_classes() {
    // Declaration emit lists private members by name: a consumer's subclass that declares a
    // member of a name the class gains no longer compiles (TS2415; TS2417 on the static side),
    // and code reading one it loses with bracket access fails (TS7053). `#private` stands for
    // any number of `#private` members, whose names never reach a consumer.
    let class = |id: &str, signature: &str, native: Value| {
        entity(
            id,
            "export",
            signature,
            json!({"declaration": "class", "term": "class", "native": native}),
        )
    };
    let named = |names: &[&str]| json!({"nominalBrand": true, "privateMembers": names});
    let index = |key: &str| {
        json!({"declaration": "index", "term": "index", "type": ty("unknown"),
            "signatures": [{"parameters": [parameter("key", key, false)], "returns": ty("unknown")}]})
    };
    let property = |is_static: bool| json!({"declaration": "property", "term": "property", "type": ty("string"), "static": is_static});
    let comparison = pair(
        vec![
            class("Added", "class Added", named(&["other"])),
            class("Removed", "class Removed", named(&["other", "secret"])),
            class("Renamed", "class Renamed", named(&["secret"])),
            class("Hashed", "class Hashed", named(&["other"])),
            class("Unhashed", "class Unhashed", named(&["#private", "other"])),
            class(
                "Static",
                "class Static",
                json!({"staticNominalBrand": true, "staticPrivateMembers": ["shared"]}),
            ),
            class("Branded", "class Branded", json!({})),
            class("HashBranded", "class HashBranded", json!({})),
            class("Unbranded", "class Unbranded", named(&["secret"])),
            class("Older", "class Older", json!({"nominalBrand": true})),
            class("Promoted", "class Promoted", named(&["other", "secret"])),
            class("Shadowed", "class Shadowed", named(&["other", "secret"])),
            class("Escaped", "class Escaped", named(&["\"a\\\"b\"", "other"])),
            class("Indexed", "class Indexed", named(&["other", "secret"])),
            member("Indexed.unrelated", "Indexed", "member", "unrelated: string", property(false)),
            class("NumberIndexed", "class NumberIndexed", named(&["other", "secret"])),
            class("Inherited", "class Inherited", named(&[])),
            class("Numeric", "class Numeric", named(&["0", "other"])),
            class("Newline", "class Newline", named(&["\"a\\nb\"", "other"])),
            class("Doubled", "class Doubled", named(&["[ key ]"])),
            class("Dashed", "class Dashed", named(&["\"a-b\"", "other"])),
            class("Downgraded", "class Downgraded", named(&["secret"])),
            class("HashUnbranded", "class HashUnbranded", named(&["#private"])),
            class("AnyIndexed", "class AnyIndexed", named(&["other", "secret"])),
            class("PatternIndexed", "class PatternIndexed", named(&["other", "secret"])),
            class("SymbolIndexed", "class SymbolIndexed", named(&["[ key ]", "other"])),
            class("Unrelated", "class Unrelated", named(&["other", "secret"])),
            member("Unrelated.unrelated", "Unrelated", "member", "unrelated: string", property(false)),
        ],
        vec![
            class("Added", "class Added", named(&["other", "secret"])),
            class("Removed", "class Removed", named(&["other"])),
            class("Renamed", "class Renamed", named(&["hidden"])),
            class("Hashed", "class Hashed", named(&["#private", "other"])),
            class("Unhashed", "class Unhashed", named(&["other"])),
            class(
                "Static",
                "class Static",
                json!({"staticNominalBrand": true, "staticPrivateMembers": ["count", "shared"]}),
            ),
            class("Branded", "class Branded", named(&["secret"])),
            class("HashBranded", "class HashBranded", named(&["#private"])),
            class("Unbranded", "class Unbranded", json!({})),
            // An extraction from before the names were recorded says nothing about them.
            class("Older", "class  Older", named(&["secret"])),
            // `private secret` became public: bracket access still reaches it.
            class("Promoted", "class Promoted", named(&["other"])),
            member("Promoted.secret", "Promoted", "member", "secret: string", property(false)),
            // A static member of the name doesn't replace an instance one.
            class("Shadowed", "class Shadowed", named(&["other"])),
            member("Shadowed.secret", "Shadowed", "member", "static secret: string", property(true)),
            // A key that isn't an identifier is quoted in the list, escaped as JSON.
            class("Escaped", "class Escaped", named(&["other"])),
            member("Escaped.a\"b", "Escaped", "member", "\"a\\\"b\": string", property(false)),
            // An index signature still answers bracket access by the name.
            class("Indexed", "class Indexed", named(&["other"])),
            member("Indexed.[string]", "Indexed", "member", "[key: string]: unknown", index("string")),
            member("Indexed.unrelated", "Indexed", "member", "unrelated: string", property(false)),
            // A `number` key doesn't accept the name.
            class("NumberIndexed", "class NumberIndexed", named(&["other"])),
            member(
                "NumberIndexed.[number]",
                "NumberIndexed",
                "member",
                "[key: number]: unknown",
                index("number"),
            ),
            // Nominal only by an inherited `#private` member, it declares one of its own.
            class("Inherited", "class Inherited", named(&["#private"])),
            // A `number` key still answers a numeric name.
            class("Numeric", "class Numeric", named(&["other"])),
            member("Numeric.[number]", "Numeric", "member", "[key: number]: unknown", index("number")),
            // A key escaped as JSON escapes it, a control character too.
            class("Newline", "class Newline", named(&["other"])),
            member("Newline.a\nb", "Newline", "member", "\"a\\nb\": string", property(false)),
            // Two symbol keys that print alike are two entries.
            class("Doubled", "class Doubled", named(&["[ key ]", "[ key ]"])),
            // A `number` key doesn't answer a name that isn't a number's.
            class("Dashed", "class Dashed", named(&["other"])),
            member("Dashed.[number]", "Dashed", "member", "[key: number]: unknown", index("number")),
            // Compared with an older extraction, which records the brand without the names: nothing about them.
            class("Downgraded", "class  Downgraded", json!({"nominalBrand": true})),
            // Losing its only `#private` members is the `nominal` toggle's.
            class("HashUnbranded", "class HashUnbranded", json!({})),
            // An `any` or template-pattern key may answer the name; a `symbol` key answers a symbol key.
            class("AnyIndexed", "class AnyIndexed", named(&["other"])),
            member("AnyIndexed.[any]", "AnyIndexed", "member", "[key: any]: unknown", index("any")),
            class("PatternIndexed", "class PatternIndexed", named(&["other"])),
            member(
                "PatternIndexed.[pattern]",
                "PatternIndexed",
                "member",
                "[key: `s${string}`]: unknown",
                index("`s${string}`"),
            ),
            class("SymbolIndexed", "class SymbolIndexed", named(&["other"])),
            member(
                "SymbolIndexed.[symbol]",
                "SymbolIndexed",
                "member",
                "[key: symbol]: unknown",
                index("symbol"),
            ),
            // A member of another name doesn't answer it.
            class("Unrelated", "class Unrelated", named(&["other"])),
            member("Unrelated.unrelated", "Unrelated", "member", "unrelated: string", property(false)),
        ],
    );
    assert_eq!(
        verdict(&comparison, "Added"),
        (
            "breaking".into(),
            vec!["private-member-added".into()],
            "Gained the private member `secret`; a subclass declaring a member named `secret` fails".into()
        )
    );
    assert_eq!(
        verdict(&comparison, "Removed"),
        (
            "breaking".into(),
            vec!["private-member-removed".into()],
            "Lost the private member `secret`; code reading it with bracket access, which `private` allows, fails".into()
        )
    );
    assert_eq!(
        verdict(&comparison, "Renamed").1,
        ["private-member-added", "private-member-removed"]
    );
    // Unless every other private member is inherited, gaining `#private` ones changes nothing.
    assert_eq!(verdict(&comparison, "Hashed").0, "unknown");
    assert_eq!(verdict(&comparison, "Unhashed").0, "compatible");
    assert_eq!(
        verdict(&comparison, "Static").2,
        "Gained the private static member `count`; a subclass declaring a static member named `count` fails"
    );
    // A brand gained or lost is the `nominal` toggle's, beside the names it gained or lost.
    assert_eq!(verdict(&comparison, "Branded").1, ["nominal", "private-member-added"]);
    assert_eq!(verdict(&comparison, "HashBranded").1, ["nominal"]);
    assert_eq!(verdict(&comparison, "Unbranded").1, ["private-member-removed"]);
    assert_eq!(
        verdict(&comparison, "Promoted"),
        (
            "unknown".into(),
            vec!["private-member-removed".into()],
            "Its member `secret` is no longer private; code using it with bracket access had `any`, and the rules can't tell whether it accepts the member's type".into()
        )
    );
    assert_eq!(verdict(&comparison, "Escaped").0, "unknown");
    assert_eq!(verdict(&comparison, "Indexed").0, "unknown");
    assert_eq!(verdict(&comparison, "NumberIndexed").0, "breaking");
    assert_eq!(verdict(&comparison, "Inherited").0, "unknown");
    assert_eq!(verdict(&comparison, "Numeric").0, "unknown");
    assert_eq!(verdict(&comparison, "Dashed").0, "breaking");
    assert_eq!(verdict(&comparison, "Downgraded").1, ["presentation"]);
    assert_eq!(verdict(&comparison, "HashUnbranded").1, ["nominal"]);
    assert_eq!(verdict(&comparison, "Unrelated").0, "breaking");
    for id in ["AnyIndexed", "PatternIndexed", "SymbolIndexed"] {
        assert_eq!(verdict(&comparison, id).0, "unknown", "{id}");
    }
    assert_eq!(verdict(&comparison, "Newline").0, "unknown");
    assert_eq!(verdict(&comparison, "Doubled").1, ["private-member-added"]);
    assert_eq!(verdict(&comparison, "Promoted.secret").0, "additive");
    assert_eq!(verdict(&comparison, "Shadowed").0, "breaking");
    assert_eq!(verdict(&comparison, "Shadowed").1, ["private-member-removed"]);
    assert_eq!(
        verdict(&comparison, "Older"),
        (
            "compatible".into(),
            vec!["presentation".into()],
            "Only the presentation of the signature changed".into()
        )
    );
}
