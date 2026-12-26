"""The names, paths and limits `python-public-api` reads packages with, and its stages' names."""

#: The extractor the built-in is, which names its failures.
EXTRACTOR = "python-public-api"

#: Reads the manifest, and finds the packages the project publishes.
STAGE_PACKAGES = "python-public-api/packages"
#: Lists each package's modules and reads their sources.
STAGE_MODULES = "python-public-api/modules"
#: Has the helper parse the modules with Python's `ast` into the public declarations and what contains them.
STAGE_PARSE = "python-public-api/parse"

#: The project's manifest, whose `[project]` table names the distribution.
PYPROJECT = "pyproject.toml"

#: setuptools' declarative and script configuration, read only for the Python version a project requires.
SETUP_CFG = "setup.cfg"
SETUP_PY = "setup.py"

#: setuptools' build backend (`setuptools.build_meta`) and its legacy one (`setuptools.build_meta:__legacy__`) both
#: start with this, and both run `setup.py`.
SETUPTOOLS_BACKEND = "setuptools.build_meta"

#: The directory a `src` layout keeps its importable packages in.
SOURCE_DIRECTORY = "src"

#: The file that makes a directory a regular package.
PACKAGE_INIT = "__init__"

#: A module's source, and its stub, which type checkers read in its place when both exist.
SOURCE_EXTENSION = "py"
STUB_EXTENSION = "pyi"

#: The launchers tried in order when `inputs.python` names no interpreter, as Python 3 is called on each platform:
#: `python3` on macOS and Linux, `python` or the `py -3` launcher on Windows.
DEFAULT_LAUNCHERS = (("python3",), ("python",), ("py", "-3"))

#: The interpreter's options: isolated (`-I`: no environment variables, user site or working directory on `sys.path`),
#: without `site` (`-S`) and without writing bytecode (`-B`), so only its standard library runs.
PYTHON_OPTIONS = ("-I", "-S", "-B")

#: The helper's directory, beside this module, and its file there.
HELPER_DIRECTORY = "helper"
HELPER_FILE = "python_public_api.py"

#: What running the helper with the interpreter `inputs.python` names is doing, as a tool's failure says it.
PURPOSE = "Parsing the package's Python sources"

#: The ecosystem the extraction declares, which selects compatibility rules.
ECOSYSTEM = "python"

#: The extraction schema.
SCHEMA = "api/v0"

#: What the extraction's metadata says it read and how.
ANALYSIS = "Python source parsed with ast, never imported: __all__, else names not starting with _, of public modules"

#: The relationship from a module or class to the declarations it holds.
CONTAINS = "contains"
