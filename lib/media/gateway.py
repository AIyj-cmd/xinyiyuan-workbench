"""OpenAI transport shared by the creative agents and the settings connection test."""
import ipaddress
import json
import os
import sys
from urllib.parse import urlsplit

import requests


class GatewayError(ValueError):
    pass


def is_loopback(host):
    if host.rstrip(".").lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def desktop_proxies(url):
    try:
        from gi.repository import Gio, GLib, GObject
    except ImportError:
        raise GatewayError("无法读取系统代理，请在 API 设置中填写浏览器使用的代理地址。") from None

    try:
        resolver = Gio.ProxyResolver.get_default()
        # Background agents may lack the desktop session variables that select GNOME's resolver.
        if not os.environ.get("XDG_CURRENT_DESKTOP"):
            extensions = Gio.IOExtensionPoint.lookup(Gio.PROXY_RESOLVER_EXTENSION_POINT_NAME)
            gnome = extensions.get_extension_by_name("gnome") if extensions else None
            if gnome:
                resolver = GObject.new(gnome.get_type())
        return resolver.lookup(url, None)
    except GLib.Error:
        raise GatewayError("无法读取系统代理，请检查桌面代理或在 API 设置中填写代理地址。") from None


def gateway_proxy(url, override=""):
    if is_loopback(urlsplit(url).hostname or ""):
        return None
    candidates = [override] if override else desktop_proxies(url)
    for candidate in candidates:
        parsed = urlsplit(candidate)
        if parsed.scheme in ("http", "https") and parsed.hostname:
            return candidate
    raise GatewayError("网关需要代理。请开启 Chrome 使用的系统代理，或在 API 设置中填写 HTTP(S) 代理地址。")


def request(method, url, proxy, *, timeout=(20, 480), **kwargs):
    try:
        with requests.Session() as session:
            session.trust_env = False
            if proxy:
                session.proxies = {"http": proxy, "https": proxy}
            return session.request(method, url, timeout=timeout, allow_redirects=False, **kwargs)
    except requests.exceptions.SSLError:
        raise GatewayError("网关 TLS 证书验证失败，请检查 API 地址和代理设置。") from None
    except requests.RequestException:
        message = "无法通过代理连接 API，请检查代理服务和网关地址。" if proxy else "无法连接本机 API，请检查网关地址和服务。"
        raise GatewayError(message) from None


def probe(base_url, override=""):
    url = base_url.rstrip("/") + "/models"
    proxy = gateway_proxy(url, override)
    if proxy:
        parsed = urlsplit(proxy)
        host = f"[{parsed.hostname}]" if ":" in parsed.hostname else parsed.hostname
        address = host if not parsed.port else f"{host}:{parsed.port}"
        route = ("指定代理 " if override else "系统代理 ") + parsed.scheme + "://" + address
    else:
        route = "本机直连"
    # A models request without a key checks the route without generating or sending user content.
    with request("GET", url, proxy, timeout=(5, 7), stream=True) as response:
        return {"route": route, "status": response.status_code}


if __name__ == "__main__":
    try:
        result = probe(*sys.argv[1:])
    except GatewayError as error:
        result = {"error": str(error)}
    print(json.dumps(result, ensure_ascii=False))
