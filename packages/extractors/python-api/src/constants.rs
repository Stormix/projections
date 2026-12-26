//! The names and paths the rules read a Python project with.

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

/// The launchers tried in order when `inputs.python` names no interpreter, as Python 3 is called on each platform:
/// `python3` on macOS and Linux, `python` or the `py -3` launcher on Windows.
pub const DEFAULT_LAUNCHERS: [&[&str]; 3] = [&["python3"], &["python"], &["py", "-3"]];
