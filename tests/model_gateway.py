"""Exercise production model calls through a loopback-only HTTPS tunnel fixture."""
import os
from pathlib import Path
import ssl
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

os.environ.update(GSETTINGS_BACKEND="memory", XDG_CURRENT_DESKTOP="", NO_PROXY="*", HTTPS_PROXY="http://127.0.0.1:1")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib/media"))

from gi.repository import Gio
from gateway import GatewayError, gateway_proxy, probe


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass


class Gateway(Handler):
    def do_GET(self):
        self.server.gets.append((self.path, self.headers.get("Authorization")))
        self.send_response(401)
        self.end_headers()

class Proxy(Handler):
    def do_CONNECT(self):
        self.server.tunnels.append((self.path, self.headers.get("Authorization")))
        self.send_response(200)
        self.end_headers()
        self.wfile.flush()
        with self.server.tls.wrap_socket(self.connection, server_side=True) as target:
            Gateway(target, self.client_address, self.server)


def check(folder, server):
    address = f"http://127.0.0.1:{server.server_port}"
    url = "https://studio.invalid/v1"
    desktop = Gio.Settings.new("org.gnome.system.proxy")
    http = Gio.Settings.new("org.gnome.system.proxy.http")
    http.set_string("host", "127.0.0.1")
    http.set_int("port", server.server_port)
    desktop.set_boolean("use-same-proxy", True)
    desktop.set_string("mode", "manual")
    assert gateway_proxy(url) == address

    cert, key = folder / "ca.pem", folder / "key.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=studio.invalid", "-addext", "subjectAltName=DNS:studio.invalid",
                    "-keyout", str(key), "-out", str(cert)], check=True, capture_output=True)
    server.tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.tls.load_cert_chain(cert, key)
    server.tunnels, server.gets = [], []
    with patch("requests.adapters.DEFAULT_CA_BUNDLE_PATH", str(cert)):
        assert probe(url) == {"route": "系统代理 " + address, "status": 401}
    assert server.gets == [("/v1/models", None)]
    assert server.tunnels == [("studio.invalid:443", None)]
    desktop.set_string("mode", "none")
    assert gateway_proxy(url, address) == address
    assert gateway_proxy("https://[::1]/v1", address) is None
    try:
        gateway_proxy(url)
    except GatewayError:
        pass
    else:
        raise AssertionError("An external API must not fall back to a direct connection")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1", 0), Proxy) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            check(Path(tmp), server)
        finally:
            server.shutdown()
            thread.join()
