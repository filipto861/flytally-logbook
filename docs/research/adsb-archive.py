"""Reproduce the fixed 2026 archive sample in memory with Python 3.12."""

import datetime as dt
import gzip
import hashlib
import io
import json
import re
import tarfile
import urllib.request


TAG = "v2026.12.28-planes-readsb-staging-0"
PART = f"https://github.com/adsblol/globe_history_2026/releases/download/{TAG}/{TAG}.tar.aa"
LIST = "https://raw.githubusercontent.com/adsblol/globe_history_2026/main/RELEASES.md"


def read_range(start, length):
    end = start + length - 1
    request = urllib.request.Request(PART, headers={"Range": f"bytes={start}-{end}"})
    with urllib.request.urlopen(request, timeout=30) as response:
        expected = f"bytes {start}-{end}/"
        if response.status != 206 or not response.headers.get("Content-Range", "").startswith(expected):
            raise ValueError("Range not honored, stopping before reading body")
        data = response.read(length + 1)
        if len(data) != length:
            raise ValueError("Unexpected response length")
        return data


def decode(data):
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as stream:
        payload = stream.read(8 * 1024 * 1024 + 1)
    if len(payload) > 8 * 1024 * 1024:
        raise ValueError("Trace exceeds sample limit")
    return json.loads(payload)


def sample():
    prefix = read_range(0, 4 * 1024 * 1024)
    print("Prefix SHA-256", hashlib.sha256(prefix).hexdigest())
    complete = 0
    valid = []
    with tarfile.open(fileobj=io.BytesIO(prefix), mode="r:") as archive:
        for item in archive:
            start = item.offset_data
            if start + item.size > len(prefix):
                break
            if not item.isfile() or "trace_full_" not in item.name:
                continue
            trace = decode(prefix[start:start + item.size])
            complete += 1
            if re.fullmatch("[0-9a-f]{6}", trace.get("icao", "")):
                valid.append(item)
    if not valid:
        raise ValueError("No matching records")
    item = valid[len(valid) // 2]
    start = item.offset_data
    single = read_range(start, item.size)
    if single != prefix[start:start + item.size] or not item.name.endswith("trace_full_" + decode(single)["icao"] + ".json"):
        raise ValueError("Selected record does not match the archive")
    print(dict(decoded=complete, six_hex=len(valid), offset=start, bytes=len(single)))


def volumes():
    with urllib.request.urlopen(LIST, timeout=30) as response:
        text = response.read(2 * 1024 * 1024).decode()
    sizes = {dt.date.fromisoformat(d): int(size) for d, size in re.findall(
        r"^- (2026-\d\d-\d\d).*?prod-0 \((\d+) MiB\)", text, re.MULTILINE)}
    for first, last in [("2026-11-29", "2026-12-28"), ("2026-07-01", "2026-07-31"), ("2026-01-01", "2026-12-28")]:
        begin, end = map(dt.date.fromisoformat, (first, last))
        days = [begin + dt.timedelta(days=i) for i in range((end-begin).days+1)]
        observed = [sizes[day] for day in days if day in sizes]
        print(first, last, dict(days=len(observed), totalMiB=sum(observed),
              missing=[d.isoformat() for d in days if d not in sizes]))


if __name__ == "__main__":
    volumes()
    sample()
