"""Run the installed DeepSeek report analyzer with the workspace's OpenAI transport."""
from email.message import Message
from io import BytesIO
import json
import os
from pathlib import Path
import runpy
import sys
from urllib import request as urllib_request
from urllib.error import HTTPError, URLError
from urllib.response import addinfourl

from gateway import GatewayError, gateway_proxy, request
from model_options import text_model_options

ANALYZER = Path.home() / ".codex/skills/yao-deepseek-crawler/scripts/analyze_deepseek_results.py"


class ModelTransport(urllib_request.BaseHandler):
    """Adapt the Skill's urlopen call to the same proxy and privacy settings as the Agent."""
    def __init__(self, config):
        self.endpoint = config["baseUrl"].rstrip("/") + "/responses"
        self.proxy = gateway_proxy(self.endpoint, config.get("proxyUrl", ""))
        self.token = config["apiKey"]
        self.model_options = text_model_options(config)

    def http_open(self, req):
        if req.full_url != self.endpoint or req.get_method() != "POST":
            raise URLError("工作台语义复核仅支持当前模型网关。")
        payload = json.loads(req.data)
        payload.update(self.model_options)
        payload["store"] = False
        headers = {"Authorization": "Bearer " + self.token}
        with request("POST", self.endpoint, self.proxy, json=payload, headers=headers,
                     timeout=(12, min(req.timeout, 95))) as reply:
            if not reply.ok or reply.is_redirect:
                # The analyzer includes HTTP error bodies in its reports. Keep gateway diagnostics private.
                raise HTTPError(self.endpoint, reply.status_code, "OpenAI 请求未完成", Message(), BytesIO(b""))
            info = Message()
            info["Content-Type"] = "application/json"
            return addinfourl(BytesIO(reply.content), info, self.endpoint, reply.status_code)

    https_open = http_open


def analyze(settings_file, script, args):
    approved = ANALYZER.resolve(strict=True)
    if Path(script).resolve(strict=True) != approved:
        raise ValueError("只能为本机已安装的 DeepSeek Skill 报告分析器使用模型设置。")
    config = json.loads(Path(settings_file).read_text(encoding="utf-8"))
    if not all(isinstance(config.get(k), str) and config[k] for k in ("apiKey", "baseUrl", "textModel")):
        raise ValueError("请检查工作台的 OpenAI API 设置。")
    # This process only runs the approved reporting code. Browser/preflight subprocesses never receive these values.
    os.environ.update(OPENAI_API_KEY=config["apiKey"], OPENAI_BASE_URL=config["baseUrl"],
                      OPENAI_MODEL=config["textModel"], YAO_GEO_SEMANTIC_MODEL=config["textModel"])
    opener = urllib_request.OpenerDirector()
    opener.add_handler(ModelTransport(config))
    urllib_request.install_opener(opener)
    sys.argv = [str(approved), *args]
    runpy.run_path(str(approved), run_name="__main__")


if __name__ == "__main__":
    try:
        analyze(sys.argv[1], sys.argv[2], sys.argv[3:])
    except (GatewayError, ValueError, OSError, KeyError) as exc:
        # Do not forward the analyzer or gateway's raw messages to logs.
        print("DeepSeek 报告分析未完成，请检查本机 Skill 与工作台 OpenAI 设置。", file=sys.stderr)
        sys.exit(1)
