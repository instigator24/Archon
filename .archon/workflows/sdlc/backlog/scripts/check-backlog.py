"""Validate the slice before anything is published, and render it for review.

Checked here, deterministically, on every ticket: shape, unique keys,
dependencies that point only backwards, the bound, the structural rule that the
first ticket depends on nothing, and the ticket contract the unattended loop
relies on: one `subsystem`, one to four `areas`, `acceptance` with a `check` for
every criterion, a `size` that is not `large`, and a body that is a contract but
not a document. A ticket that fails one of these is rejected, named in
`backlog-rejected.md`, and left out of what the publisher reads; a ticket that
depends on a rejected ticket is rejected with it. The slice itself fails only
when it cannot be repaired by dropping tickets: invalid JSON, more tickets
than the bound, a duplicate key, a dependency on a later or unknown ticket,
or no ticket left to publish.

Whether the tickets are good is the planner's judgment and the reader's; this
script only refuses a ticket no unattended lap should be given.
"""

import json
import os
import re
import sys
from pathlib import Path

SIZES = ("small_bounded", "risky", "large")
# An unattended backlog has nobody to split a large ticket while a lap waits on it.
UNATTENDED_SIZES = ("small_bounded", "risky")
KEY = re.compile(r"^[a-z0-9][a-z0-9-]{1,60}$")
# A body under this is not a contract; far over it is a document, which is two tickets.
BODY_MIN = 120
BODY_MAX = 6000
AREAS_MAX = 4


def fail(message: str) -> None:
    print(f"check-backlog: {message}", file=sys.stderr)
    sys.exit(1)


def text(value) -> bool:
    return isinstance(value, str) and bool(value.strip())


def string_list(value, name: str, problems: list[str], *, unique: bool = True) -> list[str]:
    if not isinstance(value, list) or not value:
        problems.append(f"{name} must be a non-empty array of strings")
        return []
    if any(not text(item) for item in value):
        problems.append(f"{name} must hold only non-empty strings")
        return []
    if unique and len(set(value)) != len(value):
        problems.append(f"{name} repeats a value")
    return [item.strip() for item in value]


def ticket_problems(ticket: dict, index: int) -> list[str]:
    """Why this ticket is not one an unattended lap should be given; empty when it is."""
    problems: list[str] = []
    for field in ("key", "title", "phase", "body"):
        if not text(ticket.get(field)):
            problems.append(f"needs a non-empty string '{field}'")
    key = ticket.get("key")
    if text(key):
        if not KEY.match(key.strip()):
            problems.append(f"key '{key}' must be a lowercase slug")
    subsystem = ticket.get("subsystem")
    if isinstance(subsystem, list):
        problems.append("'subsystem' must be one value, not a list")
    elif not text(subsystem):
        problems.append("needs one non-empty 'subsystem'")
    areas = ticket.get("areas")
    if not isinstance(areas, list) or not areas or any(not text(area) for area in areas):
        problems.append("'areas' must be a non-empty array of paths")
    else:
        if len(areas) > AREAS_MAX:
            problems.append(f"touches {len(areas)} areas; at most {AREAS_MAX}")
        if len(set(areas)) != len(areas):
            problems.append("'areas' repeats a path")
    size = ticket.get("size")
    if size not in SIZES:
        problems.append(f"size must be one of {', '.join(SIZES)}")
    elif size not in UNATTENDED_SIZES:
        problems.append(f"size '{size}' is too large for an unattended backlog; split the ticket")
    acceptance = ticket.get("acceptance")
    if not isinstance(acceptance, list) or not acceptance:
        problems.append("'acceptance' must hold at least one {criterion, check}")
    else:
        for number, entry in enumerate(acceptance, 1):
            if not isinstance(entry, dict):
                problems.append(f"acceptance {number} must be an object with criterion and check")
                continue
            if not text(entry.get("criterion")):
                problems.append(f"acceptance {number} has no criterion")
            if not text(entry.get("check")):
                problems.append(f"acceptance {number} '{str(entry.get('criterion', ''))[:60]}' names no check")
    body = ticket.get("body")
    if text(body):
        if len(body.strip()) < BODY_MIN:
            problems.append(f"body is too short to be a contract (under {BODY_MIN} characters)")
        elif len(body.strip()) > BODY_MAX:
            problems.append(f"body is a document, not a ticket (over {BODY_MAX} characters); split it")
    out_of_scope = ticket.get("out_of_scope")
    if out_of_scope is not None and (not isinstance(out_of_scope, list) or any(not text(item) for item in out_of_scope)):
        problems.append("'out_of_scope', when present, must be an array of strings")
    deps = ticket.get("depends_on", [])
    if not isinstance(deps, list) or any(not isinstance(dep, str) for dep in deps):
        problems.append("depends_on must be an array of keys")
    why = ticket.get("depends_why")
    if why is not None and why != "" and not text(why):
        problems.append("depends_why must be a sentence or empty")
    return problems


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    artifacts = Path(os.environ["ARTIFACTS_DIR"])
    bound = int(os.environ["INPUTS_MAX_ISSUES"])
    path = artifacts / "backlog.json"
    if not path.is_file():
        fail("the planner wrote no backlog.json")
    try:
        tickets = json.loads(path.read_text(encoding="utf-8-sig"))
    except json.JSONDecodeError as error:
        fail(f"backlog.json is not valid JSON: {error}")
    if not isinstance(tickets, list):
        fail("backlog.json must be an array")
    if not tickets:
        # Nothing the tracker does not already carry is a fact, not a failure:
        # the planner said so in its summary, and the publisher has nothing to do.
        print(json.dumps({"count": 0, "keys": [], "rejected": []}))
        return 0
    if len(tickets) > bound:
        fail(f"{len(tickets)} tickets exceed the bound of {bound}")
    # Identity and order are properties of the whole slice: a key that names two
    # tickets, or a dependency that points forward, cannot be repaired by dropping.
    keys: list[str] = []
    for index, ticket in enumerate(tickets):
        if not isinstance(ticket, dict):
            fail(f"ticket {index} is not an object")
        key = ticket.get("key")
        if not isinstance(key, str) or not key.strip():
            fail(f"ticket {index} needs a non-empty string 'key'")
        if key in keys:
            fail(f"duplicate key '{key}'")
        deps = ticket.get("depends_on", [])
        if not isinstance(deps, list) or any(not isinstance(dep, str) for dep in deps):
            fail(f"ticket '{key}' depends_on must be an array of keys")
        for dep in deps:
            if dep not in keys:
                fail(f"ticket '{key}' depends on '{dep}', which is not an earlier ticket")
        keys.append(key)
    if tickets[0].get("depends_on"):
        fail("the first ticket must depend on nothing")

    # The contract check is per ticket: a rejected ticket is left out, and so is every
    # ticket that needs it, since a ticket that cannot be built is not publishable.
    rejected: dict[str, list[str]] = {}
    for index, ticket in enumerate(tickets):
        problems = ticket_problems(ticket, index)
        carried = [f"depends on rejected ticket '{dep}'" for dep in ticket.get("depends_on", []) if dep in rejected]
        problems += carried
        if problems:
            rejected[ticket["key"]] = problems
    kept = [ticket for ticket in tickets if ticket["key"] not in rejected]

    if rejected:
        refused = ["# Rejected tickets", "",
                   "Left out of the backlog by `check-backlog`. Fix the ticket and slice again; "
                   "nothing here reaches the tracker, and no `needs-owner` label is applied.", ""]
        for key, problems in rejected.items():
            ticket = next(t for t in tickets if t["key"] == key)
            refused += [f"## {ticket.get('title') or key}", "", f"- key: `{key}`", ""]
            refused += [f"- {problem}" for problem in problems]
            refused.append("")
        (artifacts / "backlog-rejected.md").write_text("\n".join(refused), encoding="utf-8")
    else:
        (artifacts / "backlog-rejected.md").unlink(missing_ok=True)
    if not kept:
        fail(f"every ticket was rejected ({len(rejected)}); see {artifacts / 'backlog-rejected.md'}")

    depth: dict[str, int] = {}
    for ticket in kept:
        depth[ticket["key"]] = 1 + max((depth[d] for d in ticket.get("depends_on", [])), default=0)
    longest = max(depth.values())
    lines = ["# Backlog", "", f"{len(kept)} tickets, in build order. Longest dependency chain: "
             f"{longest} ticket(s); on average {len(kept) / longest:.1f} can be built side by side."]
    if rejected:
        lines[2] += f" {len(rejected)} ticket(s) were rejected by the contract check and are not in this backlog."
    lines.append("")
    for index, ticket in enumerate(kept, 1):
        deps = ", ".join(ticket.get("depends_on", [])) or "none"
        lines += [f"## {index}. {ticket['title']}", "",
                  f"- key: `{ticket['key']}`  phase: {ticket['phase']}  size: {ticket['size']}  "
                  f"subsystem: {ticket['subsystem']}  depends on: {deps}",
                  f"- areas: " + ", ".join(f"`{area}`" for area in ticket["areas"])]
        why = ticket.get("depends_why")
        if isinstance(why, str) and why.strip():
            lines.append(f"- why: {why.strip()}")
        lines += ["", ticket["body"].strip(), "", "### Acceptance", ""]
        for entry in ticket["acceptance"]:
            lines.append(f"- [ ] {entry['criterion'].strip()}  (check: {entry['check'].strip()})")
        if ticket.get("out_of_scope"):
            lines += ["", "### Out of scope", ""]
            lines += [f"- {item.strip()}" for item in ticket["out_of_scope"]]
        lines.append("")
    (artifacts / "backlog.md").write_text("\n".join(lines), encoding="utf-8")

    # The publisher reads backlog.json: what it holds from here on is what passed.
    if rejected:
        path.write_text(json.dumps(kept, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps({"count": len(kept), "keys": [t["key"] for t in kept],
                      "rejected": [{"key": key, "reasons": problems} for key, problems in rejected.items()]}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
