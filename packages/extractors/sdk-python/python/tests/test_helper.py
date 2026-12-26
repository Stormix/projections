"""The helper the library runs imports nothing of the examined repository: only the standard library and itself."""

import os
import unittest

from projections_python import api

# The standard library modules the helper may import.
HELPER_STANDARD_LIBRARY = ("__future__", "ast", "json", "os", "sys")


class HelperTest(unittest.TestCase):
    def test_the_helper_imports_only_the_standard_library_and_itself(self):
        directory = os.path.join(os.path.dirname(os.path.abspath(api.__file__)), "helper")
        modules = sorted(name[: -len(".py")] for name in os.listdir(directory) if name.endswith(".py"))
        self.assertIn("python_public_api", modules)
        for module in modules:
            with open(os.path.join(directory, f"{module}.py"), encoding="utf-8") as file:
                for line in file:
                    if line.startswith(("import ", "from ")):
                        imported = line.split()[1]
                        self.assertIn(imported, (*HELPER_STANDARD_LIBRARY, *modules), f"{module}.py imports {imported}")


if __name__ == "__main__":
    unittest.main()
