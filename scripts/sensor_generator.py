#!/usr/bin/env python3
"""
Fake concrete-truck sensor data generator.

Lab 2:  python3 scripts/sensor_generator.py kinesis --stream cclab-sensor-readings --count 500
Lab 3:  python3 scripts/sensor_generator.py eventbridge --bus cclab-bus --count 50 --bad-ratio 0.2
Offline: python3 scripts/sensor_generator.py print --count 5

Needs: pip install boto3 (not needed for 'print')
"""
import argparse
import json
import random
import time
import uuid
from datetime import datetime, timezone

TRUCKS = [f"TRK-{n:03d}" for n in range(1, 11)]
SITES = ["SITE-LDN-01", "SITE-LDN-02", "SITE-MAN-01", "SITE-BHM-01"]


def reading() -> dict:
    """A realistic-ish reading. Concrete is usually delivered at 5-30 C, slump 50-180 mm."""
    return {
        "readingId": str(uuid.uuid4()),
        "truckId": random.choice(TRUCKS),
        "timestamp": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "temperatureC": round(random.gauss(18, 4), 1),
        "slumpMm": round(random.gauss(110, 25), 0),
        "drumRpm": round(random.uniform(2, 14), 1),
        "siteId": random.choice(SITES),
    }


def bad_reading() -> dict:
    """Deliberately breaks the v1 schema in one of a few ways."""
    r = reading()
    breakage = random.choice(["drop_required", "wrong_type", "extra_field"])
    if breakage == "drop_required":
        r.pop("slumpMm")
    elif breakage == "wrong_type":
        r["temperatureC"] = "warm"
    else:
        r["moistureLevel"] = 0.4  # not in schema v1
    return r


def send_kinesis(stream: str, count: int) -> None:
    import boto3
    kinesis = boto3.client("kinesis")
    batch = []
    for i in range(count):
        r = reading()
        batch.append({"Data": json.dumps(r).encode(), "PartitionKey": r["truckId"]})
        if len(batch) == 100 or i == count - 1:
            resp = kinesis.put_records(StreamName=stream, Records=batch)
            print(f"sent {len(batch)} records, failed={resp['FailedRecordCount']}")
            batch = []
            time.sleep(0.2)


def send_eventbridge(bus: str, count: int, bad_ratio: float) -> None:
    import boto3
    eb = boto3.client("events")
    good = bad = 0
    for _ in range(count):
        is_bad = random.random() < bad_ratio
        detail = bad_reading() if is_bad else reading()
        bad += is_bad
        good += not is_bad
        eb.put_events(Entries=[{
            "EventBusName": bus,
            "Source": "cclab.sensor",
            "DetailType": "SensorReading",
            "Detail": json.dumps(detail),
        }])
    print(f"sent {good} valid + {bad} invalid events -> check the cclab-invalid-events queue")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("target", choices=["kinesis", "eventbridge", "print"])
    p.add_argument("--stream", default="cclab-sensor-readings")
    p.add_argument("--bus", default="cclab-bus")
    p.add_argument("--count", type=int, default=100)
    p.add_argument("--bad-ratio", type=float, default=0.0)
    a = p.parse_args()

    if a.target == "kinesis":
        send_kinesis(a.stream, a.count)
    elif a.target == "eventbridge":
        send_eventbridge(a.bus, a.count, a.bad_ratio)
    else:
        for _ in range(a.count):
            print(json.dumps(bad_reading() if random.random() < a.bad_ratio else reading()))


if __name__ == "__main__":
    main()
