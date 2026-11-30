#!/usr/bin/env python3
"""External guard for the file_rendition_requests relabel (pg-migrate-3's limits).

Every 30 s: PS replica lag (planetscale_postgres_replica_lag_seconds, per node),
PS primary CPU (pods_cpu_util, postgres container), WAL archiver lag bytes, and the
Mention edge target group's p95 for the last complete minute. Prints one line per
check. It fails closed: a limit it cannot read counts as a trip. If TASK is given and
anything trips, it stops that ECS task and returns only once ECS reports it STOPPED
(each batch commits on its own, so a stop leaves nothing half-done). The service
token is re-read from SSM on every scrape-URL discovery and never printed or cached.

Usage: guard.py [--once] [TASK_ID]
"""
import json, re, subprocess, sys, time, urllib.parse, urllib.request
from datetime import datetime, timedelta, timezone

LAG_MAX_S, CPU_MAX, P95_MAX_MS = 5.0, 60.0, 230.0
ARCHIVER_GROWTH_MAX = 256 * 1024 * 1024  # bytes above the first reading
UA = {"User-Agent": "oxy-relabel-guard"}
LINE = re.compile(r'^(\w+)\{([^}]*)\}\s+(\S+)')
AWS = ["aws", "--profile", "oxy", "--region", "us-west-2"]

def ssm(name, dec=False):
    cmd = AWS + ["ssm", "get-parameter", "--name", name, "--query", "Parameter.Value", "--output", "text"]
    if dec: cmd.append("--with-decryption")
    return subprocess.run(cmd, capture_output=True, text=True, check=True).stdout.strip()

def scrape_url():
    tid, tok = ssm("/oxy/planetscale/service_token_id"), ssm("/oxy/planetscale/service_token", True)
    req = urllib.request.Request("https://api.planetscale.com/v1/organizations/oxy/metrics",
                                 headers={"Authorization": f"{tid}:{tok}", "Accept": "application/json", **UA})
    t = json.loads(urllib.request.urlopen(req, timeout=20).read())[0]
    l = t["labels"]
    q = urllib.parse.urlencode({k[len("__param_"):]: v for k, v in l.items() if k.startswith("__param_")})
    return f'{l["__scheme__"]}://{t["targets"][0]}{l["__metrics_path__"]}?{q}', int(l.get("__param_exp", "0"))

def ps_metrics(url):
    body = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=20).read().decode()
    lag, cpu, arch = {}, None, 0.0
    for line in body.splitlines():
        m = LINE.match(line)
        if not m: continue
        name, labels, value = m.groups()
        lab = dict(re.findall(r'(\w+)="([^"]*)"', labels))
        node = f'{lab.get("planetscale_role","?")}@{lab.get("planetscale_cell","?").replace("aws_uswest","")}'
        if name == "planetscale_postgres_replica_lag_seconds":
            lag[node] = max(lag.get(node, 0.0), float(value))
        elif name == "planetscale_postgres_wal_archiver_lag_bytes":
            arch = max(arch, float(value))
        elif name == "planetscale_pods_cpu_util_percentages" and lab.get("planetscale_container") == "postgres" and lab.get("planetscale_role") == "primary":
            cpu = float(value)
    return lag, cpu, arch

def mention_p95_ms():
    lb = "app/oxy-edge/9292544f550bcd14"; tg = "targetgroup/oxy-mention-edge/2c2e8faf97e1da34"
    end = datetime.now(timezone.utc).replace(second=0, microsecond=0); start = end - timedelta(minutes=2)
    out = json.loads(subprocess.run(AWS + ["cloudwatch", "get-metric-statistics", "--namespace", "AWS/ApplicationELB",
        "--metric-name", "TargetResponseTime", "--dimensions", f"Name=LoadBalancer,Value={lb}", f"Name=TargetGroup,Value={tg}",
        "--start-time", start.isoformat(), "--end-time", end.isoformat(), "--period", "60", "--extended-statistics", "p95",
        "--output", "json"], capture_output=True, text=True, check=True).stdout)
    pts = sorted(out["Datapoints"], key=lambda p: p["Timestamp"])
    return pts[-1]["ExtendedStatistics"]["p95"] * 1000 if pts else None

def task_status(task):
    out = subprocess.run(AWS + ["ecs", "describe-tasks", "--cluster", "oxy-cluster", "--tasks", task,
                                "--query", "tasks[0].[lastStatus,desiredStatus]", "--output", "text"],
                         capture_output=True, text=True)
    if out.returncode != 0:
        return None, None
    parts = out.stdout.split()
    return (parts + [None, None])[:2]

def stop(task, why):
    """Stop the task and do not return until ECS reports it STOPPED. A refused or
    failed stop-task is retried (and reported), never logged as a success."""
    for attempt in range(1, 61):
        last, desired = task_status(task)
        if last == "STOPPED":
            print(f"{datetime.now(timezone.utc):%H:%M:%S} task {task} is STOPPED ({why})", flush=True)
            return True
        if desired != "STOPPED":
            r = subprocess.run(AWS + ["ecs", "stop-task", "--cluster", "oxy-cluster", "--task", task,
                                      "--reason", f"relabel guard: {why}"[:255]], capture_output=True, text=True)
            if r.returncode != 0:
                print(f"{datetime.now(timezone.utc):%H:%M:%S} STOP REFUSED (attempt {attempt}): "
                      f"{r.stderr.strip().splitlines()[-1] if r.stderr.strip() else r.returncode}", flush=True)
        time.sleep(10)
    print(f"{datetime.now(timezone.utc):%H:%M:%S} TASK {task} NOT STOPPED after 10 min: stop it by hand", flush=True)
    return False

def main():
    once = "--once" in sys.argv
    args = [a for a in sys.argv[1:] if a != "--once"]
    task = args[0] if args else None
    url = exp = None; arch0 = None; failures = 0
    while True:
        bad = []
        try:
            if url is None or (exp and time.time() > exp - 600): url, exp = scrape_url()
            lag, cpu, arch = ps_metrics(url); p95 = mention_p95_ms()
            arch0 = arch if arch0 is None else arch0
            # Fail closed: a limit that cannot be read is a trip, not a pass.
            if not lag: bad.append("replica lag unreadable")
            elif max(lag.values()) > LAG_MAX_S: bad.append(f"replica lag {max(lag.values()):.1f}s")
            if cpu is None: bad.append("primary cpu unreadable")
            elif cpu > CPU_MAX: bad.append(f"primary cpu {cpu:.0f}%")
            if p95 is None: bad.append("mention p95 unreadable")
            elif p95 > P95_MAX_MS: bad.append(f"mention p95 {p95:.0f}ms")
            if arch - arch0 > ARCHIVER_GROWTH_MAX: bad.append(f"archiver lag +{(arch-arch0)/2**20:.0f}MiB")
            failures = 0
            lags = " ".join(f"{k}={v:.2f}s" for k, v in sorted(lag.items())) or "lag=?"
            print(f"{datetime.now(timezone.utc):%H:%M:%S} {lags} cpu={cpu if cpu is None else round(cpu)}% "
                  f"p95={p95 if p95 is None else round(p95)}ms archiver={arch/2**20:.1f}MiB {'TRIP ' + ', '.join(bad) if bad else 'ok'}", flush=True)
        except Exception as e:
            url = None; failures += 1
            print(f"{datetime.now(timezone.utc):%H:%M:%S} guard error {type(e).__name__} ({failures})", flush=True)
            # One failed read is retried; a second in a row (or any in --once) is a trip.
            if once or failures >= 2: bad.append(f"guard cannot read its limits ({type(e).__name__})")
        if bad and task:
            return 2 if stop(task, ", ".join(bad)) else 3
        if once: return 1 if bad else 0
        time.sleep(30)

sys.exit(main())
