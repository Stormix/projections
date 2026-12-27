//! A ConfigMap's value that holds a YAML or JSON mapping, such as a controller's configuration, read as the fields it
//! sets ([`embedded`]) rather than as its size and digest, within bounds a hostile value can't get past.

use crate::values::{SENSITIVE, digested, refers, sensitive_name};
use projections_extractor_sdk::parse_yaml_within;
use serde_json::{Value, json};

/// The longest ConfigMap value, in bytes, read as the YAML or JSON configuration it holds; a longer one reads as its size
/// and digest, unparsed.
const LONGEST_EMBEDDED: usize = 256 * 1024;

/// The most nodes (scalars, keys included, lists and mappings, and the copies YAML aliases make) a ConfigMap value's
/// configuration may have to be read as fields: each is a field of the resource, and aliases can make a few lines into
/// a great many.
const MOST_EMBEDDED_NODES: usize = 5_000;

/// The most bytes of text a ConfigMap value's configuration may hold once its YAML aliases are expanded, each copy
/// counted again: a few aliases of one long scalar would otherwise copy it many times over.
const MOST_EMBEDDED_BYTES: usize = 1024 * 1024;

/// The deepest a ConfigMap value's configuration may nest to be read as fields.
const DEEPEST_EMBEDDED: usize = 24;

/// The configuration a ConfigMap's value `text`, under the key `name`, holds: a YAML or JSON mapping, read as fields so
/// a change shows the setting that changed (`data.config.metricsConfig.temporality`). Only a text that would otherwise
/// read as its size and digest is parsed, and only one within [`LONGEST_EMBEDDED`], [`MOST_EMBEDDED_NODES`],
/// [`MOST_EMBEDDED_BYTES`] and [`DEEPEST_EMBEDDED`]. A value under a secret-sounding key stays [`crate::SENSITIVE`],
/// and other text stays as it reads.
pub(crate) fn embedded(name: &str, text: &str) -> Option<Value> {
    if sensitive_name(name) || refers(text) || !digested(text) || text.len() > LONGEST_EMBEDDED {
        return None;
    }
    let parsed = if text.trim_start().starts_with('{') {
        serde_json::from_str(text).ok().filter(|value| nodes(value) <= MOST_EMBEDDED_NODES)
    } else {
        None
    };
    let parsed = parsed.or_else(|| parse_yaml_within(text, name, MOST_EMBEDDED_NODES, MOST_EMBEDDED_BYTES).ok())?;
    let mapping = parsed.as_object().is_some_and(|fields| !fields.is_empty());
    (mapping && depth(&parsed) <= DEEPEST_EMBEDDED).then(|| redacted(parsed))
}

/// `value` with each mapping, list or boolean under a secret-sounding key ([`sensitive_name`]: `credentials`, `tokens`,
/// `clientSecret`) replaced by [`SENSITIVE`] whole, so neither what it holds nor the names of its fields and items is read as fields.
fn redacted(value: Value) -> Value {
    match value {
        Value::Object(fields) => {
            // `{name: clientSecret, value: …}`: the value is what its name says, as the fields read later take it.
            let named = fields.get("name").and_then(Value::as_str).is_some_and(sensitive_name);
            Value::Object(
                fields
                    .into_iter()
                    .map(|(key, value)| {
                        let secret = sensitive_name(&key) || (named && key == "value");
                        // A boolean too, which the fields read later keep as it is, unlike a string or a number.
                        let hidden = secret && (value.is_object() || value.is_array() || value.is_boolean());
                        let value = if hidden { json!(SENSITIVE) } else { redacted(value) };
                        (key, value)
                    })
                    .collect(),
            )
        }
        Value::Array(items) => Value::Array(items.into_iter().map(redacted).collect()),
        value => value,
    }
}

/// How many nodes `value` has, each key counted with its value, as [`parse_yaml_within`] counts them.
fn nodes(value: &Value) -> usize {
    match value {
        Value::Object(fields) => 1 + fields.values().map(|value| 1 + nodes(value)).sum::<usize>(),
        Value::Array(items) => 1 + items.iter().map(nodes).sum::<usize>(),
        _ => 1,
    }
}

/// How deep `value` nests: a scalar is 0, and a list or mapping one more than its deepest item.
fn depth(value: &Value) -> usize {
    let deepest = |items: &mut dyn Iterator<Item = &Value>| 1 + items.map(depth).max().unwrap_or(0);
    match value {
        Value::Object(fields) => deepest(&mut fields.values()),
        Value::Array(items) => deepest(&mut items.iter()),
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::DEEPEST_EMBEDDED;
    use crate::SENSITIVE;
    use crate::object::Object;
    use crate::values::values;
    use serde_json::{Map, Value, json};

    fn read(value: Value) -> Map<String, Value> {
        values(&Object::read(&value, None, "a.yaml", None).unwrap())
    }

    #[test]
    fn a_config_maps_embedded_yaml_or_json_reads_as_its_fields() {
        let config =
            |data: serde_json::Value| read(json!({"apiVersion": "v1", "kind": "ConfigMap", "metadata": {"name": "c"}, "data": data}));
        let yaml = "metricsConfig:\n  enabled: true\n  port: 9090\n  temporality: Cumulative\nsso:\n  clientSecret: hunter2\n  issuer: https://dex\n";
        let read =
            config(json!({"config": yaml, "app.json": "{\n  \"retries\": 3,\n  \"servers\": [{\"name\": \"a\", \"port\": 80}]\n}\n"}));
        assert_eq!(read["data.config.metricsConfig.temporality"], "Cumulative");
        assert_eq!(read["data.config.metricsConfig.port"], 9090);
        assert_eq!(read["data.config.sso.clientSecret"], SENSITIVE);
        // A secret-sounding mapping or list is one sensitive value: neither its values nor its fields' names are read.
        let nested = config(json!({"config": "credentials:\n  admin: hunter2\ntokens:\n  - name: ci\n    value: abc\nport: 1\n"}));
        assert_eq!(nested["data.config.credentials"], SENSITIVE);
        assert_eq!(nested["data.config.tokens"], SENSITIVE);
        assert!(
            nested.keys().all(|key| !key.contains("admin") && !key.contains("[ci]")),
            "{nested:?}"
        );
        assert!(nested.values().all(|value| value != "hunter2" && value != "abc"), "{nested:?}");
        // So is a boolean under one, which is read as it is otherwise.
        let flagged = config(json!({"config": "sso:\n  clientSecret: true\n  enabled: true\n"}));
        assert_eq!(flagged["data.config.sso.clientSecret"], SENSITIVE);
        assert_eq!(flagged["data.config.sso.enabled"], true);
        // And a structured value of an entry whose name is secret-sounding.
        let entries = config(json!({"config": "settings:\n  - name: clientSecret\n    value:\n      encoded: hunter2\n"}));
        assert!(entries.values().all(|value| value != "hunter2"), "{entries:?}");
        assert_eq!(read["data[app.json].retries"], 3);
        assert_eq!(read["data[app.json].servers[a].port"], 80);
        assert!(!read.contains_key("data.config"), "{read:?}");

        // A change to one setting is a change to that field alone.
        let changed = config(json!({"config": yaml.replace("Cumulative", "Delta")}));
        let before = config(json!({"config": yaml}));
        let differing: Vec<&String> = before.keys().filter(|key| before[*key] != changed[*key]).collect();
        assert_eq!(differing, ["data.config.metricsConfig.temporality"]);
    }

    #[test]
    fn only_a_config_maps_embedded_mapping_within_bounds_is_read_as_fields() {
        let digest = |value: &Value| value.as_str().is_some_and(|text| text.starts_with('(') && text.contains("sha256"));
        let config =
            |kind: &str, api: &str, data: Value| read(json!({"apiVersion": api, "kind": kind, "metadata": {"name": "c"}, "data": data}));
        let yaml = "a: 1\nb: 2\n";
        // A Secret's values are never read, and a kind of another group named ConfigMap isn't Kubernetes' own.
        assert_eq!(config("Secret", "v1", json!({"config": yaml}))["data.config"], SENSITIVE);
        assert!(digest(
            &config("ConfigMap", "example.com/v1", json!({"config": yaml}))["data.config"]
        ));
        // A secret-sounding key stays sensitive, plain text and lists stay their size and digest, and a short value
        // reads as written.
        let read = config(
            "ConfigMap",
            "v1",
            json!({"credentials.yaml": yaml, "notes": "one\ntwo\n", "list.yaml": "- a\n- b\n", "short": "a: 1"}),
        );
        assert_eq!(read["data[credentials.yaml]"], SENSITIVE);
        assert!(digest(&read["data.notes"]) && digest(&read["data[list.yaml]"]), "{read:?}");
        assert_eq!(read["data.short"], "a: 1");
        // Aliases that expand to a great many values, and nesting past the bound, are left unparsed.
        let wide = (0..100).map(|index| index.to_string()).collect::<Vec<_>>().join(", ");
        let bomb = format!("w: &w [{wide}]\nx: [{}]\n", vec!["*w"; 99].join(", "));
        let deep = format!("{{\n{}1{}\n}}\n", "\"k\": {".repeat(DEEPEST_EMBEDDED), "}".repeat(DEEPEST_EMBEDDED));
        let read = config("ConfigMap", "v1", json!({"bomb": bomb, "deep": deep}));
        assert!(digest(&read["data.bomb"]) && digest(&read["data.deep"]), "{read:?}");
    }

    #[test]
    fn reordering_named_items_in_embedded_configuration_is_a_change() {
        let config = |order: [&str; 2]| {
            let routes: String = order.iter().map(|name| format!("  - name: {name}\n    match: /{name}\n")).collect();
            read(
                json!({"apiVersion": "v1", "kind": "ConfigMap", "metadata": {"name": "c"}, "data": {"config": format!("routes:\n{routes}")}}),
            )
        };
        assert_eq!(config(["api", "web"])["data.config.routes"], "[\"api\",\"web\"]");
        assert_ne!(config(["api", "web"]), config(["web", "api"]));
    }
}
