use super::*;

fn value(source: &str) -> Expr {
    let module = parse(&format!("class M:\n    x = {source}\n"), "m.py", "app.migrations").unwrap();
    module.classes[0].get("x").unwrap().clone()
}

#[test]
fn reads_literals_calls_and_containers() {
    assert_eq!(value("'a' \"b\""), Expr::Str("ab".into()));
    assert_eq!(value("'''x\ny'''"), Expr::Str("x\ny".into()));
    assert_eq!(value(r#"'\u00e9\n\x41'"#), Expr::Str("é\nA".into()));
    assert_eq!(value(r"r'\d+'"), Expr::Str(r"\d+".into()));
    assert_eq!(value("-12"), Expr::Number("-12".into()));
    assert_eq!(value("1e-3"), Expr::Number("1e-3".into()));
    assert_eq!(value("(1,)"), Expr::Tuple(vec![Expr::Number("1".into())]));
    assert_eq!(value("(1)"), Expr::Number("1".into()));
    assert_eq!(value("{}"), Expr::Dict(vec![]));
    assert_eq!(value("{'a'}"), Expr::Set(vec![Expr::Str("a".into())]));
    assert_eq!(
        value("{'a': 1,}"),
        Expr::Dict(vec![(Expr::Str("a".into()), Expr::Number("1".into()))])
    );
    let Expr::Call(call) = value("models.CharField(max_length=20, null=True,)") else {
        panic!()
    };
    assert_eq!(call.kwarg("max_length"), Some(&Expr::Number("20".into())));
    assert_eq!(call.kwarg("null"), Some(&Expr::Bool(true)));
    assert_eq!(
        *call.function,
        Expr::Attribute(Box::new(Expr::Name("models".into())), "CharField".into())
    );
}

#[test]
fn keeps_operators_lambdas_and_f_strings_as_written() {
    assert_eq!(
        value("models.Q(a=1) | models.Q(b=2)"),
        Expr::Opaque("models.Q(a=1) | models.Q(b=2)".into())
    );
    assert_eq!(value("a + b * c"), Expr::Opaque("a + b * c".into()));
    assert_eq!(value("lambda: 1"), Expr::Opaque("lambda: 1".into()));
    assert_eq!(value("lambda x, y: x"), Expr::Opaque("lambda x, y: x".into()));
    assert_eq!(value("{x for x in y}"), Expr::Opaque("{x for x in y}".into()));
    assert_eq!(value("(x for x in y)"), Expr::Opaque("(x for x in y)".into()));
    assert_eq!(value("f'{a}'"), Expr::Opaque("f'{a}'".into()));
    assert_eq!(value("f(*args)"), Expr::Opaque("f(*args)".into()));
    assert_eq!(value("a.b[0]"), Expr::Opaque("a.b[0]".into()));
    assert_eq!(value("not x"), Expr::Opaque("not x".into()));
    let Expr::List(items) = value("[1 - 2, 3]") else { panic!() };
    assert_eq!(items, vec![Expr::Opaque("1 - 2".into()), Expr::Number("3".into())]);
}

#[test]
fn reads_sums_starred_items_and_list_comprehensions() {
    let name = |n: &str| Expr::Name(n.into());
    assert_eq!(
        value("(A\n + B + C)"),
        Expr::Sum(vec![name("A"), name("B"), name("C")], "A + B + C".into())
    );
    assert_eq!(value("[*A, b]"), Expr::List(vec![Expr::Starred(Box::new(name("A"))), name("b")]));
    assert_eq!(value("[*A, b]").items(), None);
    let Expr::Comprehension(comprehension) = value("[f(m) for m, n in PAIRS if m not in ('a',) if n == 1 if m.x]") else {
        panic!()
    };
    assert_eq!(comprehension.text, "[f(m) for m, n in PAIRS if m not in ('a',) if n == 1 if m.x]");
    assert_eq!(
        comprehension.clauses,
        [
            Clause::For(Target::Unpack(vec!["m".into(), "n".into()]), name("PAIRS")),
            Clause::If(Condition::Compare(
                name("m"),
                Comparison::NotIn,
                Expr::Tuple(vec![Expr::Str("a".into())])
            )),
            Clause::If(Condition::Compare(name("n"), Comparison::Equal, Expr::Number("1".into()))),
            Clause::If(Condition::Opaque("m.x".into())),
        ]
    );
    let target = |source: &str| match value(source) {
        Expr::Comprehension(comprehension) => comprehension.clauses[0].clone(),
        other => panic!("{other:?}"),
    };
    assert_eq!(target("[m for (m) in A]"), Clause::For(Target::Name("m".into()), name("A")));
    assert_eq!(
        target("[m for (m,) in A]"),
        Clause::For(Target::Unpack(vec!["m".into()]), name("A"))
    );
    assert_eq!(target("[m for m, in A]"), Clause::For(Target::Unpack(vec!["m".into()]), name("A")));
    assert_eq!(value("[m for [m] in A]"), Expr::Opaque("[m for [m] in A]".into()));
    // Module-level assignments are read; one that can't be is passed over.
    let module = parse("A = [1]\nB: int = 2\nC = 1,, 2\n\nclass M:\n    x = A\n", "m.py", "app.migrations").unwrap();
    assert_eq!(module.value("A", 6), Some((&Expr::List(vec![Expr::Number("1".into())]), 1)));
    assert_eq!(module.value("A", 1), None);
    assert_eq!((module.value("B", 6), module.value("C", 6)), (None, None));
}

#[test]
fn reads_imports_and_class_bodies_but_not_methods() {
    let source = "\
import django.db.models.deletion
from django.db import migrations, models as m
from django.conf import settings
from . import fields
from ..utils import (helper as h, other)

def forwards(apps, schema_editor):
    x = 1

class Migration(migrations.Migration):
    '''Docs.'''
    initial = True
    dependencies = [
        # A comment.
        ('shop', '0001_initial'),
    ]

    def method(self):
        operations = []

    operations = []
";
    let module = parse(source, "shop/migrations/0002.py", "shop.migrations").unwrap();
    let imports: Vec<(&str, &str)> = module.imports.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    assert_eq!(
        imports,
        [
            ("django", "django"),
            ("fields", "shop.migrations.fields"),
            ("h", "shop.utils.helper"),
            ("m", "django.db.models"),
            ("migrations", "django.db.migrations"),
            ("other", "shop.utils.other"),
            ("settings", "django.conf.settings"),
        ]
    );
    let class = &module.classes[0];
    assert_eq!((class.name.as_str(), class.line), ("Migration", 10));
    assert_eq!(class.get("initial"), Some(&Expr::Bool(true)));
    assert_eq!(class.get("operations"), Some(&Expr::List(vec![])));
    assert_eq!(class.get("dependencies").unwrap().items().unwrap().len(), 1);
    let f = Expr::Attribute(Box::new(Expr::Name("m".into())), "F".into());
    assert_eq!(module.dotted(&f).unwrap(), "django.db.models.F");
}

#[test]
fn fails_on_unterminated_strings_and_brackets_with_the_line() {
    let error = parse("x = 1\ny = 'abc\n", "a.py", "").unwrap_err().to_string();
    assert_eq!(error, "a.py:2: unterminated string");
    let error = parse("class M:\n    x = [1,\n", "a.py", "").unwrap_err().to_string();
    assert!(error.starts_with("a.py:"), "{error}");
}

#[test]
fn reads_what_only_a_parameterless_single_return_function_returns() {
    let source = "\
def key() -> models.UUIDField:
    \"\"\"The key.\"\"\"
    return models.UUIDField(primary_key=True)

def inline(): return models.TextField()

def takes(size):
    return models.CharField(max_length=size)

@cache
def decorated():
    return models.TextField()

def computed():
    field = models.TextField()
    return field

def rebound():
    return models.TextField()

rebound = other

def redefined():
    return models.UUIDField()

if FLAG:
    def redefined():
        return models.BigAutoField()

def imported():
    return models.UUIDField()

try:
    from app.fields import imported
except ImportError:
    pass

def chosen():
    return models.UUIDField() if FLAG else models.TextField()

def named():
    return FIELD

class M:
    x = 1
";
    let module = parse(source, "m.py", "app.migrations").unwrap();
    let helpers = module.helpers();
    let call = |name: &str| match helpers.get(name).and_then(|f| f.returns.as_ref()) {
        Some(Expr::Call(call)) => render(&call.function),
        other => format!("{other:?}"),
    };
    assert_eq!(call("key"), "models.UUIDField");
    assert_eq!(call("inline"), "models.TextField");
    for unread in [
        "takes",
        "decorated",
        "computed",
        "rebound",
        "redefined",
        "imported",
        "chosen",
        "named",
        "missing",
    ] {
        assert_eq!(call(unread), "None", "{unread}");
    }
    assert_eq!(module.classes[0].get("x"), Some(&Expr::Number("1".into())));
}
