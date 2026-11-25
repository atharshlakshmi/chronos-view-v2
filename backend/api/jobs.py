"""Single-worker job queue: one model on the GPU at a time, progress, cooperative cancel.

Jobs are kept in memory (they're cheap to redo; results live in the disk cache). Submitting
a job whose key is already queued or running returns that job instead of a duplicate.
"""

from __future__ import annotations

import logging
import queue
import threading
import time
import traceback
import uuid
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal

log = logging.getLogger(__name__)

Status = Literal["queued", "running", "done", "error", "cancelled"]
ACTIVE: tuple[Status, ...] = ("queued", "running")


class JobCancelled(Exception):
    pass


@dataclass
class Job:
    op: str
    key: str
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    status: Status = "queued"
    progress: float = 0.0
    message: str = ""
    result: dict[str, Any] | None = None
    error: str | None = None
    created_at: float = field(default_factory=time.time)
    started_at: float | None = None
    finished_at: float | None = None
    cancel_event: threading.Event = field(default_factory=threading.Event, repr=False)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "op": self.op,
            "key": self.key,
            "status": self.status,
            "progress": round(self.progress, 3),
            "message": self.message,
            "result": self.result,
            "error": self.error,
            "createdAt": self.created_at,
            "startedAt": self.started_at,
            "finishedAt": self.finished_at,
        }


class JobContext:
    """Handed to a job function: report progress, check for cancellation."""

    def __init__(self, job: Job) -> None:
        self._job = job

    def progress(self, fraction: float, message: str = "") -> None:
        self._job.progress = max(self._job.progress, min(1.0, fraction))
        if message:
            self._job.message = message

    def update(self, partial: dict[str, Any]) -> None:
        """Publish partial results while running (e.g. a tour's finished stops)."""
        self._job.result = {**(self._job.result or {}), **partial}

    def cancelled(self) -> bool:
        return self._job.cancel_event.is_set()

    def raise_if_cancelled(self) -> None:
        if self.cancelled():
            raise JobCancelled()


JobFn = Callable[[JobContext], dict[str, Any]]


class JobQueue:
    def __init__(self, max_history: int = 200) -> None:
        self._jobs: OrderedDict[str, Job] = OrderedDict()
        self._fns: dict[str, JobFn] = {}
        self._queue: queue.Queue[str | None] = queue.Queue()
        self._lock = threading.Lock()
        self._max_history = max_history
        self._worker: threading.Thread | None = None

    def submit(self, op: str, key: str, fn: JobFn) -> Job:
        with self._lock:
            for job in self._jobs.values():
                if job.key == key and job.status in ACTIVE:
                    return job
            job = Job(op=op, key=key)
            self._jobs[job.id] = job
            self._fns[job.id] = fn
            self._trim()
            if self._worker is None or not self._worker.is_alive():
                self._worker = threading.Thread(target=self._run, name="job-worker", daemon=True)
                self._worker.start()
        self._queue.put(job.id)
        return job

    def get(self, job_id: str) -> Job | None:
        return self._jobs.get(job_id)

    def list(self) -> list[Job]:
        return list(reversed(self._jobs.values()))

    def cancel(self, job_id: str) -> Job | None:
        job = self._jobs.get(job_id)
        if job is None:
            return None
        job.cancel_event.set()
        if job.status == "queued":
            job.status = "cancelled"
            job.finished_at = time.time()
        return job

    def counts(self) -> dict[str, int]:
        out: dict[str, int] = {}
        for job in self._jobs.values():
            out[job.status] = out.get(job.status, 0) + 1
        return out

    def wait(self, job_id: str, timeout: float = 60.0) -> Job:
        """Block until a job finishes (tests and scripts)."""
        end = time.time() + timeout
        while time.time() < end:
            job = self._jobs[job_id]
            if job.status not in ACTIVE:
                return job
            time.sleep(0.02)
        raise TimeoutError(job_id)

    def shutdown(self) -> None:
        self._queue.put(None)

    def _trim(self) -> None:
        finished = [j for j in self._jobs.values() if j.status not in ACTIVE]
        for job in finished[: max(0, len(self._jobs) - self._max_history)]:
            self._jobs.pop(job.id, None)
            self._fns.pop(job.id, None)

    def _run(self) -> None:
        while True:
            job_id = self._queue.get()
            if job_id is None:
                return
            job = self._jobs.get(job_id)
            fn = self._fns.pop(job_id, None)
            if job is None or fn is None or job.status != "queued":
                continue
            job.status = "running"
            job.started_at = time.time()
            try:
                job.result = fn(JobContext(job))
                job.status = "done"
                job.progress = 1.0
            except JobCancelled:
                job.status = "cancelled"
            except Exception as err:  # noqa: BLE001 - reported to the client
                log.error("job %s (%s) failed:\n%s", job.id, job.op, traceback.format_exc())
                job.status = "error"
                job.error = f"{type(err).__name__}: {err}"
            finally:
                job.finished_at = time.time()
