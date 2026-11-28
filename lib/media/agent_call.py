"""Dispatch a delegated local tool using the workspace's private OpenAI configuration."""
import json
from pathlib import Path
import sys

from gateway import GatewayError, gateway_proxy, request
from model_options import text_model_options


def choose(config, spec):
    if not config.get("apiKey"):
        raise GatewayError("请先在「平台与 Skill → 通用 API 设置」保存工作台的 OpenAI API Key。")
    url = config["baseUrl"].rstrip("/") + "/responses"
    name = spec["tool"]
    instructions = ("你是新亦源工作台的 " + spec["agent"] + "。遵守这个角色的规范。"
                    "当前委托已由工作台选定，使用提供的函数执行。函数会从本机取得已保存的任务和权限范围。\n"
                    + spec["instructions"])
    payload = {**text_model_options(config), "store": False, "instructions": instructions,
               "input": json.dumps(spec["task"], ensure_ascii=False),
               "tools": [{"type": "function", "name": name, "description": spec["description"], "strict": True,
                          "parameters": {"type": "object", "properties": {}, "required": [], "additionalProperties": False}}],
               "tool_choice": {"type": "function", "name": name}, "parallel_tool_calls": False}
    proxy = gateway_proxy(url, config.get("proxyUrl", ""))
    with request("POST", url, proxy, json=payload, headers={"Authorization": "Bearer " + config["apiKey"]},
                 timeout=(12, 90)) as response:
        if not 200 <= response.status_code < 300:
            descriptions = {400: "请检查文本模型是否支持 Responses 工具调用", 401: "请检查 API Key",
                            403: "请检查模型权限", 404: "请检查网关地址、文本模型和 Responses 接口",
                            429: "请检查额度或稍后重试"}
            raise GatewayError(f"OpenAI API 返回 HTTP {response.status_code}，{descriptions.get(response.status_code, '请检查网关后重试')}。")
        result = response.json()
    calls = [item for item in result.get("output", []) if item.get("type") == "function_call"]
    if (result.get("error") or result.get("status", "completed") != "completed" or len(calls) != 1
            or calls[0].get("name") != name
            or calls[0].get("status", "completed") != "completed"):
        raise GatewayError("OpenAI 未返回本任务对应的工具调用，请检查网关与模型设置。")
    try:
        empty = json.loads(calls[0]["arguments"]) == {}
    except (KeyError, TypeError, ValueError):
        empty = False
    if not empty:
        raise GatewayError("OpenAI 工具调用的参数与本次委托不一致。")
    return {"tool": name}


if __name__ == "__main__":
    try:
        path = Path(sys.argv[1])
        config = json.loads(path.read_text()) if path.is_file() else {}
        result = choose(config, json.load(sys.stdin))
    except GatewayError as error:
        result = {"error": str(error)}
    except (OSError, TypeError, KeyError, AttributeError, ValueError):
        result = {"error": "无法读取 OpenAI 设置或网关响应，请检查工作台 API 设置。"}
    print(json.dumps(result, ensure_ascii=False))
