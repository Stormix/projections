//! django-schema's output, pinned: the extraction (or failure) it writes for each fixture and input, byte for byte, so
//! a change to how it is built can prove its output unchanged.
//!
//! It runs real Django, so it runs only when the Django suite is selected: `PROJECTIONS_DJANGO_PYTHON` names a Python
//! with Django installed (CI's check job installs `helper/requirements.txt`), or `PROJECTIONS_NATIVE_TESTS=1` with
//! Django on `python3`. The goldens are Django 5.2's, the release that requirement installs; with another Django the
//! test says so and checks nothing. The Django and Python versions in the metadata are written as `<django>` and
//! `<python>`, and the scratch project and the interpreter as `<root>` and `<python-path>`.

use projections_extractor_django_schema::collect;
use projections_extractor_sdk::{Context, Failed, Summaries, repository_files, testing};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// The Django release the goldens were written with.
const GOLDEN_DJANGO: &str = "5.2";

/// What the Ticket, Event and Ledger models below are appended after: the fixture's own models.
const FIXTURE: &str = "tests/fixtures/django";

/// Values with no stable form, defaults never called, and lazy translations.
const VALUES: &str = r#"
import datetime
import uuid

from django.utils.functional import lazy
from django.utils.translation import gettext_lazy


class NextNumber:
    def __call__(self):
        raise AssertionError("Collectors must never evaluate defaults")


class Failing:
    def deconstruct(self):
        raise ValueError("Failing at " + hex(id(self)))


class Event(models.Model):
    day = models.DateField(default=datetime.date.today)
    number = models.IntegerField(default=NextNumber())
    prefix = models.CharField(max_length=8, default=lambda: "T")
    opaque = models.CharField(max_length=8, default=object())
    token = models.CharField(max_length=32, default=lazy(lambda: uuid.uuid4().hex, str)())
    failing = models.CharField(max_length=8, default=Failing())
    kind = models.CharField(max_length=8, default="a", choices=[("a", gettext_lazy("Alpha"))])
    span = models.DurationField(default=datetime.timedelta(days=1, seconds=2))
    blob = models.BinaryField(default=b"\x00\xff")
    ratio = models.FloatField(default=0.25)
    starts = models.DateTimeField(default=datetime.datetime(2026, 1, 2, 3, 4, 5, tzinfo=datetime.timezone.utc))

    class Meta:
        db_table = "events"
        constraints = [
            models.CheckConstraint(
                condition=Q(number__gte=0),
                name="events_positive_number",
                violation_error_message=gettext_lazy("Event numbers are never negative"),
            ),
            models.CheckConstraint(condition=Q(opaque=""), name="events_opaque_message", violation_error_message=object()),
        ]
"#;

/// Keys, indexes and constraints of every kind Django 5.2 declares.
const RELATIONS: &str = r#"
from django.db.models.functions import Lower


class Ledger(models.Model):
    code = models.CharField(max_length=16, unique=True, db_comment="The ledger's code")
    owner = models.OneToOneField(Author, on_delete=models.PROTECT, related_name="ledger")
    parent = models.ForeignKey("self", null=True, on_delete=models.SET_NULL, db_constraint=False)
    record = models.ForeignKey(ExternalRecord, null=True, on_delete=models.DO_NOTHING, to_field="code")
    balance = models.DecimalField(max_digits=12, decimal_places=2, db_default=0)
    opened = models.DateTimeField(auto_now_add=True)
    touched = models.DateTimeField(auto_now=True)
    doubled = models.GeneratedField(
        expression=models.F("balance") * 2,
        output_field=models.DecimalField(max_digits=14, decimal_places=2),
        db_persist=True,
    )
    note = models.TextField(db_collation="NOCASE", blank=True)
    archived = models.BooleanField(default=False, db_index=True, db_tablespace="cold")

    class Meta:
        db_table = "ledgers"
        db_table_comment = "Each author's ledger"
        unique_together = [("owner", "code")]
        indexes = [
            models.Index(fields=["-opened", "code"], name="ledgers_recent", condition=Q(archived=False)),
            models.Index(Lower("code"), name="ledgers_code_lower"),
        ]
        constraints = [
            models.UniqueConstraint(fields=["record"], condition=Q(archived=False), name="ledgers_live_record"),
            models.CheckConstraint(condition=Q(balance__gte=0), name="ledgers_positive_balance"),
        ]


class Entry(models.Model):
    pk = models.CompositePrimaryKey("ledger", "line")
    ledger = models.ForeignKey(Ledger, on_delete=models.CASCADE)
    line = models.IntegerField()
    amount = models.DecimalField(max_digits=12, decimal_places=2)

    class Meta:
        db_table = "entries"


class Membership(models.Model):
    author = models.ForeignKey(Author, on_delete=models.CASCADE)
    tag = models.ForeignKey(Tag, on_delete=models.CASCADE)
    since = models.DateField(null=True)

    class Meta:
        db_table = "memberships"


class Club(models.Model):
    name = models.CharField(max_length=40)
    members = models.ManyToManyField(Author, through=Membership, through_fields=("tag", "author"))
    sponsors = models.ManyToManyField(Author, related_name="sponsored", db_table="club_sponsors")
"#;

/// The facts the `projections_django` library's extension conformance test reads: the helper's of [`THISTLEDOWN`].
const LIBRARY_FACTS: &str = "../sdk-python/django/tests/fixtures/thistledown.facts.json";

/// The helper that loads the models, which the library runs with the project's Python.
const HELPER: &str = "../sdk-python/django/projections_django/schema/helper/django_schema.py";

/// An invented company's ledger, with conventions of its own: an encrypted field type, a soft-delete mixin and a table
/// naming rule.
const THISTLEDOWN: &str = "tests/fixtures/thistledown";

fn manifest() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).canonicalize().unwrap()
}

fn goldens() -> PathBuf {
    manifest().join("tests/fixtures/goldens")
}

/// The Python with Django the suite runs, when it is selected.
fn python() -> Option<String> {
    if let Ok(python) = std::env::var("PROJECTIONS_DJANGO_PYTHON") {
        return Some(python);
    }
    (std::env::var("PROJECTIONS_NATIVE_TESTS").as_deref() == Ok("1")).then(|| "python3".to_owned())
}

/// The installed Django's `major.minor`.
fn django_release(python: &str) -> String {
    let output = Command::new(python)
        .args(["-c", "import django; print('%d.%d' % django.VERSION[:2])"])
        .output()
        .unwrap_or_else(|error| panic!("{python}: {error}"));
    assert!(
        output.status.success(),
        "{python} has no Django: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        if entry.file_name() == "__pycache__" {
            continue;
        }
        if entry.file_type().unwrap().is_dir() {
            copy(&entry.path(), &to.join(entry.file_name()));
        } else {
            fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
        }
    }
}

fn append(path: &Path, text: &str) {
    let declared = fs::read_to_string(path).unwrap();
    fs::write(path, format!("{declared}{text}")).unwrap();
}

/// A scratch copy of the fixture project, with `models` appended to its models.
fn project(models: &str) -> tempfile::TempDir {
    let scratch = tempfile::tempdir().unwrap();
    copy(&manifest().join(FIXTURE), scratch.path());
    append(&scratch.path().join("schemaapp/models.py"), models);
    scratch
}

/// Compares `actual` with the file at `path`, byte for byte, or writes it there with `PROJECTIONS_UPDATE_GOLDEN=1`.
fn golden(path: &Path, actual: &str) {
    if std::env::var("PROJECTIONS_UPDATE_GOLDEN").as_deref() == Ok("1") {
        fs::write(path, actual).unwrap();
        return;
    }
    let expected =
        fs::read_to_string(path).unwrap_or_else(|error| panic!("{}: {error}; set PROJECTIONS_UPDATE_GOLDEN=1 to write it", path.display()));
    assert!(
        expected == actual,
        "{} differs from the output; set PROJECTIONS_UPDATE_GOLDEN=1 to accept:\n{actual}",
        path.display()
    );
}

/// `text` with the run's own paths and versions written as placeholders.
fn normalized(text: &str, root: &Path, python: &str) -> String {
    text.replace(&root.to_string_lossy().into_owned(), "<root>")
        .replace(python, "<python-path>")
        .replace(&manifest().to_string_lossy().into_owned(), "<crate>")
}

/// `extraction` with the Django and Python versions written as placeholders.
fn without_versions(mut extraction: Value) -> Value {
    for (key, placeholder) in [("frameworkVersion", "<django>"), ("pythonVersion", "<python>")] {
        if extraction["metadata"].get(key).is_some() {
            extraction["metadata"][key] = json!(placeholder);
        }
    }
    extraction
}

struct Suite {
    python: String,
}

impl Suite {
    fn context(&self, root: &Path, inputs: Value, trusted: bool) -> Context {
        let definition = json!({"id": "schema", "extractor": "django-schema", "inputs": inputs});
        let request = testing::request(root, definition, trusted);
        // Only the search path, on which the built-in finds the machine's Python to run its program.
        let environment = BTreeMap::from([("PATH".to_owned(), std::env::var("PATH").unwrap_or_default())]);
        Context::new("django-schema", request)
            .unwrap()
            .with_environment(environment)
            .with_files(repository_files(root).unwrap())
    }

    /// Pins the facts the helper writes for `root` with `inputs` as [`LIBRARY_FACTS`], its versions written as
    /// placeholders.
    fn facts(&self, root: &Path, settings: &str) {
        let root = root.canonicalize().unwrap();
        let definition = json!({"id": "schema", "extractor": "django-schema", "inputs": {"settings": settings}});
        let request = serde_json::to_string(&testing::request(&root, definition, true)).unwrap();
        let mut helper = Command::new(&self.python)
            .arg(manifest().join(HELPER))
            .current_dir(&root)
            .env_clear()
            .envs([
                ("LANG", "C.UTF-8"),
                ("LC_ALL", "C.UTF-8"),
                ("TZ", "UTC"),
                ("PYTHONDONTWRITEBYTECODE", "1"),
            ])
            .env("DJANGO_SETTINGS_MODULE", settings)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        helper.stdin.take().unwrap().write_all(request.as_bytes()).unwrap();
        let output = helper.wait_with_output().unwrap();
        assert!(output.status.success(), "{} has no facts", root.display());
        let mut facts: Value = serde_json::from_slice(&output.stdout).unwrap();
        facts["django"] = json!("<django>");
        facts["python"] = json!("<python>");
        golden(
            &manifest().join(LIBRARY_FACTS),
            &normalized(&format!("{}\n", serde_json::to_string_pretty(&facts).unwrap()), &root, &self.python),
        );
    }

    /// Pins what collecting `root` with `inputs` writes: the extraction as `<name>.json`, or the failure report's
    /// summary and first error as `<name>.txt`.
    fn check(&self, name: &str, root: &Path, inputs: Value) {
        self.check_with(name, root, inputs, true);
    }

    fn check_with(&self, name: &str, root: &Path, mut inputs: Value, trusted: bool) {
        if inputs.get("snapshot").is_none() {
            inputs["python"] = json!(self.python);
        }
        let root = root.canonicalize().unwrap();
        let cx = self.context(&root, inputs, trusted);
        match testing::extract(&cx, collect) {
            Ok(extraction) => golden(
                &goldens().join(format!("{name}.json")),
                &normalized(
                    &format!("{}\n", serde_json::to_string_pretty(&without_versions(extraction)).unwrap()),
                    &root,
                    &self.python,
                ),
            ),
            // What the failure report says, as users read it: its summary and its first error.
            Err(error) => golden(
                &goldens().join(format!("{name}.txt")),
                &normalized(&format!("{}\n", Failed::summarized(&error, Summaries::Sdk)), &root, &self.python),
            ),
        }
    }
}

#[test]
fn django_schema_output_is_pinned() {
    let Some(python) = python() else {
        return;
    };
    let release = django_release(&python);
    if release != GOLDEN_DJANGO {
        eprintln!("the goldens are Django {GOLDEN_DJANGO}'s; {python} has Django {release}, so they aren't checked");
        return;
    }
    fs::create_dir_all(goldens()).unwrap();
    let suite = Suite { python };
    let settings = json!({"settings": "settings"});

    let bookshop = project("");
    suite.check("bookshop", bookshop.path(), settings.clone());
    suite.check_with("bookshop-untrusted", bookshop.path(), settings.clone(), false);
    suite.check("no-settings", bookshop.path(), json!({}));
    suite.check("absent", bookshop.path(), json!({"settings": "not_real_settings"}));
    suite.check(
        "environment-input",
        bookshop.path(),
        json!({"settings": "settings", "env": {"A": "b"}}),
    );

    let values = project(VALUES);
    suite.check("values", values.path(), settings.clone());

    let relations = project(RELATIONS);
    suite.check("relations", relations.path(), settings.clone());

    let access = project("\nfrom django.db import connection\nconnection.cursor()\n");
    suite.check("database-access", access.path(), settings.clone());

    // Code that writes to the process's stdout as Django loads it leaves the helper's output no extraction.
    let noisy = project("\nimport os\nos.write(1, b\"loaded\\n\")\n");
    suite.check("noisy-import", noisy.path(), settings.clone());

    let failing_field = project(
        r#"
class Broken(models.TextField):
    def db_parameters(self, connection):
        raise ValueError("no parameters")


class Note(models.Model):
    body = Broken()

    class Meta:
        db_table = "notes"
"#,
    );
    suite.check("failing-field", failing_field.path(), settings.clone());

    let failing_index = project(
        r#"
class Note(models.Model):
    body = models.TextField()

    class Meta:
        db_table = "notes"
        indexes = [models.Index(fields=["missing"], name="notes_missing")]
"#,
    );
    suite.check("failing-index", failing_index.path(), settings.clone());

    let shared = project(
        r#"
class First(models.Model):
    class Meta:
        db_table = "shared"


class Second(models.Model):
    class Meta:
        db_table = "shared"
"#,
    );
    suite.check("shared-table", shared.path(), settings.clone());

    // The Django project is in `site/`, which its own modules are imported from, with a second app.
    let site = tempfile::tempdir().unwrap();
    let project_root = site.path().join("site");
    copy(&manifest().join(FIXTURE), &project_root);
    fs::create_dir_all(project_root.join("extras")).unwrap();
    fs::write(project_root.join("extras/__init__.py"), "").unwrap();
    fs::write(
        project_root.join("extras/models.py"),
        "from django.db import models\n\n\nclass Badge(models.Model):\n    author = models.ForeignKey(\"schemaapp.Author\", on_delete=models.CASCADE)\n",
    )
    .unwrap();
    let declared = fs::read_to_string(project_root.join("settings.py")).unwrap();
    fs::write(
        project_root.join("settings.py"),
        declared.replace("INSTALLED_APPS = [\"schemaapp\"]", "INSTALLED_APPS = [\"schemaapp\", \"extras\"]")
            + "DATABASES[\"other\"] = {\"ENGINE\": \"django.db.backends.sqlite3\", \"NAME\": \":memory:\"}\n",
    )
    .unwrap();
    suite.check("site", site.path(), json!({"settings": "settings", "root": "site"}));
    suite.check(
        "site-extras",
        site.path(),
        json!({"settings": "settings", "root": "site", "apps": ["extras"]}),
    );
    suite.check(
        "site-database",
        site.path(),
        json!({"settings": "settings", "root": "site", "database": "other"}),
    );
    suite.check(
        "site-unknown-app",
        site.path(),
        json!({"settings": "settings", "root": "site", "apps": ["shop"]}),
    );
    suite.check(
        "site-empty-apps",
        site.path(),
        json!({"settings": "settings", "root": "site", "apps": []}),
    );
    suite.check("site-outside-root", site.path(), json!({"settings": "settings", "root": "../site"}));
    suite.check("site-elsewhere", site.path(), json!({"settings": "settings", "root": "web"}));

    let thistledown = tempfile::tempdir().unwrap();
    copy(&manifest().join(THISTLEDOWN), thistledown.path());
    suite.check("thistledown", thistledown.path(), settings.clone());
    suite.facts(thistledown.path(), "settings");

    let snapshot = tempfile::tempdir().unwrap();
    fs::copy(
        manifest().join("tests/fixtures/django.extraction.json"),
        snapshot.path().join("schema.json"),
    )
    .unwrap();
    suite.check("snapshot", snapshot.path(), json!({"snapshot": "schema.json"}));
    suite.check("snapshot-absent", snapshot.path(), json!({"snapshot": "missing.json"}));
}
