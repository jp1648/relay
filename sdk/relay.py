"""Reserve stdout for Relay protocol frames. Write diagnostics to stderr."""

import json
import sys


def run(handler):
    sequence = 0
    pending = False
    finished = False

    def read():
        line = sys.stdin.readline()
        if not line:
            raise EOFError("Relay input closed unexpectedly")
        return json.loads(line)

    def send(message):
        print(json.dumps(message, allow_nan=False, separators=(",", ":")), flush=True)

    def call_tool(name, args=None):
        nonlocal sequence, pending
        if finished or pending:
            raise RuntimeError("Complete each Relay tool call before continuing")
        if args is None:
            args = {}
        if not isinstance(name, str) or not name or not isinstance(args, dict):
            raise TypeError("Invalid Relay tool arguments")
        pending = True
        try:
            sequence += 1
            send({"type": "tool", "id": sequence, "name": name, "args": args})
            reply = read()
            if (not isinstance(reply, dict) or type(reply.get("id")) is not int
                    or reply["id"] != sequence or reply.get("ok") is not True
                    or "result" not in reply):
                raise RuntimeError("Relay tool call failed or received an invalid reply")
            return reply["result"]
        finally:
            pending = False

    try:
        output = handler(read(), call_tool)
        if pending or not isinstance(output, dict):
            raise TypeError("Return an output object after completing all tool calls")
        send({"type": "result", "output": output})
    finally:
        finished = True
        sys.stdin.close()
