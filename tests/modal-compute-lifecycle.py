"""CPU-only billing attribution tests. No Modal client, network or inference."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from workers.video.compute_lifecycle import ComputeLifecycle


class LifecycleTests(unittest.TestCase):
    def test_startup_once_and_idle_gaps_without_double_counting(self):
        now = [100.0]
        jobs = {}
        meter = ComputeLifecycle(jobs, clock=lambda: now[0])
        now[0] = 112
        first = meter.begin("first")
        self.assertEqual(first["startup_seconds"], 12)
        self.assertEqual(first["idle_seconds"], 30)
        self.assertFalse(first["settled"])
        jobs["first"] = {"status": "complete", "seconds": 80, "compute_lifecycle": first}
        now[0] = 192
        meter.finish()
        now[0] = 197
        second = meter.begin("second")
        self.assertEqual(second["startup_seconds"], 0)
        self.assertEqual(jobs["compute-lifecycle:first"]["idle_seconds"], 5)
        self.assertTrue(jobs["compute-lifecycle:first"]["settled"])
        self.assertEqual(jobs["first"]["compute_lifecycle"]["idle_seconds"], 30, "Settlement never overwrites the generation record.")
        self.assertEqual(jobs["first"]["status"], "complete")
        jobs["second"] = {"status": "error", "seconds": 20, "error": "retained", "compute_lifecycle": second}
        now[0] = 217
        meter.finish()
        now[0] = 248
        meter.close()
        self.assertEqual(jobs["compute-lifecycle:second"]["idle_seconds"], 31)
        self.assertEqual(jobs["second"]["error"], "retained")
        total = sum(jobs[key]["seconds"] + jobs[f"compute-lifecycle:{key}"]["startup_seconds"] + jobs[f"compute-lifecycle:{key}"]["idle_seconds"] for key in ["first", "second"])
        self.assertEqual(total, 248 - 100, "Allocated lifetime equals observed container lifetime in this fixture.")

    def test_missing_record_and_unused_container(self):
        meter = ComputeLifecycle({}, clock=lambda: 100)
        meter.close()
        meter.begin("deleted")
        meter.finish()
        meter.close()

    def test_telemetry_failure_does_not_fail_generation(self):
        class Unavailable(dict):
            def get(self, _key):
                raise RuntimeError("unavailable")
        meter = ComputeLifecycle(Unavailable(), clock=lambda: 100)
        meter.begin("first")
        meter.finish()
        with self.assertLogs(level="WARNING") as logs:
            meter.begin("second")
        self.assertIn("telemetry not saved", logs.output[0])


if __name__ == "__main__":
    unittest.main()
