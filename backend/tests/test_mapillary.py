import json
from pathlib import Path

import pytest

from backend.api import mapillary


def test_cluster_without_url_is_no_reconstruction(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Mapillary sometimes sends an sfm_cluster id without a download URL (12-05): that's
    "no reconstruction" (the depth job fails soft), and it isn't cached, so it's asked again."""
    calls: list[str] = []

    def fake_get(url: str) -> bytes:
        calls.append(url)
        return json.dumps({"id": "1", "sfm_cluster": {"id": "c9"}, "captured_at": 5}).encode()

    monkeypatch.setattr(mapillary, "_get", fake_get)
    monkeypatch.setattr(mapillary, "token", lambda: "t")
    assert mapillary.sfm_cluster("1", tmp_path) is None
    assert mapillary.sfm_cluster("1", tmp_path) is None
    assert len(calls) == 2
    assert not (tmp_path / "clusters.json").exists()
