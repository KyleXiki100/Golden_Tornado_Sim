#!/usr/bin/env python3
"""Small interactive client for the Golden Tornado TCP NDJSON feed."""

from __future__ import annotations

import argparse
import json
import socket
import threading


def receive(sock: socket.socket) -> None:
    buffer = b""
    while True:
        chunk = sock.recv(4096)
        if not chunk:
            print("Server closed the connection.")
            return
        buffer += chunk
        while b"\n" in buffer:
            line, buffer = buffer.split(b"\n", 1)
            if line.strip():
                try:
                    print(json.dumps(json.loads(line), indent=2))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    print(line.decode("utf-8", errors="replace"))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("host", nargs="?", default="127.0.0.1")
    parser.add_argument("port", nargs="?", type=int, default=9999)
    parser.add_argument(
        "--spin",
        metavar="SEGMENT",
        help="send one spin command after connecting (for example WIND)",
    )
    args = parser.parse_args()

    with socket.create_connection((args.host, args.port), timeout=5) as sock:
        sock.settimeout(None)
        print(f"Connected to {args.host}:{args.port}. Enter one JSON command per line; Ctrl+C exits.")
        receiver = threading.Thread(target=receive, args=(sock,), daemon=True)
        receiver.start()

        if args.spin:
            command = {"cmd": "spin", "forced_segment": args.spin}
            sock.sendall((json.dumps(command) + "\n").encode("utf-8"))

        try:
            while receiver.is_alive():
                line = input()
                if line.strip():
                    json.loads(line)  # validate before sending
                    sock.sendall((line.rstrip("\n") + "\n").encode("utf-8"))
        except (EOFError, KeyboardInterrupt):
            pass


if __name__ == "__main__":
    main()
