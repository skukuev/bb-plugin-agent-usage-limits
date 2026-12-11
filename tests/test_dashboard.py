import json
from pathlib import Path
import select
import shutil
import subprocess
import sys
import tempfile
import unittest
from urllib.request import urlopen


PLUGIN = Path(__file__).resolve().parents[1]


class DashboardTest(unittest.TestCase):
    def test_dashboard_returns_the_codex_plan_and_quota(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            for name in ("dashboard.py", "agy_limits.py", "index.html", "style.css", "app.js"):
                shutil.copy(PLUGIN / name, root)
            worker = root / "rust" / "target" / "release" / "provider-limits-worker"
            worker.parent.mkdir(parents=True)
            shutil.copy(PLUGIN / worker.relative_to(root), worker)
            cli = root / "fake-codex"
            shutil.copy(Path(__file__).with_name("fake_codex.py"), cli)
            cli.chmod(0o700)
            (root / "provider-settings.json").write_text(json.dumps({"kimi": False, "agy": False}))

            with subprocess.Popen(
                [sys.executable, "-u", str(root / "dashboard.py"), "--port", "0"],
                env={"PATH": str(root), "PROVIDER_LIMITS_CODEX_CLI": str(cli)},
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
            ) as server:
                try:
                    ready, _, _ = select.select([server.stdout], [], [], 5)
                    self.assertTrue(ready, "Dashboard did not start")
                    address = server.stdout.readline().strip()
                    self.assertIn("http://127.0.0.1:", address)
                    url = address.split()[-1]
                    with urlopen(f"{url}/api/limits", timeout=5) as response:
                        providers = json.load(response)["providers"]
                    codex = next(provider for provider in providers if provider["id"] == "codex")
                    self.assertIsNone(codex["error"])
                    self.assertEqual(codex["account"]["plan"], "plus")
                    self.assertEqual(codex["limits"][0]["windows"][0]["usedPercent"], 37)
                finally:
                    server.terminate()
                    server.wait(timeout=5)


if __name__ == "__main__":
    unittest.main()
