"""Persistent newline-delimited JSON transport for the simulator."""

from __future__ import annotations

import json
import socket
import threading
from typing import Callable


class TcpJsonServer:
    def __init__(
        self,
        host: str,
        port: int,
        message_handler: Callable[[dict], dict | None],
        state_provider: Callable[[], dict],
        clients_changed: Callable[[], None] | None = None,
    ) -> None:
        self.host = host
        self.port = port
        self.enabled = True
        self.last_error: str | None = None
        self._message_handler = message_handler
        self._state_provider = state_provider
        self._clients_changed = clients_changed
        self._lock = threading.Lock()
        self._clients: set[socket.socket] = set()
        self._server: socket.socket | None = None
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    @property
    def client_count(self) -> int:
        with self._lock:
            return len(self._clients)

    def status(self) -> dict:
        return {
            "bind_host": self.host,
            "port": self.port,
            "enabled": self.enabled,
            "running": self._server is not None,
            "clients": self.client_count,
            "framing": "newline-delimited JSON (NDJSON)",
            "last_error": self.last_error,
        }

    def start(self) -> None:
        if not self.enabled or (self._thread and self._thread.is_alive()):
            return
        self._stop.clear()
        self.last_error = None
        self._thread = threading.Thread(target=self._serve, daemon=True, name="gt-tcp")
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        thread = self._thread
        self._thread = None
        server = self._server
        self._server = None
        if server is not None:
            try:
                server.close()
            except OSError:
                pass
        with self._lock:
            clients = list(self._clients)
            self._clients.clear()
        for client in clients:
            try:
                client.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                client.close()
            except OSError:
                pass
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=1.25)
        self._notify_clients_changed()

    def reconfigure(self, host: str, port: int, enabled: bool) -> None:
        self.stop()
        self.host = host
        self.port = port
        self.enabled = enabled
        if enabled:
            self.start()

    def broadcast(self, payload: dict) -> None:
        if not self.enabled:
            return
        packet = self._encode(payload)
        with self._lock:
            clients = list(self._clients)
        dead: list[socket.socket] = []
        for client in clients:
            try:
                client.sendall(packet)
            except OSError:
                dead.append(client)
        if dead:
            self._discard(dead)

    @staticmethod
    def _encode(payload: dict) -> bytes:
        return (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")

    def _serve(self) -> None:
        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            server.bind((self.host, self.port))
            server.listen(12)
            server.settimeout(1.0)
            self._server = server
            while not self._stop.is_set():
                try:
                    client, _address = server.accept()
                except socket.timeout:
                    continue
                except OSError:
                    break
                client.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                client.settimeout(1.0)
                with self._lock:
                    self._clients.add(client)
                self._notify_clients_changed()
                threading.Thread(
                    target=self._client_loop,
                    args=(client,),
                    daemon=True,
                    name="gt-tcp-client",
                ).start()
        except OSError as exc:
            self.last_error = str(exc)
            self._notify_clients_changed()
        finally:
            if self._server is server:
                self._server = None
            try:
                server.close()
            except OSError:
                pass

    def _client_loop(self, client: socket.socket) -> None:
        try:
            client.sendall(self._encode(self._state_provider()))
            buffer = b""
            while not self._stop.is_set():
                try:
                    chunk = client.recv(4096)
                except socket.timeout:
                    continue
                if not chunk:
                    break
                buffer += chunk
                if len(buffer) > 65536:
                    client.sendall(self._encode({"MessageType": "Error", "Error": "message too large"}))
                    break
                while b"\n" in buffer:
                    line, buffer = buffer.split(b"\n", 1)
                    if not line.strip():
                        continue
                    try:
                        message = json.loads(line.decode("utf-8"))
                        if not isinstance(message, dict):
                            raise ValueError("JSON command must be an object")
                        response = self._message_handler(message)
                    except (UnicodeDecodeError, ValueError, json.JSONDecodeError) as exc:
                        response = {"MessageType": "Error", "Error": str(exc)}
                    except Exception as exc:  # keep a malformed command from killing the feed
                        response = {"MessageType": "Error", "Error": str(exc)}
                    if response is not None:
                        client.sendall(self._encode(response))
        except OSError:
            pass
        finally:
            self._discard([client])

    def _discard(self, clients: list[socket.socket]) -> None:
        changed = False
        with self._lock:
            for client in clients:
                if client in self._clients:
                    self._clients.remove(client)
                    changed = True
                try:
                    client.close()
                except OSError:
                    pass
        if changed:
            self._notify_clients_changed()

    def _notify_clients_changed(self) -> None:
        if self._clients_changed is not None:
            try:
                self._clients_changed()
            except Exception:
                pass
