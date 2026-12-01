"""Hosted looks (Stage 5b): the Workers AI client and the equirect handling, no network."""

from __future__ import annotations

import base64

import cv2
import httpx
import numpy as np
import pytest

from backend.pipeline.hosted import (
    CloudflareEditor,
    HostedError,
    MissingCredentials,
    QuotaExceeded,
    QuotaLedger,
    hosted_look,
    input_size,
    neurons_for,
    seam_weight,
)


def png_b64(rgb: np.ndarray) -> str:
    return base64.b64encode(cv2.imencode(".png", rgb)[1].tobytes()).decode()


def client(handler) -> httpx.Client:  # noqa: ANN001
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_input_size_fits_limit_and_keeps_aspect() -> None:
    assert input_size(2048, 1024) == (480, 240)  # exactly 2:1
    assert input_size(300, 150) == (288, 144)
    assert input_size(1000, 333) == (480, 160)


def test_neurons_klein_4b() -> None:
    # 1024×512 out = 2 tiles, one 496×240 input = 1 tile
    assert neurons_for("@cf/black-forest-labs/flux-2-klein-4b", [(496, 240)], 1024, 512) == pytest.approx(2 * 26.05 + 5.37)


def test_seam_weight_edges_and_middle() -> None:
    w = seam_weight(1000)
    assert w[0] > 0.99 and w[-1] > 0.99 and w[500] == 0.0
    assert np.all(np.diff(w[:200]) <= 1e-6)


def test_editor_sends_multipart_and_decodes(tmp_path) -> None:  # noqa: ANN001
    seen = {}

    def handler(req: httpx.Request) -> httpx.Response:
        seen["url"] = str(req.url)
        seen["body"] = req.content
        return httpx.Response(200, json={"result": {"image": png_b64(np.full((256, 512, 3), 80, np.uint8))}, "success": True})

    ledger = QuotaLedger(tmp_path / "q.json")
    ed = CloudflareEditor("acct", "tok", ledger=ledger, client=client(handler))
    out = ed.edit("snow", [np.zeros((240, 496, 3), np.uint8)], 512, 256, seed=3)
    assert out.shape == (256, 512, 3)
    assert "accounts/acct/ai/run/@cf/black-forest-labs/flux-2-klein-4b" in seen["url"]
    assert b'name="input_image_0"' in seen["body"] and b'name="prompt"' in seen["body"]
    assert ledger.spent() == pytest.approx(ed.last_neurons)


def test_editor_rejects_large_inputs() -> None:
    ed = CloudflareEditor("a", "t", client=client(lambda r: httpx.Response(500)))
    with pytest.raises(HostedError):
        ed.edit("x", [np.zeros((512, 1024, 3), np.uint8)], 512, 256, seed=1)


def test_missing_credentials() -> None:
    with pytest.raises(MissingCredentials):
        CloudflareEditor("", "")


def test_quota_from_ledger_and_from_api(tmp_path) -> None:  # noqa: ANN001
    ledger = QuotaLedger(tmp_path / "q.json", daily=10)
    ed = CloudflareEditor("a", "t", ledger=ledger, client=client(lambda r: httpx.Response(500)))
    with pytest.raises(QuotaExceeded):
        ed.edit("x", [], 1024, 512, seed=1)
    ledger = QuotaLedger(tmp_path / "q2.json")
    ed = CloudflareEditor("a", "t", ledger=ledger, client=client(lambda r: httpx.Response(429, text="daily free allocation of neurons exceeded")))
    with pytest.raises(QuotaExceeded):
        ed.edit("x", [], 512, 256, seed=1)
    # Cloudflare says the day is used up: the ledger agrees from now on.
    assert ledger.spent() == ledger.daily


class FakeEditor:
    """Returns a horizontal gradient that starts fresh at the frame's left edge, so a single
    call has a hard seam between the last and first column."""

    model_id = "fake"
    last_neurons = 1.0

    def __init__(self) -> None:
        self.calls = 0

    def edit(self, prompt, images, width, height, seed, guidance=None):  # noqa: ANN001, ANN201
        self.calls += 1
        ramp = np.linspace(0, 255, width, dtype=np.float32)
        return np.repeat(np.repeat(ramp[None, :, None], height, 0), 3, 2).astype(np.uint8)


def test_seam_pass_removes_the_seam() -> None:
    rgb = np.zeros((1024, 2048, 3), np.uint8)
    one = hosted_look(rgb, "x", FakeEditor(), out_size=(512, 256), seam=False)
    ed = FakeEditor()
    two = hosted_look(rgb, "x", ed, out_size=(512, 256), seam=True)
    assert ed.calls == 2
    assert one.stats["seamDiff"] > 200
    assert two.stats["seamDiff"] < 5
