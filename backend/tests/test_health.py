from fastapi.testclient import TestClient

from backend.api.main import app

client = TestClient(app)


def test_health_ok() -> None:
    body = client.get("/health").json()
    assert body["status"] == "ok"
    assert body["device"] in body["available_devices"]


def test_cors_allows_vite_dev_server() -> None:
    res = client.get("/health", headers={"Origin": "http://localhost:5173"})
    assert res.headers.get("access-control-allow-origin") == "http://localhost:5173"
