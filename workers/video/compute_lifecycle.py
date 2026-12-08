"""Per-video allocation of observed GPU-container overhead. No inference imports.

Startup belongs to the first input; each idle gap belongs to its preceding input.
A pending tail uses the configured scaledown window until reuse or exit settles it.
This is application telemetry, not Modal's billing meter or a complete invoice.
"""
import logging
import time
import uuid


class ComputeLifecycle:
    def __init__(self, jobs, idle_window=30, clock=time.monotonic):
        self.jobs = jobs
        self.clock = clock
        self.entered = clock()
        self.idle_window = idle_window
        self.container_id = str(uuid.uuid4())
        self.first_input = True
        self.previous_job = None
        self.finished = None

    def _settle(self, now):
        if self.previous_job is None or self.finished is None:
            return
        try:
            record = self.jobs.get(self.previous_job)
            if record is None:
                return
            usage = record.get("compute_lifecycle", {})
            if usage.get("container_id") != self.container_id:
                return
            # A separate key prevents a late idle write from clobbering a newer
            # job status or file-deletion receipt (Modal Dict has no field CAS).
            self.jobs[f"compute-lifecycle:{self.previous_job}"] = {
                **usage, "idle_seconds": round(max(0, now - self.finished), 3),
                "idle_basis": "observed", "settled": True,
                "job_started_at": record.get("started_at"),
            }
        except Exception as error:
            # Billing telemetry must not lose an otherwise valid generated video.
            logging.warning("[modal-billing] idle telemetry not saved (%s)", type(error).__name__)

    def begin(self, job_id):
        now = self.clock()
        self._settle(now)
        startup = max(0, now - self.entered) if self.first_input else 0
        self.first_input = False
        self.previous_job = job_id
        self.finished = None
        return {"version": "modal-lifecycle-v1", "container_id": self.container_id,
                "startup_seconds": round(startup, 3), "idle_seconds": self.idle_window,
                "idle_basis": "configured-window", "settled": False}

    def finish(self):
        self.finished = self.clock()

    def close(self):
        self._settle(self.clock())
