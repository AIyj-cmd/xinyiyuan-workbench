"""Read the configured gateway's model directory, without creating a response."""
import json
import sys

from gateway import GatewayError, gateway_proxy, request


def read_models(settings):
    url = settings["baseUrl"].rstrip("/") + "/models"
    proxy = gateway_proxy(url, settings["proxyUrl"])
    with request("GET", url, proxy, headers={"Authorization": "Bearer " + settings["apiKey"]},
                 timeout=(6, 12)) as response:
        if response.status_code != 200:
            raise GatewayError(f"网关返回 HTTP {response.status_code}，请检查已保存的 API 地址和密钥。")
        rows = response.json().get("data")
        if not isinstance(rows, list):
            raise ValueError("invalid model directory")
        models = []
        for row in rows:
            if isinstance(row, dict) and isinstance(row.get("id"), str):
                models.append({"id": row["id"], "efforts": row.get("supported_reasoning_levels") or
                               row.get("supported_reasoning_efforts") or []})
        return {"models": models}


if __name__ == "__main__":
    try:
        result = read_models(json.load(sys.stdin))
    except GatewayError as error:
        result = {"error": str(error)}
    except (ValueError, KeyError, TypeError, AttributeError):
        result = {"error": "网关未返回可读取的模型目录。"}
    print(json.dumps(result))
