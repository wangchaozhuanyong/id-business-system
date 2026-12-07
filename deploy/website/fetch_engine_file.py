"""Fetch one engine file from the running native container in base64 chunks (read-only)."""
import base64
import json
import subprocess
import sys
import time

INSTANCE = "i-0838cebf64f0e2a89"
CONTAINER = "id-business-independent-recharge-native"
DEFAULT_PATH = "/candidate/.runtime/codexdaichong/server.js"
CHUNK = 15000
MAX_BYTES = 4 * 1024 * 1024


def aws(*args, timeout=60):
    return subprocess.run(["aws", *args], capture_output=True, text=True, timeout=timeout)


def run_chunk(path, start, count):
    script = (f"docker exec {CONTAINER} sh -c "
              f"'dd if={path} bs=1 skip={start} count={count} 2>/dev/null | base64 -w0'")
    sent = aws("ssm", "send-command", "--instance-ids", INSTANCE,
               "--document-name", "AWS-RunShellScript",
               "--comment", "fetch engine file chunk",
               "--parameters", json.dumps({"commands": [script]}),
               "--query", "Command.CommandId", "--output", "text")
    if sent.returncode:
        raise RuntimeError(sent.stderr.strip()[:200])
    command_id = sent.stdout.strip()
    for _ in range(30):
        time.sleep(3)
        polled = aws("ssm", "get-command-invocation", "--command-id", command_id,
                     "--instance-id", INSTANCE,
                     "--query", "[Status,StandardOutputContent,StandardErrorContent]",
                     "--output", "json")
        if polled.returncode:
            continue
        status, stdout, stderr = json.loads(polled.stdout)
        if status in ("Pending", "InProgress", "Delayed"):
            continue
        if status != "Success":
            raise RuntimeError(f"chunk {start} failed: {stderr.strip()[:200]}")
        return "".join(stdout.split())
    raise RuntimeError(f"chunk {start} timed out")


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_PATH
    output = sys.argv[2] if len(sys.argv) > 2 else "engine-file.txt"
    pieces = []
    start = 0
    while start < MAX_BYTES:
        chunk = run_chunk(path, start, CHUNK)
        if not chunk:
            break
        pieces.append(chunk)
        start += CHUNK
        if len(chunk) < (CHUNK * 4 // 3) - 8:
            break
    raw = base64.b64decode("".join(pieces))
    with open(output, "wb") as handle:
        handle.write(raw)
    import hashlib
    digest = hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()
    print(f"bytes={len(raw)} blob={digest}")


if __name__ == "__main__":
    raise SystemExit(main())
