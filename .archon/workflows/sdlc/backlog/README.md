# Backlog

`archon-backlog` turns a product document into an ordered GitHub backlog. It works
for new and existing libraries, CLIs, desktop applications, services, and other
projects without imposing a runtime shape.

Inputs are `prd` (a path inside the checkout), `publication` (`preview` renders
`backlog.md` locally, `approve` pauses on a native approval, `auto` publishes this
run) and `max_issues` (default 12; a larger document is sliced again later).

The composition is one planner and one publisher with a deterministic check
between them. The planner (large tier) decomposes the way `plan-create-stories`
does: each implementation phase is a ticket group, each user story a ticket, every
ticket traceable to the document, small, with acceptance criteria a verifier can
check. Every ticket carries the contract the unattended loop relies on as fields:
one `subsystem`, one to four `areas` (paths), `acceptance` as `{criterion, check}`
pairs (at least one; no fixed count), an optional `out_of_scope`, and a `size` of
`small_bounded` or `risky`. The first ticket is the smallest runnable, testable
increment appropriate to the project and its native guidance; the pack does not
invent service endpoints or mandatory project documents. The planner is given the
check's path and runs it on its own slice before returning; `check-backlog` then
runs as the gate: it refuses a slice with duplicate keys, forward dependencies, a
first ticket that depends on anything, or more tickets than the bound, and it
rejects, per ticket, one with no subsystem, more than four areas, an acceptance
entry with no check, a `large` size, or a body under 120 or over 6000 characters.
A rejected ticket (and any ticket depending on it) is removed from what is
published and named with its reasons in `backlog-rejected.md`; nothing is labelled
`needs-owner`. The publisher uses `gh` with a marker line per ticket
(`<!-- archon-backlog: <key> -->`), lists every open and closed issue once before
any write and matches the exact marker line in their bodies (never a search query
with comment syntax, which shells turn into a `gh` flag), creates nothing if that
listing fails, renders the fields under `## Acceptance` and `## Scope` with
`Depends on: #<n>` lines and the marker as the last line, and records existing
issues instead of posting twice, so re-running on the same document never
duplicates the backlog.

After publication, a caller may feed issues to `archon-triage`, `archon-ship`, or
the optional `archon-lifecycle` composition. Automatic lifecycle intake requires
an explicit state-label mapping so the caller, rather than this pack, owns what
counts as previously touched.
