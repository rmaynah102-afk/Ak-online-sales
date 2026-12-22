#!/usr/bin/env python3
"""Extract and validate the SHA-1 certificate fingerprint emitted by apksigner."""

from __future__ import annotations

import re
import sys


_SHA1_LINE = re.compile(
    r"^\\s*(?:(?:V\\d+(?:\\.\\d+)?\\s+)?Signer(?:\\s+#\\d+)?(?::)?\\s+)?"
    r"certificate\\s+SHA-1\\s+digest:\\s*([0-9a-fA-F:]+)\\s*$",
    re.IGNORECASE | re.MULTILINE,
)


def extract_sha1(output: str) -> str:
    """Return one normalized 40-hex SHA-1 fingerprint or raise ValueError."""
    matches = _SHA1_LINE.findall(output)
    if not matches:
        raise ValueError("apksigner output does not contain a SHA-1 certificate digest")

    normalized = []
    for value in matches:
        compact = value.replace(":", "").strip().upper()
        if not re.fullmatch(r"[0-9A-F]{40}", compact):
            raise ValueError("apksigner returned a malformed SHA-1 certificate digest")
        normalized.append(compact)

    if len(set(normalized)) != 1:
        raise ValueError("APK has multiple different signer SHA-1 fingerprints")
    return normalized[0]


def main() -> int:
    try:
        print(extract_sha1(sys.stdin.read()))
        return 0
    except ValueError as error:
        print(f"ERROR: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
