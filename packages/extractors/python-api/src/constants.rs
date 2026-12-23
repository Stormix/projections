//! The names, paths and limits `python-public-api` reads packages with.

/// The project's manifest, whose `[project]` table names the distribution.
pub const PYPROJECT: &str = "pyproject.toml";

/// setuptools' declarative and script configuration, read only for the Python version a project requires.
pub const SETUP_CFG: &str = "setup.cfg";
pub const SETUP_PY: &str = "setup.py";

/// setuptools' build backend (`setuptools.build_meta`) and its legacy one (`setuptools.build_meta:__legacy__`) both
/// start with this, and both run `setup.py`.
pub const SETUPTOOLS_BACKEND: &str = "setuptools.build_meta";

/// The directory a `src` layout keeps its importable packages in.
pub const SOURCE_DIRECTORY: &str = "src";

/// The file that makes a directory a regular package.
pub const PACKAGE_INIT: &str = "__init__";

/// A module's source, and its stub, which type checkers read in its place when both exist.
pub const SOURCE_EXTENSION: &str = "py";
pub const STUB_EXTENSION: &str = "pyi";

/// The interpreter `projections doctor` and `explore` look for when `inputs.python` names none.
pub const DEFAULT_PYTHON: &str = "python3";

/// The launchers tried in order when `inputs.python` names no interpreter, as Python 3 is called on each platform:
/// `python3` on macOS and Linux, `python` or the `py -3` launcher on Windows.
pub const DEFAULT_LAUNCHERS: [&[&str]; 3] = [&["python3"], &["python"], &["py", "-3"]];

/// The interpreter's options: isolated (`-I`: no environment variables, user site or working directory on
/// `sys.path`), without `site` (`-S`) and without writing bytecode (`-B`), so only its standard library runs.
pub const PYTHON_OPTIONS: [&str; 3] = ["-I", "-S", "-B"];

/// Where the helper is installed in the helper directory, and its file in this crate.
pub const INSTALLED_HELPER: &str = "helpers/python-public-api/python_public_api.py";
pub const HELPER_DIRECTORY: &str = "helper";
pub const HELPER_FILE: &str = "python_public_api.py";

/// The ecosystem the extraction declares, which selects compatibility rules.
pub const ECOSYSTEM: &str = "python";

/// The extraction schema.
pub const SCHEMA: &str = "api/v0";

/// What the extraction's metadata says it read and how.
pub const ANALYSIS: &str = "Python source parsed with ast, never imported: __all__, else names not starting with _, of public modules";

/// The relationship from a module or class to the declarations it holds.
pub const CONTAINS: &str = "contains";
