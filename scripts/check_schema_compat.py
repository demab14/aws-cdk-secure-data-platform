#!/usr/bin/env python3
"""
Blocks BREAKING schema changes in CI.

Usage: python3 scripts/check_schema_compat.py OLD.json NEW.json
Exit code 1 if NEW would break existing consumers or producers of OLD.

Rules (backward + forward compatible = "safe to deploy in any order"):
  BREAKING  - removing a field
  BREAKING  - changing a field's type
  BREAKING  - adding a NEW required field (old producers don't send it)
  BREAKING  - making an optional field required
  OK        - adding a new OPTIONAL field
  OK        - making a required field optional

Anything breaking needs a new version (sensor-reading.v2.json) and a migration plan.
"""
import json
import sys


def check(old: dict, new: dict) -> list[str]:
    errors = []
    old_props, new_props = old.get("properties", {}), new.get("properties", {})
    old_req, new_req = set(old.get("required", [])), set(new.get("required", []))

    for name, spec in old_props.items():
        if name not in new_props:
            errors.append(f"field removed: '{name}'")
        elif spec.get("type") != new_props[name].get("type"):
            errors.append(f"type changed for '{name}': {spec.get('type')} -> {new_props[name].get('type')}")

    for name in new_req - old_req:
        if name in old_props:
            errors.append(f"optional field made required: '{name}'")
        else:
            errors.append(f"new required field: '{name}' (add it as optional instead)")
    return errors


def main() -> None:
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    old, new = (json.load(open(p)) for p in sys.argv[1:3])
    errors = check(old, new)
    if errors:
        print("BREAKING schema change detected:")
        for e in errors:
            print(f"  - {e}")
        print("Create a new schema version instead of editing this one.")
        sys.exit(1)
    print("Schema change is backward compatible.")


if __name__ == "__main__":
    main()
