"""Exercise the workbench's Responses clients against the caller's local mock gateway."""
import json
from pathlib import Path
import sys
from urllib.request import Request

root = Path(__file__).resolve().parents[1] / "lib"
sys.path[:0] = [str(root / "media"), str(root / "mail")]
from skill_analyze import ModelTransport
from worker import draft


if __name__ == "__main__":
    settings = Path(sys.argv[1])
    config = json.loads(settings.read_text())
    assert draft({"settings": settings, "letter": {}}) == {"draft": "{}"}
    analyzer = ModelTransport(config)
    req = Request(analyzer.endpoint, method="POST", data=b'{"input":"fixture","model":"skill-default"}')
    req.timeout = 10
    with analyzer.http_open(req) as reply:
        assert reply.status == 200
