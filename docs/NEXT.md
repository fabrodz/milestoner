# What to do next

Rewritten 2026-12-23, after 0.12.0 was published.

## Where things stand

**0.12.0 is published** on npm, with its tag and GitHub release. Releases are made by hand:
`prepublishOnly` runs the typecheck, the tests and the build, and npm asks for a one-time code.

**The engine has been used on itself five times** (`v04-plugin`, `v05-debt`, `v08-lint`,
`v09-panel`, `v10-ux`): twenty-three milestones, twenty-two closed on the first attempt. It has since
been used on other projects too.

**Real use settled two questions that were open here.** The engine has waited out a real usage limit
mid-milestone and closed the same attempt afterwards. The supervisor loop has watched a live
multi-milestone run and relaunched a dead runner.

## 1. Test debt

In rough order of value:

- `status --json`, the contract the supervisor skill reads as its primary signal.
- `cli.ts`: nothing tests argument parsing, including the two guards around `--open`, `--serve` and
  `--no-panel`.
- `attend`'s `(seconds + 60) * 1000` timeout. What a command that never returns does is not covered.
- `panel.ts` has no tests of its own.

Tests that compare filesystem paths across a process or URL boundary should compare against
`realpathSync` and the serializer the code uses. macOS resolves `/var` to `/private/var` and Windows
spells a CI temp directory with `RUNNER~1`.

## 2. Still unexercised by a real run

- Agent fallback mid-flight, and a non-Claude agent across a whole run.
- A real API outage. The 529 handling (D-042) was built against a simulated one.
- `budget.runUsd` cutting a real session midway (D-043). A fake agent covers it; real sessions only
  covered the per-session cap and the refusal to launch.
- The machine panel's daemon across a reboot, and the hub with more than a handful of runs.
- `milestoner add` used by a person growing a plan while it drains.

## 3. Close the linter question

D-031 and D-032 left a structured prompt editor open until there was data. Three runs started under the
gate (D-035) and all fifteen prompts written through the planner interview passed with no findings. The
one refusal was a scaffold nobody had filled in. A structured editor would solve a problem the data does
not show. What is left is a new decision entry that says so.

## 4. The panel's layout

A user asked on 2026-08-22 for everything on one screen in summary form, with the detail a click away.
It is a matter of taste to iterate on with mockups, not work for an autonomous run against written
criteria.

## Order

1 and 2 are opportunistic: close them when a change touches the area or a real run offers the case. 3 is
a short writing job. 4 needs a conversation first.
