//! Reading what setuptools declares.

use super::*;
use anyhow::Result;
use std::collections::BTreeMap;

/// What `files` (path to text) declare through setuptools beside the `pyproject.toml` `manifest`, if any: each
/// declaration as `kind extra name specifier marker @file:line`, and each unread message.
/// Every file is read the same with CRLF line endings, as a checkout on Windows writes them.
fn declared(manifest: Option<&str>, files: &[(&str, &str)]) -> (Vec<String>, bool, Vec<String>) {
    let read = declared_as_written(manifest, files);
    let crlf: Vec<(&str, String)> = files.iter().map(|(path, text)| (*path, text.replace('\n', "\r\n"))).collect();
    let crlf: Vec<(&str, &str)> = crlf.iter().map(|(path, text)| (*path, text.as_str())).collect();
    assert_eq!(declared_as_written(manifest, &crlf), read, "with CRLF line endings");
    read
}

fn declared_as_written(manifest: Option<&str>, files: &[(&str, &str)]) -> (Vec<String>, bool, Vec<String>) {
    let files: BTreeMap<String, String> = files.iter().map(|(path, text)| (path.to_string(), text.to_string())).collect();
    let manifest = manifest.map(|text| Manifest {
        path: "pyproject.toml".into(),
        document: toml::from_str(text).unwrap(),
    });
    let read = |path: &str| Ok(files.get(path).cloned());
    let setuptools = read_setuptools(manifest.as_ref(), &read);
    let declarations = setuptools
        .declarations
        .iter()
        .map(|d| {
            let location = &d.evidence[0];
            format!(
                "{} {} {} {} {} @{}:{}",
                d.kind,
                d.group.as_deref().unwrap_or("-"),
                d.dependency.name,
                d.dependency.specifier.as_deref().unwrap_or("-"),
                d.dependency.marker.as_deref().unwrap_or("-"),
                location["source"].as_str().unwrap(),
                location["location"]["line"]
            )
        })
        .collect();
    let unread = setuptools
        .unread
        .iter()
        .map(|d| format!("{}:{} {}", d.path.as_deref().unwrap_or("-"), d.line.unwrap_or(0), d.message))
        .collect();
    (declarations, setuptools.declares, unread)
}

fn read_setuptools(manifest: Option<&Manifest>, read: &dyn Fn(&str) -> Result<Option<String>>) -> Setuptools {
    super::read(manifest, "", read).unwrap()
}

const BUILD_SYSTEM: &str = "[build-system]\nrequires = [\"setuptools\"]\nbuild-backend = \"setuptools.build_meta\"\n";

#[test]
fn a_literal_install_requires_in_setup_py_is_read_without_running_it() {
    let setup = "from setuptools import setup\nsetup(name=\"demo\", version=\"0.1\", install_requires=[\"numpy\", \"pandas\"])\n";
    let (declarations, declares, unread) = declared(Some(BUILD_SYSTEM), &[("setup.py", setup)]);
    assert_eq!(
        declarations,
        ["dependencies - numpy - - @setup.py:2", "dependencies - pandas - - @setup.py:2"]
    );
    assert!(declares);
    assert!(unread.is_empty(), "{unread:?}");
}

#[test]
fn setup_py_strings_tuples_comments_and_extras_are_read_as_python_writes_them() {
    let setup = r#"
import setuptools  # setup(install_requires=["not-this"])

def setup(**kwargs):  # a local helper named setup isn't the call
pass

setuptools.setup(
name='pyBKT',
install_requires=(
    'numpy>=1.20',  # the arrays
    "pandas" ">=1",
    r'''requests[socks] ; python_version >= "3.8"''',
    'scikit-learn\
',
),
extras_require={
    'Plot': ['matplotlib'],
    "test:sys_platform == 'win32'": ["pywin32; python_version < '3.12'"],
    ':python_version < "3.11"': 'tomli',
},
)
"#;
    let (declarations, _, unread) = declared(None, &[("setup.py", setup)]);
    assert_eq!(
        declarations,
        [
            "dependencies - numpy >=1.20 - @setup.py:10",
            "dependencies - pandas >=1 - @setup.py:11",
            "dependencies - requests - python_version >= \"3.8\" @setup.py:12",
            "dependencies - scikit-learn - - @setup.py:13",
            "optionalDependencies plot matplotlib - - @setup.py:17",
            "optionalDependencies test pywin32 - (sys_platform == 'win32') and (python_version < '3.12') @setup.py:18",
            "dependencies - tomli - python_version < \"3.11\" @setup.py:19",
        ]
    );
    assert!(unread.is_empty(), "{unread:?}");
}

#[test]
fn a_computed_install_requires_is_unread_where_it_is_passed() {
    for (value, line) in [
        ("requirements", 3),
        ("open('requirements.txt').read().splitlines()", 3),
        ("['numpy'] + extra", 3),
        ("[f'numpy>={MINIMUM}']", 3),
    ] {
        let setup = format!("from setuptools import setup\nsetup(\n    install_requires={value},\n)\n");
        let (declarations, declares, unread) = declared(None, &[("setup.py", &setup)]);
        assert!(declarations.is_empty(), "{value}: {declarations:?}");
        assert!(declares, "{value}");
        assert_eq!(unread.len(), 1, "{value}");
        assert!(
            unread[0].starts_with(&format!(
                "setup.py:{line} setup.py passes install_requires to setup() as a value it computes"
            )),
            "{value}: {}",
            unread[0]
        );
    }
    let (_, declares, unread) = declared(None, &[("setup.py", "from setuptools import setup\nsetup(\n  **metadata)\n")]);
    assert!(declares);
    assert!(
        unread[0].starts_with("setup.py:3 setup.py passes setup() keyword arguments with **"),
        "{unread:?}"
    );
    let (_, declares, unread) = declared(None, &[("setup.py", "import build\nbuild.run()\n")]);
    assert!(declares);
    assert!(unread[0].contains("has no setup() call"), "{unread:?}");
    // Nesting past what a dependency list needs isn't read, and doesn't overflow the stack.
    let nested = format!("setup(install_requires={}'numpy'{})\n", "[".repeat(100_000), "]".repeat(100_000));
    let (declarations, _, unread) = declared(None, &[("setup.py", &nested)]);
    assert!(declarations.is_empty());
    assert!(unread[0].contains("as a value it computes"), "{unread:?}");
    // A setup() call without install_requires declares nothing.
    let (declarations, declares, unread) = declared(None, &[("setup.py", "from setuptools import setup\nsetup(name='x')\n")]);
    assert!(declarations.is_empty() && !declares && unread.is_empty());
}

#[test]
fn a_module_level_name_bound_once_to_a_literal_is_read_where_it_is_bound() {
    let setup = "from setuptools import setup\n\nrequires = [\n    'botocore>=1.45.7,<1.46.0',\n    'jmespath>=0.7.1,<2.0.0',\n]\nEXTRAS = {'crt': ['awscrt==0.23.8']}; VERSION = '1.0'\n\nif __name__ == '__main__':\n    setup(\n        name='demo',\n        install_requires=requires,\n        extras_require=EXTRAS,\n    )\n";
    let (declarations, declares, unread) = declared(None, &[("setup.py", setup)]);
    assert_eq!(
        declarations,
        [
            "dependencies - botocore >=1.45.7,<1.46.0 - @setup.py:4",
            "dependencies - jmespath >=0.7.1,<2.0.0 - @setup.py:5",
            "optionalDependencies crt awscrt ==0.23.8 - @setup.py:7",
        ]
    );
    assert!(declares && unread.is_empty(), "{unread:?}");
}

#[test]
fn a_name_bound_more_than_once_or_changed_stays_computed() {
    let requires = "requires = ['numpy']\n";
    for (case, around) in [
        ("rebound", format!("{requires}requires = ['pandas']\n")),
        ("augmented", format!("{requires}requires += ['pandas']\n")),
        ("floor-divided", format!("{requires}requires //= 2\n")),
        ("appended", format!("{requires}requires.append('pandas')\n")),
        ("item assigned", format!("{requires}requires[0] = 'pandas'\n")),
        ("unpacked", format!("{requires}other, requires = [], ['pandas']\n")),
        ("chained", "requires = base = ['numpy']\n".to_owned()),
        ("conditional", "if True:\n    requires = ['numpy']\n".to_owned()),
        ("conditional too", format!("{requires}if WINDOWS:\n    requires = ['pywin32']\n")),
        ("looped", format!("{requires}for requires in [[]]:\n    pass\n")),
        ("imported", format!("{requires}from deps import requires\n")),
        ("a parameter", format!("{requires}def build(requires):\n    pass\n")),
        ("deleted", format!("{requires}del requires\n")),
        (
            "unpacked in a loop",
            format!("{requires}for _, requires in [(None, ['pandas'])]:\n    pass\n"),
        ),
        ("aliased", format!("{requires}alias = requires\nalias.append('pandas')\n")),
        ("passed to a call", format!("{requires}add_extras(requires)\n")),
        ("after a semicolon", "VERSION = '1'; requires = ['numpy']\n".to_owned()),
        (
            "under a one-line if",
            "if WINDOWS: VERSION = '1'; requires = ['numpy']\n".to_owned(),
        ),
        ("computed", "requires = load('requirements.txt')\n".to_owned()),
        ("continued", "requires = \\\n    load()\n".to_owned()),
        ("never bound", String::new()),
    ] {
        let setup = format!("from setuptools import setup\n{around}setup(\n    install_requires=requires,\n)\n");
        let (declarations, declares, unread) = declared(None, &[("setup.py", &setup)]);
        assert!(declarations.is_empty(), "{case}: {declarations:?}");
        assert!(declares, "{case}");
        assert!(
            unread.len() == 1 && unread[0].contains("passes install_requires to setup() as a value it computes"),
            "{case}: {unread:?}"
        );
    }
    // A name metadata keywords pass isn't resolved: only requirements are.
    let setup = "from setuptools import setup\nNAME = 'demo'\nsetup(name=NAME, install_requires=[])\n";
    assert_eq!(metadata_of(None, &[("setup.py", setup)]), (None, None));
}

#[test]
fn setup_cfg_lists_lines_or_semicolon_separated_items_and_file_directives() {
    let cfg = "[metadata]\nname = demo\n\n[options]\npackages = find:\nInstall-Requires =\n    numpy>=1.20\n    # a comment\n    pandas ; python_version >= '3.9'\n\n[options.extras_require]\nplot = matplotlib; seaborn\ndocs = file: docs/requirements.txt\n";
    let docs = "# for the docs\nsphinx>=7  # the builder\n-r base.txt\n";
    let (declarations, declares, unread) = declared(None, &[("setup.cfg", cfg), ("docs/requirements.txt", docs)]);
    assert_eq!(
        declarations,
        [
            "dependencies - numpy >=1.20 - @setup.cfg:7",
            "dependencies - pandas - python_version >= '3.9' @setup.cfg:9",
            "optionalDependencies plot matplotlib - - @setup.cfg:12",
            "optionalDependencies plot seaborn - - @setup.cfg:12",
            "optionalDependencies docs sphinx >=7 - @docs/requirements.txt:2",
        ]
    );
    assert!(declares && unread.is_empty(), "{unread:?}");
    let (_, _, unread) = declared(None, &[("setup.cfg", "[options]\ninstall_requires = file: missing.txt\n")]);
    assert_eq!(
        unread,
        ["setup.cfg:2 setup.cfg names missing.txt for its requirements, which the revision doesn't have, so they aren't read"]
    );
}

#[test]
fn setup_py_overrides_setup_cfg_as_setuptools_merges_them() {
    let files = [
        ("setup.cfg", "[options]\ninstall_requires =\n    numpy\n"),
        ("setup.py", "from setuptools import setup\nsetup(install_requires=['pandas'])\n"),
    ];
    let (declarations, ..) = declared(None, &files);
    assert_eq!(declarations, ["dependencies - pandas - - @setup.py:2"]);
    let files = [files[0], ("setup.py", "from setuptools import setup\nsetup()\n")];
    let (declarations, ..) = declared(None, &files);
    assert_eq!(declarations, ["dependencies - numpy - - @setup.cfg:3"]);
}

#[test]
fn a_project_table_decides_what_setuptools_takes_from_outside_it() {
    let setup = ("setup.py", "from setuptools import setup\nsetup(install_requires=['numpy'])\n");
    // Static dependencies: setuptools ignores install_requires, and says so.
    let (declarations, declares, unread) = declared(Some("[project]\nname = \"demo\"\n"), &[setup]);
    assert!(declarations.is_empty());
    assert!(declares);
    assert!(
        unread[0].starts_with("setup.py:2 setup.py declares install_requires, which setuptools ignores"),
        "{unread:?}"
    );
    // Dynamic dependencies come from setup.py, or from the files [tool.setuptools.dynamic] names.
    let dynamic = "[project]\nname = \"demo\"\ndynamic = [\"dependencies\", \"optional-dependencies\"]\n";
    let (declarations, ..) = declared(Some(dynamic), &[setup]);
    assert_eq!(declarations, ["dependencies - numpy - - @setup.py:2"]);
    let files = format!(
        "{dynamic}[tool.setuptools.dynamic]\ndependencies = {{file = [\"requirements.in\"]}}\noptional-dependencies.dev = {{file = \"dev.in\"}}\n"
    );
    let (declarations, ..) = declared(Some(&files), &[setup, ("requirements.in", "httpx\n"), ("dev.in", "pytest\n")]);
    assert_eq!(
        declarations,
        [
            "dependencies - httpx - - @requirements.in:1",
            "optionalDependencies dev pytest - - @dev.in:1"
        ]
    );
    // A Poetry project declares its dependencies in [tool.poetry].
    let (declarations, declares, unread) = declared(Some("[tool.poetry]\nname = \"demo\"\n"), &[setup]);
    assert!(declarations.is_empty() && !declares && unread.is_empty());
}

#[test]
fn an_empty_setup_py_literal_is_filled_from_setup_cfg_as_setuptools_fills_it() {
    let cfg = (
        "setup.cfg",
        "[options]\ninstall_requires = numpy\n[options.extras_require]\nplot = matplotlib\n",
    );
    let py = (
        "setup.py",
        "from setuptools import setup\nsetup(install_requires=[], extras_require={})\n",
    );
    let (declarations, ..) = declared(None, &[cfg, py]);
    assert_eq!(
        declarations,
        [
            "dependencies - numpy - - @setup.cfg:2",
            "optionalDependencies plot matplotlib - - @setup.cfg:4"
        ]
    );
    // Without setup.cfg, an empty list declares no dependencies, which isn't a missing source.
    let (declarations, declares, unread) = declared(None, &[py]);
    assert!(declarations.is_empty() && declares && unread.is_empty(), "{unread:?}");
}

#[test]
fn keywords_setup_py_may_pass_unread_are_said_for_extras_too() {
    let py = (
        "setup.py",
        "from setuptools import setup\nsetup(install_requires=['numpy'], **metadata)\n",
    );
    let (declarations, _, unread) = declared(None, &[py]);
    assert_eq!(declarations, ["dependencies - numpy - - @setup.py:2"]);
    assert_eq!(unread.len(), 1);
    assert!(
        unread[0].starts_with("setup.py:2 setup.py passes setup() keyword arguments with ** (line 2), so any extras_require among"),
        "{unread:?}"
    );
    let cfg = ("setup.cfg", "[options]\ninstall_requires = numpy\n");
    let (_, _, unread) = declared(None, &[cfg, ("setup.py", "import build\nbuild.run()\n")]);
    assert_eq!(unread.len(), 1);
    assert!(
        unread[0].contains("has no setup() call") && unread[0].contains("any extras_require it passes"),
        "{unread:?}"
    );
    // Only the optional dependencies are dynamic: setup.py's ** may hold extras_require alone.
    let dynamic = "[project]\nname = \"demo\"\ndependencies = []\ndynamic = [\"optional-dependencies\"]\n";
    let (_, _, unread) = declared(Some(dynamic), &[("setup.py", "from setuptools import setup\nsetup(**metadata)\n")]);
    assert_eq!(unread.len(), 1);
    assert!(unread[0].contains("so any extras_require among them"), "{unread:?}");
}

#[test]
fn a_file_directive_names_files_over_several_lines() {
    let cfg = "[options]\ninstall_requires = file: base.txt,\n    extra.txt\n";
    let files = [("setup.cfg", cfg), ("base.txt", "numpy\n"), ("extra.txt", "pandas\n")];
    let (declarations, _, unread) = declared(None, &files);
    assert_eq!(
        declarations,
        ["dependencies - numpy - - @base.txt:1", "dependencies - pandas - - @extra.txt:1"]
    );
    assert!(unread.is_empty(), "{unread:?}");
}

#[test]
fn setup_cfg_values_continue_only_deeper_than_their_option_past_comments() {
    let cfg =
        "[options]\n  install_requires =\n      numpy\n# between requirements\n  ; and indented\n\n      pandas\n  zip_safe = False\n";
    let (declarations, ..) = declared(None, &[("setup.cfg", cfg)]);
    assert_eq!(
        declarations,
        ["dependencies - numpy - - @setup.cfg:3", "dependencies - pandas - - @setup.cfg:7"]
    );
}

/// The name and `requires-python` setuptools gives the project in `files`, beside the `pyproject.toml` `manifest`.
fn metadata_of(manifest: Option<&str>, files: &[(&str, &str)]) -> (Option<String>, Option<String>) {
    let files: BTreeMap<String, String> = files.iter().map(|(path, text)| (path.to_string(), text.to_string())).collect();
    let manifest = manifest.map(|text| Manifest {
        path: "pyproject.toml".into(),
        document: toml::from_str(text).unwrap(),
    });
    let read = |path: &str| Ok(files.get(path).cloned());
    let setuptools = read_setuptools(manifest.as_ref(), &read);
    (setuptools.name, setuptools.requires_python)
}

#[test]
fn a_literal_name_and_python_requires_are_read_from_setup_py_or_setup_cfg() {
    let both = |name: &str, requires: &str| (Some(name.to_owned()), Some(requires.to_owned()));
    let setup = "from setuptools import setup\nsetup(\n    name='Demo_Lib',\n    python_requires=\">=3.9\",\n)\n";
    assert_eq!(metadata_of(Some(BUILD_SYSTEM), &[("setup.py", setup)]), both("Demo_Lib", ">=3.9"));
    let cfg = "[metadata]\nname = demo\n\n[options]\npython-requires = >=3.8\n";
    assert_eq!(metadata_of(None, &[("setup.cfg", cfg)]), both("demo", ">=3.8"));
    // A keyword setup.py passes overrides setup.cfg's, unless it is empty, which setuptools fills from setup.cfg.
    let setup = "from setuptools import setup\nsetup(name='from-py', python_requires='')\n";
    assert_eq!(
        metadata_of(None, &[("setup.py", setup), ("setup.cfg", cfg)]),
        both("from-py", ">=3.8")
    );
}

#[test]
fn a_computed_name_or_python_requires_is_not_read() {
    let cfg = "[metadata]\nname = demo\n\n[options]\npython_requires = >=3.8\n";
    let setup = "from setuptools import setup\nNAME = 'demo'\nsetup(name=NAME, python_requires=f'>={MINIMUM}')\n";
    assert_eq!(metadata_of(None, &[("setup.py", setup), ("setup.cfg", cfg)]), (None, None));
    let setup = "from setuptools import setup\nsetup(name=['demo'], python_requires='>=' + '3.9')\n";
    assert_eq!(metadata_of(None, &[("setup.py", setup)]), (None, None));
}

#[test]
fn project_names_the_project_and_its_requires_python_unless_dynamic() {
    let setup = "from setuptools import setup\nsetup(name='other', python_requires='>=3.9')\n";
    let project = "[project]\nname = \"demo\"\nrequires-python = \">=3.10\"\n";
    assert_eq!(metadata_of(Some(project), &[("setup.py", setup)]), (None, None));
    let dynamic = "[project]\nname = \"demo\"\ndynamic = [\"requires-python\"]\n";
    assert_eq!(metadata_of(Some(dynamic), &[("setup.py", setup)]), (None, Some(">=3.9".to_owned())));
    let poetry = "[tool.poetry]\nname = \"demo\"\n";
    assert_eq!(metadata_of(Some(poetry), &[("setup.py", setup)]), (None, None));
}

#[test]
fn the_packages_setup_py_passes_are_read_without_running_it() {
    let passed = |arguments: &str| {
        packages(&format!(
            "from setuptools import setup\nsetup(\n    name='x',\n    {arguments},\n)\n"
        ))
    };
    assert_eq!(
        passed("packages=find_packages()"),
        Some((4, Packages::Found("find_packages".into())))
    );
    assert_eq!(
        passed("packages=setuptools.find_namespace_packages(where='src', exclude=['tests*'])"),
        Some((4, Packages::Found("setuptools.find_namespace_packages".into())))
    );
    assert_eq!(passed("packages=['acme', 'acme.client']"), Some((4, Packages::Listed(2))));
    assert_eq!(passed("packages=find_packages() + ['extra']"), Some((4, Packages::Computed)));
    assert_eq!(passed("packages=PACKAGES"), Some((4, Packages::Computed)));
    assert_eq!(passed("packages=[]"), None);
    assert_eq!(passed("py_modules=['acme']"), None);
}
