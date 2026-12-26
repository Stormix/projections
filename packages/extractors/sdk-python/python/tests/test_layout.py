"""Where a project keeps the packages it publishes (`layout`), and their modules (`modules`): the rules
`python-api/src/layout/tests.rs` and `modules.rs` test in Rust, which `python-api/tests/agreement.rs` runs both of."""

import unittest

from projections_python.api.layout import Package, _every_package, _Files, _wildcard, import_name, locate
from projections_python.api.modules import modules


def located(manifest, paths):
    return [
        (package.name, package.path, package.module, package.found_by)
        for package in locate(manifest, [], "", sorted(paths))
    ]


class LayoutTest(unittest.TestCase):
    def test_a_distribution_name_imports_as_its_normalized_name(self):
        self.assertEqual(import_name("Flask-Login"), "flask_login")
        self.assertEqual(import_name("zope.interface"), "zope_interface")
        self.assertEqual(import_name("acme__ledger"), "acme_ledger")

    def test_the_project_name_is_found_in_a_src_layout_then_a_flat_one(self):
        manifest = {"project": {"name": "Acme-Ledger"}}
        self.assertEqual(
            located(manifest, ["src/acme_ledger/__init__.py", "acme_ledger/__init__.py"]),
            [("acme_ledger", "src/acme_ledger", False, "project.name")],
        )
        self.assertEqual(
            located(manifest, ["acme_ledger/__init__.py", "tests/test_ledger.py"]),
            [("acme_ledger", "acme_ledger", False, "project.name")],
        )
        # A distribution of one module.
        self.assertEqual(located(manifest, ["acme_ledger.py"]), [("acme_ledger", "acme_ledger", True, "project.name")])

    def test_the_backends_configuration_wins_over_the_name(self):
        tree = ["src/acme/__init__.py", "src/acme/core.py", "lib/other/__init__.py", "src/acme_ledger/__init__.py"]

        def named(tool):
            return {"project": {"name": "acme-ledger"}, "tool": tool}

        self.assertEqual(
            located(named({"hatch": {"build": {"targets": {"wheel": {"packages": ["src/acme"]}}}}}), tree),
            [("acme", "src/acme", False, "tool.hatch.build.targets.wheel.packages")],
        )
        poetry = {"poetry": {"packages": [{"include": "acme", "from": "src"}]}}
        self.assertEqual(located(named(poetry), tree)[0][1], "src/acme")
        self.assertEqual(located(named({"flit": {"module": {"name": "acme"}}}), tree)[0][1], "src/acme")
        uv = {"uv": {"build-backend": {"module-name": "other", "module-root": "lib"}}}
        self.assertEqual(located(named(uv), tree)[0][1], "lib/other")
        # setuptools lists subpackages too; package-dir moves the root package's directory.
        listed = {"setuptools": {"packages": ["acme", "acme.core"], "package-dir": {"": "src"}}}
        self.assertEqual(located(named(listed), tree), [("acme", "src/acme", False, "tool.setuptools.packages")])
        find = {"setuptools": {"packages": {"find": {"where": ["src"], "include": ["acme*"], "exclude": ["acme_*"]}}}}
        self.assertEqual(located(named(find), tree), [("acme", "src/acme", False, "tool.setuptools.packages.find")])
        maturin = {"maturin": {"python-source": "src", "module-name": "acme._core"}}
        self.assertEqual(located(named(maturin), tree)[0][1], "src/acme")

    def test_without_a_name_every_package_in_src_is_read(self):
        self.assertEqual(
            located({"project": {}}, ["src/beta/__init__.py", "src/alpha/__init__.pyi", "src/scripts/run.py"]),
            [("alpha", "src/alpha", False, "src"), ("beta", "src/beta", False, "src")],
        )
        self.assertEqual(located({"project": {"name": "site"}}, ["manage.py", "site/settings.py"]), [])

    def test_named_packages_override_the_manifest_and_may_be_subpackages(self):
        tree = sorted(["src/acme/__init__.py", "src/acme/client/__init__.py", "backend/__init__.py"])
        found = locate({"project": {"name": "acme"}}, ["acme.client", "missing"], "", tree)
        self.assertEqual([(package.name, package.path) for package in found], [("acme.client", "src/acme/client")])
        # Within a project below the root.
        tree = sorted(["services/api/pyproject.toml", "services/api/src/api_client/__init__.py"])
        found = locate({"project": {"name": "api-client"}}, [], "services/api", tree)
        self.assertEqual(found[0].path, "services/api/src/api_client")

    def test_setuptools_ships_only_the_subpackages_it_finds_or_lists(self):
        tree = sorted(
            [
                "src/acme/__init__.py",
                "src/acme/core.py",
                "src/acme/experimental/__init__.py",
                "src/acme/experimental/beta/__init__.py",
                "src/acme/client/__init__.py",
                "src/acme/data/notes.py",
            ]
        )

        def found(setuptools):
            manifest = {"project": {"name": "acme"}, "tool": {"setuptools": setuptools}}
            return [(package.name, package.excluded) for package in locate(manifest, [], "", tree)]

        excluded = ["acme.experimental", "acme.experimental.beta"]
        find = {"packages": {"find": {"where": ["src"], "include": ["acme*"], "exclude": ["acme.experimental*"]}}}
        self.assertEqual(found(find), [("acme", excluded)])
        self.assertEqual(found({"packages": ["acme", "acme.client"], "package-dir": {"": "src"}}), [("acme", excluded)])
        # Without a parent package, a directory of modules isn't one.
        self.assertEqual(
            _every_package("src", _Files(tree)), ["acme", "acme.client", "acme.experimental", "acme.experimental.beta"]
        )

    def test_setuptools_patterns_match_like_fnmatch_stars(self):
        self.assertTrue(_wildcard("acme*", "acme_ledger"))
        self.assertTrue(_wildcard("*", "anything"))
        self.assertTrue(_wildcard("a*c*e", "acme"))
        self.assertFalse(_wildcard("acme", "acme_ledger"))
        self.assertFalse(_wildcard("tests*", "acme"))


class ModulesTest(unittest.TestCase):
    def test_modules_are_named_by_their_dotted_paths_and_stubs_stand_in_for_sources_and_excluded_subpackages_are_left_out(
        self,
    ):
        package = Package("acme", "src/acme", False, "project.name", ["acme.sub"])
        files = sorted(
            [
                "src/acme/__init__.py",
                "src/acme/core.py",
                "src/acme/core.pyi",
                "src/acme/sub/__init__.py",
                "src/acme/sub/deep.py",
                "src/acme/my-scripts/run.py",
                "src/acme/data.json",
                "src/acmeish/__init__.py",
            ]
        )
        found = [(module.name, module.path, module.package) for module in modules(package, files)]
        self.assertEqual(found, [("acme", "src/acme/__init__.py", True), ("acme.core", "src/acme/core.pyi", False)])

    def test_a_packages_modules_are_found_where_its_files_start_without_reading_the_others(self):
        class Counted(list):
            """A sorted listing that counts how many of its files are read."""

            reads = 0

            def __getitem__(self, index):
                Counted.reads += 1
                return super().__getitem__(index)

            def __iter__(self):
                Counted.reads += len(self)
                return super().__iter__()

        others = [f"docs/page{index:05}.md" for index in range(5000)] + [f"zeta/m{index:05}.py" for index in range(5000)]
        files = Counted(sorted([*others, "src/acme/__init__.py", "src/acme/core.py", "src/acme.py"]))
        package = Package("acme", "src/acme", False, "project.name")
        found = [(module.name, module.path) for module in modules(package, files)]
        self.assertEqual(found, [("acme", "src/acme/__init__.py"), ("acme.core", "src/acme/core.py")])
        single = Package("acme", "src/acme", True, "project.name")
        self.assertEqual([module.path for module in modules(single, files)], ["src/acme.py"])
        self.assertLess(Counted.reads, 100)


if __name__ == "__main__":
    unittest.main()
