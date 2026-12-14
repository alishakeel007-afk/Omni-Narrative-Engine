import os
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from workers.video.scaling import gpu_scaling


class ScalingTest(unittest.TestCase):
    def read(self, **env):
        with mock.patch.dict(os.environ, env, clear=False):
            for name in ("LTX_MAX_CONTAINERS", "LTX_MIN_CONTAINERS", "LTX_SCALEDOWN_SECONDS"):
                if name not in env:
                    os.environ.pop(name, None)
            return gpu_scaling()

    def test_defaults_allow_three_parallel_containers_scaling_to_zero(self):
        s = self.read()
        self.assertEqual((s.min_containers, s.max_containers, s.scaledown_window), (0, 3, 30))

    def test_warm_pool_is_configurable(self):
        s = self.read(LTX_MIN_CONTAINERS="3", LTX_MAX_CONTAINERS="4", LTX_SCALEDOWN_SECONDS="600")
        self.assertEqual(s.decorator_options(), {"min_containers": 3, "max_containers": 4, "scaledown_window": 600})

    def test_invalid_values_fail_loudly(self):
        for env in ({"LTX_MAX_CONTAINERS": "x"}, {"LTX_MIN_CONTAINERS": "5", "LTX_MAX_CONTAINERS": "3"},
                    {"LTX_SCALEDOWN_SECONDS": "99999"}, {"LTX_MAX_CONTAINERS": "0"}):
            with self.assertRaises(ValueError):
                self.read(**env)


if __name__ == "__main__":
    unittest.main()
