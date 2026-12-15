"""Compatibility entry point for rebuilding the studio's WebGL fallback."""

import runpy
import sys
from pathlib import Path

if __name__ == "__main__":
    sys.argv.append("--backdrop")
    runpy.run_path(str(Path(__file__).with_name("office-scene.py")), run_name="__main__")
