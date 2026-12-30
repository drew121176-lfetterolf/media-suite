#!/usr/bin/env python3
"""Optional bridge to Metron-Project Python tools (mokkari, darkseid, grayven) when installed in the container."""
import json, sys

def check_tools():
    status = {}
    for mod in ("mokkari", "darkseid", "grayven"):
        try:
            __import__(mod)
            status[mod] = True
        except Exception:
            status[mod] = False
    return status

if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "status"
    if cmd == "status":
        print(json.dumps(check_tools()))
    else:
        print(json.dumps({"error": "unknown command"}))
