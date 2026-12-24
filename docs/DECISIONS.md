# Product decisions

Every product decision, dated, with the alternative that was rejected and why. Superseding an entry
means adding a new one that points back at it, not editing history.

D-001 to D-009 answer the questions the project opened with, framed before any code existed. D-031
records the three-layer architecture those questions assumed.

## D-001 - Runtime: Node CLI, not shell scripts (2026-08-18)

The engine is a Node CLI distributed on npm. The PowerShell orchestrator from the original runs was
the behavioural specification, not the codebase; it was removed once every rule it carried existed
in `src/` under test, and it remains in the git history.

Rejected: keeping PowerShell. It is Windows-only, it string-parses JSON, and every rule that
matters (attempts, infra discrimination, evidence grading) is untestable there. Those rules are the
product; they need unit tests.

Not yet: the Claude Agent SDK. v0.1 spawns the agent as an opaque subprocess, which is what makes
D-005 possible. The SDK becomes interesting when we want streaming and cost telemetry, and it will
sit behind the same agent-config seam.

## D-002 - Distribution: npm first, Claude Code plugin later (2026-08-18)

The plugin half is superseded by [D-034](#d-034---the-plugin-channel-is-retired-the-cli-writes-the-skills-and-that-is-the-one-channel-2026-08-21): the channel shipped in v0.4 and was retired in v0.7.

`npx milestoner init|run|status|unblock` in v0.1. The supervisor ships as a Claude Code skill in v0.2
and the whole thing gets plugin packaging in v0.4.

The split follows the natural shape: the runner is a process that must survive a dead session, so
it is a CLI. The supervisor is judgement applied on a schedule, so it is a Claude session.

## D-003 - Supervisor host: a Claude session on `/loop` (2026-08-18)

Keep what already works overnight in production. No daemon, no service, no second process to
babysit. A daemon that spawns supervisor sessions is a v0.3+ question and only if `/loop` proves
insufficient.

## D-004 - Observability: `status` plus a pulse block in v0.1 (2026-08-18)

`milestoner status` prints the milestone table and a **pulse** block: is a runner process alive, what
is it on, how long has the current session been running, and how old is the newest liveness signal.

Liveness comes from side signals only - watched source dirs, test-result files, tool logs - never
from the transcript, because a headless `claude -p` flushes its transcript only at exit. The watch
list is `liveness` in config.json, per project.

The reason is superseded by [D-040](#d-040---the-transcript-streams-and-the-byte-rules-learn-to-read-it-2026-08-29): the transcript streams now. The rule is not - it
holds on the sharper reason given there.

Rejected for v0.1: the HTML report (v0.3) and a live web view. A status command a supervisor can
poll is the minimum that makes the pulse real.

## D-005 - The agent command is a config string from day one (2026-08-18)

`agent.command` plus an `agent.args` template with `{{kickoff}}`, `{{promptFile}}`,
`{{milestoneId}}`, `{{projectRoot}}`, `{{milestonerDir}}` and `{{model}}` placeholders. Swapping
Claude Code for Codex or Cursor is a config edit; the engine never learns agent names.

Only Claude Code is tested in v0.1. The seam is cheap now and expensive to retrofit.

## D-006 - The engine owns state.json; the session writes result.json (2026-08-18)

Departure from the reference implementation, where the executor session edited `state.json`
directly and the orchestrator trusted it.

The session now writes one small drop box, `.milestoner/result.json`:

```json
{ "milestone": "M01", "status": "done", "evidence": ["AC1: ..."], "notes": "" }
```

The engine grades it, merges it into `state.json`, and archives the raw claim under
`.milestoner/results/<id>-attempt<n>.json`. The agent's write surface shrinks from the whole state
machine to one file it cannot corrupt anything else with, and every attempt keeps its own record.

The trust rule from the reference survives intact: the verdict comes from what the session wrote,
never from its exit code.

## D-007 - Evidence is a gate the engine enforces, not a convention (2026-08-18)

`status: "done"` with an empty `evidence` array is downgraded to incomplete and retried. `blocked`
without a diagnosis (symptom + userAction) still blocks, because retrying a real block only burns
attempts, but the missing diagnosis is logged as a warning against that attempt.

Tightened by [D-041](#d-041---the-engine-checks-a-done-itself-before-it-believes-it-2026-12-13): a
non-empty `evidence` array was the session's word that it had evidence, and nothing more.

## D-008 - Infra failures never consume an attempt (2026-08-18)

Ported from the reference and widened. A session is infrastructure, not work, when it wrote no
result **and** ended faster than `infra.deathSeconds`, and either its transcript is smaller than
`infra.tinyTranscriptBytes` or it matches a usage-limit pattern.

Widening: a usage-limit transcript counts even when it is large, and an announced reset time
("resets 3:00pm") is parsed and waited out exactly instead of sleeping a fixed ten minutes. A
parsed wait longer than twelve hours is treated as a misparse and falls back to the fixed wait.

The MVP run burned three attempts in forty seconds against a usage limit before this rule existed.

## D-009 - v0.1 scope: init, run, status, unblock (2026-08-18)

Supervisor skill and the adapter interface stay in v0.2 as the roadmap has them. `unblock` is the
one addition: with the engine owning state.json, clearing a block cannot be a hand edit any more.
Clearing it is always a human decision - the engine never resets a block on its own.

## D-010 - The supervisor is a skill, installed by the CLI (2026-08-18)

`milestoner skill install` writes `.claude/skills/milestoner-supervisor/SKILL.md` into the project
(`--global` for `~/.claude/skills/`). The user starts it with
`/loop 10m Use the milestoner-supervisor skill to perform one supervision cycle.`

Rejected for now: shipping it as a plugin. Plugin packaging is v0.4 and brings a marketplace repo
with it; a file the CLI writes needs neither. The skill text lives in the engine
(`src/templates/skill.ts`) so the playbook and the commands it calls are versioned together and
tested against each other.

## D-011 - The supervisor reads the run through `status --json`, not by parsing files (2026-08-18)

One call returns everything the playbook keys on: statuses, attempts, evidence counts, diagnoses,
runner liveness, agent pid, current transcript, newest liveness signal with an age verdict, whether
an adapter is configured, and the tail of both logs.

The reference supervisor stat-ed Unity log paths and grepped `Get-CimInstance Win32_Process`. That
is per-project and per-OS, which is exactly what a generic engine must absorb. Anything a
supervision rule needs to know belongs in that JSON, not in the skill's prose.

## D-012 - Interventions are engine commands with a narrow surface (2026-08-18)

The supervisor's entire write surface is three commands plus its own log:

- `milestoner kill --reason <text>` kills the **agent session**, never the runner. The runner then
  grades the session as incomplete, consumes the attempt and relaunches with fresh context.
- `milestoner attend` runs the project's configured environment adapter.
- `milestoner run` relaunches a dead runner.

Nothing else: no editing project code, no editing state.json, no running the project's own tools
while a session owns them. `milestoner unblock` is deliberately excluded - clearing a block stays a
human decision, per D-009.

`kill` writes `.milestoner/kill.json` before killing. Without it, a session killed after 20 quiet
minutes can still look like an infrastructure death (short, tiny transcript) and D-008 would refund
the attempt, so the intervention would cost nothing and could repeat forever. The marker makes the
runner grade a deliberate kill as work.

## D-013 - The environment adapter is one config string, not a plugin API (2026-08-18)

`environment.attendCommand` is a shell command line with a `{{seconds}}` placeholder, run by
`milestoner attend`. Being a string is what keeps the engine free of any one environment: the adapter
from the reference run points it at a PowerShell script for a GUI editor, but restarting a wedged
dev server or re-pairing a device is the same one-line change. A headless project leaves it null and
playbook rule 3 simply cannot fire.

Rejected: a TypeScript adapter interface with lifecycle hooks. There is exactly one adapter in
existence and one hook it needs. A plugin API before the second adapter would be guesswork.

## D-014 - Steering persists and is inlined into the kickoff (2026-08-19)

`.milestoner/STEERING.md` is the user's mid-flight channel: a correction that reaches the next
session without killing the current one. `milestoner steer "<text>"` writes it, `--append` adds a
line, `--clear` removes it, and bare `milestoner steer` shows what is in force.

Two choices inside it:

**Inlined, not referenced.** The runner injects the text into the kickoff rather than telling the
session to go read a path. A correction the session never opens is not steering. Injection is
capped at 4000 characters so it cannot crowd out the milestone prompt; longer text is truncated
with a marker rather than silently dropped. Everything inside HTML comments is stripped, so the
note explaining the file to the human never reaches the agent.

**Persistent until cleared.** A correction that applied to one milestone and then silently vanished
would be worse than no channel at all. The cost is that stale steering keeps applying, so every
attempt records the headline that was in force - visible in the run log, in `state.json` history,
and in the report.

Steering does not license dropping an acceptance criterion; the kickoff says so. A steer that makes
a milestone impossible should come back as `blocked`, not as a quietly reduced milestone.

The supervisor cannot write it (D-012). If it thinks the run needs steering, it proposes the
wording in its report and the user runs the command.

## D-015 - The report is one self-contained HTML file, generated on demand (2026-08-19)

`milestoner report [--out <path>] [--open]` renders `state.json` plus both logs into a single file:
stat tiles, a wall-clock timeline of every session that ran, one card per milestone with its
evidence and diagnosis, the attempt table, and the intervention log.

No scripts, no external assets, no build step - it opens from a file:// path, survives being
emailed, and works offline. Enforced by a test, not by convention.

Two things the report makes visible that `status` cannot: the **gaps** (a usage-limit wait looks
different from a slow session when both are on the same timeline), and the **infrastructure retries
that were not charged**, which is the rule from D-008 made auditable after the fact.

Everything in it is agent-authored text, so every value is HTML-escaped. That is also a test.

Rejected: a live web view with a server. The report answers "what happened overnight"; `status`
and the supervisor already answer "what is happening now".

## D-016 - Renamed to milestoner (2026-08-19)

The package, the binary and the state directory are `milestoner` / `.milestoner`. Every reference in
the source, the templates, the supervisor skill and the docs moved with it. D-001 to D-015 describe
the same decisions; only the name changed.

Nothing was published under the old name, so there is no npm deprecation to do. The one thing that
breaks is a run set up before the rename: its state lives in `.runpulse/`, which the CLI no longer
looks for as a working project. It is still detected, and every command that needs a project stops
with the migration instead of a generic "not found":

```
found <path>/.runpulse - this run was set up before the tool was renamed to milestoner
  ren "<path>/.runpulse" .milestoner
```

The layout is derived from the directory name and nothing inside stores it, so renaming the
directory is the whole migration - a run in progress keeps its state, evidence and history. A test
asserts that every path in the layout hangs off the directory name, which is what makes that true.

`skill install` also warns when a `runpulse-supervisor` skill from before the rename is still
present, since it tells the agent to run commands that no longer exist. It reports it rather than
deleting it: files under `.claude/` are the user's.

## D-017 - The skill ships twice, from one source (2026-08-19)

Supersedes the "for now" in [D-010](#d-010---the-supervisor-is-a-skill-installed-by-the-cli-2026-08-18).
v0.4 makes the repository a Claude Code plugin, so the supervisor skill now ships as a plugin
component at `skills/milestoner-supervisor/SKILL.md` **as well as** the file `milestoner skill install`
writes. Both come from the same `SKILL_TEMPLATE` in `src/templates/skill.ts`: `npm run gen:skill`
(wired into `build`) regenerates the shipped copy, and a test asserts the two are byte-identical, so
they cannot drift.

D-010 stays true: the CLI keeps writing the file, because the npm consumer has no plugin. This is
the deferred half of [D-002](#d-002---distribution-npm-first-claude-code-plugin-later-2026-08-18) -
a second distribution channel beside npm, not a replacement.

Rejected: making the plugin component the source and having the CLI read it at install time. The
CLI is distributed as a single compiled `dist/cli.js`; reaching for a sibling file at runtime would
break the one-file install that D-001 buys. Compiling the text into the binary and generating the
plugin copy from the same constant keeps one source without coupling the CLI to the repository
layout.

## D-018 - Four slash commands ship; run, serve, and the human-only commands do not (2026-08-19)

Superseded by [D-034](#d-034---the-plugin-channel-is-retired-the-cli-writes-the-skills-and-that-is-the-one-channel-2026-08-21): the commands left with the plugin. The admission test and the model-boundary rules live on in the skill templates and their tests.

The plugin ships four commands under `commands/`: `/milestoner-init`, `/milestoner-status`,
`/milestoner-supervise` and `/milestoner-report`. The test comes from what belongs *inside* a session:
a command earns its place when it is worth running without leaving the session, is not a long-lived
process, and is not a decision or intervention reserved to a human or to the supervisor.

- `/milestoner-init` scaffolds a run and walks the user through authoring the prompts - all in-session
  file work.
- `/milestoner-status` is a read-only read of the run.
- `/milestoner-report` is a read-only artifact generator; it writes the HTML report and opens it,
  touching no state.
- `/milestoner-supervise` runs one supervision cycle by invoking the `milestoner-supervisor` skill. It
  does not duplicate the playbook; the skill remains the single source (D-017).

Rejected, each for a stated reason:

- `run` and `serve` are long-lived processes that must **survive** the session that started them. A
  headless runner or a loopback panel wrapped in a slash command would die with the conversation, so
  the command would be actively misleading. They stay terminal invocations.
- `unblock` and `steer` are human-only decisions the supervisor is explicitly forbidden to take
  (D-012, D-014). A slash command that let a model run them would quietly undo that boundary, so no
  command spells them as a runnable invocation - a test asserts this.
- `kill` and `attend` are supervisor interventions, reached through the playbook the
  `/milestoner-supervise` cycle already runs, not something a human types by hand.
- `skill install` is redundant for a plugin user: the plugin already carries the supervisor skill as
  a component (D-017), so there is nothing to install.

No command hands a model a path to `state.json`, to `unblock` or to `steer` that the supervisor
denies: `state.json` is named only inside a guard, and the two human-only commands never appear as
runnable invocations. `src/plugin-commands.test.ts` enforces both, alongside the presence and
frontmatter of every shipped command.

## D-019 - The marketplace is a single-plugin manifest in this repository (2026-08-19)

Superseded by [D-034](#d-034---the-plugin-channel-is-retired-the-cli-writes-the-skills-and-that-is-the-one-channel-2026-08-21) along with the plugin it distributed.

The plugin is distributed from a `.claude-plugin/marketplace.json` that lives beside `plugin.json`
in this repository, with one entry whose `source` is `"./"`. A user runs `claude plugin marketplace
add fabrodz/milestoner` then `claude plugin install milestoner@milestoner`; the marketplace and the plugin
it lists are the same repo. `claude plugin validate --strict` accepts it, and `claude plugin tag`
confirms the entry agrees with `plugin.json` on name and version - the agreement M04 automates.

Rejected: a separate marketplace repository. That is only worth its second repo, second release and
second CI when a second plugin is coming; there is one plugin and no plan for another. An in-repo
single-plugin marketplace is what `claude plugin marketplace add <repo>` is built for, keeps the
manifest versioned with the plugin it describes, and is the cheaper option until a second plugin
makes the split pay for itself.

This is the second half of [D-002](#d-002---distribution-npm-first-claude-code-plugin-later-2026-08-18):
the plugin channel now has a marketplace to install from. It does not replace npm. The CLI remains
the engine and the required install; the plugin, delivered through this marketplace, is a Claude Code
layer over it and does not put the `milestoner` binary on PATH.

## D-020 - The local web panel, superseding the rejection in D-015 (2026-08-19)

[D-015](#d-015---the-report-is-one-self-contained-html-file-generated-on-demand-2026-08-19) rejected
"a live web view with a server" on the grounds that the report answers what happened overnight and
`status` answers what is happening now. `milestoner serve` builds it anyway. What changed:

- **`status` answers for a terminal, not for a person away from one.** The panel exists for the
  moment you are not at the keyboard where the run lives. That is the same argument that justified
  the supervisor, and it does not go away because a report exists.
- **The panel is not the report made live.** It leads with a plain-language verdict - what is
  happening, why, and when it needs a human, the single action the session asked for - and renders
  `run-log.md` into sentences. The internal vocabulary ("attempts charged", "infra-failure") is
  deliberately absent. The report stays the post-mortem; the panel is the answer to "is this fine".

The write surface is the CLI's own: steer, unblock, kill, attend, start and stop a runner, each
calling the same function the command calls, so an intervention through the panel lands in the same
logs as one typed by hand. There is no second code path to keep honest.

Security is the reason `--write` is opt-in. A write-enabled panel can start an unsandboxed agent and
run the environment adapter through a shell: it is remote code execution by design. It binds
loopback only, requires a per-process key on every request, and checks `Host` and `Origin`. SSH
forwarding is the one supported way to reach it from another device; the README and the guide say
so rather than leaving it to be discovered.

Note that the panel deliberately does **not** honour the supervisor's boundary: it offers `unblock`
and `steer`, which [D-012](#d-012---interventions-are-engine-commands-with-a-narrow-surface-2026-08-18)
denies the supervisor. That is consistent - those are human decisions, and the panel is a human at a
keyboard, not an automated actor.

## D-021 - A failing agent is benched, not waited for (2026-08-19)

[D-008](#d-008---infra-failures-never-consume-an-attempt-2026-08-18) refunds the attempt and waits
out the reset. Waiting is correct when there is nothing else to run, and wasteful when there is: a
usage limit at 2am with a 5am reset costs three idle hours even if a second agent is authenticated.

`fallbackAgents` makes the primary and its fallbacks one rotation. On an infrastructure verdict the
failing agent is benched for exactly the cooldown its failure implies - the seconds until an
announced reset, so it returns when its quota does - and the next free agent takes over immediately.
Waiting only happens when every agent is benched. It never triggers on a work verdict: a milestone
that failed on its merits is not an agent problem, and rotating there would only spread one bad
attempt across two providers.

The agent that ran each attempt is recorded in `state.json`, `run-log.md`, `status` and the report,
because "which agent produced this evidence" stops being obvious the moment a run uses two.

`infra.infraFailurePatterns` exists for the same reason. The tiny-transcript heuristic in D-008 is
shaped by how Claude Code dies: fast and quiet. A chattier agent narrates a startup failure for
kilobytes and was charged an attempt for what was never work. The patterns refund it like a usage
limit, but wait `genericWaitSeconds` because there is no announced reset to wait for.

## D-022 - state.json writes are serialised across processes (2026-08-19)

Writes were already atomic - temp file plus rename - but atomic is not the same as safe. The runner
and an `unblock` issued at the same moment both load state, both mutate their own copy, and whoever
renames second silently discards the other. Rare while a human types commands one at a time;
routine once a panel can post one.

`withStateLock` serialises the whole read-modify-write on a lock file taken with `wx`. The lock is
broken rather than honoured when its holder is gone, because killing processes is a first-class
operation here (`milestoner kill`, two interrupts, a supervisor relaunch) and a lock that outlived its
owner would be a worse failure than the race it prevents. After a bounded wait the lock is broken
and the write proceeds: a run that stops because a lock never cleared is worse than the race.

`state.rev` increments on every write so a reader can tell a change from a change back. The panel
polls; without a revision, a value that moved and returned looks like nothing happened.

## D-023 - Renamed to milestoner (2026-08-19)

The third rename, and the reasons are all external to the product. `dogwatch.com` and the DogWatch
trademark belong to a pet-containment company trading since 1990, which owns the search results for
the word outright. npm carries an unpublished `dog-watch`, and the registry rejects a new name that
matches an existing one once punctuation is stripped, so `dogwatch` might not have been publishable
at all. And the nautical dog watch is the short evening watch from 16:00 to 20:00, split in two so
the crew rotates; the README sold it as the night shift, which it is not. A name whose only job was
to carry the thesis was carrying the wrong one.

`milestoner` is free on npm as both `milestoner` and `mile-stoner`, the GitHub account is free in
either casing, and `milestoner.dev`, `.io` and `.sh` are unregistered. No software product uses the
name. It also stops describing a metaphor and starts describing the machine: deciding when a
milestone has actually been reached is the whole job.

Rejected: staying on `dogwatch` and fixing only the README, which repairs the metaphor but not the
search results or the publish risk. `looprunner`, which collides with an existing headless Claude
Code harness of the same name. `middlewatch`, accurate and free, but it keeps the product in a
family of `*watch` names that read as file watchers in this ecosystem. `pulseloop`, adopted and
reverted before it left the machine: three unrelated products already use it, the GitHub account and
the .com were taken, and `pulse` named only the liveness half of the engine. `milestoneai`, which
costs the GitHub account and dates the project to a naming fashion that has passed.

Cost accepted: read quickly in English, the name contains "stoner". Kept deliberately, as character
rather than as a defect to design around.

## D-024 - The repository is LF, and the parsers do not trust it (2026-08-20)

`.gitattributes` pins `* text=auto eol=lf`, so every checkout gets an LF working tree whatever
`core.autocrlf` is set to locally. Without it, git handed Windows CRLF and three tests that split
`---\n` frontmatter out of shipped `.md` files concluded there was no frontmatter block. Nothing in
the repository needs CRLF: the one `.ps1` runs fine with LF, and `.sh` requires it.

The parsers normalise line endings anyway, which is deliberate belt and braces rather than
redundancy. The pin governs files that arrive through git; `commands/*.md` and
`skills/*/SKILL.md` are read as shipped artefacts that a user or a packaging step can also produce,
and a parser that fails on CRLF is a parser with a platform bug, not a checkout with one. The same
argument the other way round is why `scripts/gen-skill.mjs` writes LF unconditionally: it runs on
whoever's machine builds, and its output is committed, so anything else makes `npm run build`
produce a diff on Windows and none on Linux.

Rejected: `.gitattributes` alone, which fixes this repository and leaves the parsers wrong. Also
rejected: normalising in the tests alone, which leaves a Windows contributor with a working tree
that differs from CI's byte for byte, and every future byte comparison a coin toss.

## D-025 - A machine-level registry of runs, behind `milestoner runs` (2026-08-20)

`status` and `serve` only ever see the directory they were started in, so "what is running on this
machine" had no answer short of hunting for `.milestoner` directories. The registry is that missing
primitive, and `milestoner runs` is the whole of its surface for now: the panel deliberately does not
span runs yet.

**Live runners are what is registered, with a retention window.** A runner writes its entry on start
and removes it in the same `finally` that clears the pulse, so a clean exit leaves nothing behind. A
runner that was killed never reaches that `finally`, and its entry is kept and reported `gone` for
24 hours before it expires out of the file. The alternative shapes are both worse at the one question
that matters: registering only live runners means a run that died at 2am has simply vanished by
morning, which is precisely the state a person needs to be told about; scanning the disk for every
project that has a `.milestoner/` finds runs nobody has touched in months and turns a cheap question
into a filesystem walk. Keeping the corpse for a day is the middle path, and it is the reason the
command has a `gone` verdict at all.

**`~/.milestoner/runs.json`, one path on every platform.** `MILESTONER_HOME` overrides the directory.
XDG is deliberately not honoured: it would put the registry under `$XDG_STATE_HOME/milestoner` on
Linux and `~/.milestoner` everywhere else, so the guide, the troubleshooting section and the command's
own output would all have to be platform-conditional to name one file, and the per-project directory
users already know is `.milestoner/`. Anyone who wants it under an XDG path, or on a different disk,
points `MILESTONER_HOME` at one. Every registry write is best-effort: a home directory that is
read-only, or on a share that is not mounted, makes registration fail silently and the run continues
without an entry. A convenience across projects must never become a precondition for one.

**A live pid is not enough, so the project's own pulse corroborates it.** Pids are reused. An entry
counts as live only when the pid is alive *and* the project's `pulse.json` exists *and* names that
same pid *and* the same run. The pulse is written by the runner and cleared on exit, so an unrelated
process that inherited the number has nothing vouching for it: the project either has no pulse or has
one belonging to somebody else. What remains uncovered is a killed runner whose stale pulse survives
and whose exact pid is then reused, which the retention window eventually resolves and which no
portable check would catch without process start times.

Writes are serialised with `withStateLock` from
[D-022](#d-022---statejson-writes-are-serialised-across-processes-2026-08-19). Several runners
starting, ticking and exiting against one file is the same lost-update shape, and it did not need a
second locking primitive.

The liveness verdict in `runs` comes from the age of each pulse's last event, on the same thresholds
`status` prints, rather than from the watched-path scan `status` uses. `runs` reads every project on
the machine, and a recursive mtime walk per project would make the cheap question expensive. The two
verdicts share one function so they cannot drift.

`milestoner runs` exits `2` when any listed run is blocked **or** its runner is gone, which is the
same "this needs you" signal `status` gives, widened by the one state this command exists to surface.

## D-026 - The agent session gets its own process group, and the kill escalates (2026-08-20)

`milestoner kill` and the runner's second-interrupt abort both signalled the one pid the engine
spawned. On Windows that was already a tree kill (`taskkill /T /F`); on macOS and Linux it was a
plain `SIGTERM` to the child. An agent is routinely reached through a wrapper - an npm shim, a
launcher script, a login shell - and killing the wrapper leaves the agent it started running,
reparented to init. Playbook rule 4 then reported a kill that had not happened, and the runner sat
waiting for a session that was no longer attached to anything it could see.

**The session is spawned `detached: true` on POSIX**, which makes it the leader of its own process
group, and both kill paths signal `-pid` - the group - falling back to the bare pid if that fails.
Windows keeps `taskkill /T /F`, which already walks the tree and has no gentler step to offer.

**What `detached` changes about Ctrl-C, which is the cost of this and is not incidental.** A
detached child is no longer in the terminal's foreground process group, so a Ctrl-C in the terminal
running `milestoner run` reaches the runner and nothing else. Before, the agent got that SIGINT
directly from the tty and usually died on it. That is a real behaviour change, and it is the one we
want: the two-interrupt contract says the *first* interrupt finishes and grades the running session
and only the *second* kills it, and a tty that kills the agent on the first Ctrl-C quietly broke
that contract on POSIX. Signal delivery is now the engine's decision rather than the terminal's, on
every platform, and `runner.stop.test.ts` is the gate on both halves of it.

The rejected alternative was leaving the spawn attached and walking the process table for children
of the pid. It needs a different implementation per platform (`ps -o ppid=`, `pgrep -P`, recursion
over the results), it races a wrapper that is still spawning, and it reimplements what the kernel
already tracks. A process group is the portable POSIX answer to exactly this question.

**SIGTERM, then SIGKILL after five seconds.** A session that traps or ignores the polite signal used
to leave the caller believing it had killed something, and the runner waiting on a child that was
never going to close. The escalation is skipped on Windows because `/F` is unconditional.

## D-027 - The panel comes up with the run, and what that costs (2026-08-20)

Watching a run in a browser needed two terminals and two commands: `milestoner run` in one,
`milestoner serve` in the other. `milestoner run --serve` collapses that. The server lifecycle -
build, listen, hand back a URL and a close function - is now one function both callers use, so
`serve` and the attached panel cannot drift apart. Three questions had to be answered before this
was safe to ship.

**`--write` is allowed, and the start-run control is what goes.** The panel's controls can start a
runner. With a runner already draining the same directory that is two processes writing one
`state.json`, which is the lost-update shape
[D-022](#d-022---statejson-writes-are-serialised-across-processes-2026-08-19) exists to prevent, and
serialising the writes does not make two runners on one run state sensible. Refusing `--write`
outright was the other option and it costs too much: steer, unblock, attend and above all kill are
the reason to have the panel open at 3am in the first place, and `kill` in particular is the
supervisor's rule 4 path, which is specified against a live runner and works exactly as intended
there. So the attached panel keeps every control and loses one: `/api/run/start` answers `409` with
"a second one would be two runners on one state.json", and the page does not draw the button. The
refusal is server-side, not a hidden button: the page is one client of an HTTP API, and an API that
relies on its own page to stay honest is not one.

**A busy port moves the panel; it never fails the run.** The run is the point and the panel is the
accessory, so `EADDRINUSE` on the requested port falls back to an ephemeral one and says so:
`port 4400 is already in use - the panel is on port 51823 instead`. The alternative was to carry on
with no panel at all, which is worse for the case that makes this happen: a second run on a machine
where the first one already holds 4400. Nothing about the panel's address was ever memorable - the
URL carries a generated key and has to be copied from the output whatever the port - so moving it
costs the user nothing they had. It does break a pre-arranged SSH forward, which is the one real
cost and the reason the fallback is announced rather than silent. `milestoner serve` keeps the
opposite behaviour and still exits `1` with "pick another with --port": there the panel *is* the
command, and quietly landing somewhere else is not a service to anyone. If the panel cannot come up
at all, the run continues and the failure is a warning, never an exit code.

**`--open` is not offered.** The URL is the credential: it carries the key that authorises steering,
unblocking, killing and running the environment adapter. Handing it to a browser writes a live
credential into that browser's history, and into whatever that browser syncs to other devices and to
a vendor. `report --open` is not the same case and is unaffected - it opens a local file whose path
contains no secret. `milestoner run --serve --open` therefore exits `1` and says why, rather than
ignoring the flag: a user who typed it wants the browser open and needs to know it will not happen
and what to do instead. Copying one URL out of the terminal is the whole difference, and it keeps
the key in one place the user chose.

## D-028 - The lock carries its holder from the first instant, because D-022 broke empty locks on sight (2026-08-20)

D-022's lock could be broken by the process that had just taken it. `openSync(file, "wx")` was the
atomic test-and-set, but it creates the file *empty*; the holder's pid landed on the next line. For
that instant the lock existed with no contents, and `breakIfStale` treated "unreadable or empty" as
nothing worth waiting for and deleted it on sight. The reasoning was inverted: an empty lock file is
the signature of a lock acquired microseconds ago, which is the one that most needs respecting. A
contender deleted it, took `wx` itself, and two processes ran the read-modify-write D-022 exists to
serialise; one update was silently lost. CI caught it once as
`concurrent registration from several processes loses no entry` on `ubuntu-latest / node 20` (run
32420272395, `run-1` lost out of six) - green on the other seven jobs, because the window is
microseconds and the suite mostly failed to lose. Three decisions close it.

**The lock becomes visible with its payload already in it.** The payload is written to a temp file
first and `linkSync(tmp, lockfile)` publishes it: a hard link lands whole or fails with `EEXIST`,
so on this path no contender can ever observe an empty lock. Rejected: keeping `wx` and writing
faster, which shrinks the window without closing it, and `renameSync`, which overwrites an existing
destination and so is not a test-and-set at all. On a filesystem without hard links (FAT and some
network shares), the first failed link drops the process to the old `wx`-then-write for good, and
correctness there rests on the next paragraph.

**A lock that cannot be read is honoured for a grace window, not deleted.** The window is keyed on
the lock file's own mtime, because the contender is a different process on each attempt and the
filesystem is the only party that saw the file appear; no contender has to remember anything across
attempts. Three seconds, not something tighter, because FAT-family filesystems round mtime to whole
seconds and the fallback path above is exactly where they show up. The cost is bounded and rare: a
holder that crashes inside the microsecond gap between `wx` and its write delays contenders by three
seconds, once, and only on filesystems where the fallback runs at all.

**The 5-second steal-and-run-unlocked fallback is gone.** D-022 said a run that stops because a lock
never cleared is worse than the race, and after `WAIT_MS` it deleted whatever lock existed and ran
the critical section unlocked - a second, deliberate way for two processes to end up inside. The
premise was wrong once the stale rules are trusted to do their job: a dead holder is broken at once,
a live-but-wedged one when its `at` passes 30 seconds, an unreadable lock when its mtime passes the
grace, so no failure that can be named leaves the lock standing for a minute. The deadline is now 60
seconds and reaching it means something the rules cannot name; only then does the caller proceed
unlocked, and it leaves the lock file in place, because deleting it is what would let a third
process in. Release is ownership-checked for the same reason: a holder that was broken as stale must
not, on finishing, delete the lock its breaker has since taken.

## D-029 - A transcript with nothing in it is a crash at any duration (2026-08-20)

`classifyInfraFailure` refused to look at the transcript size once a session had outlived
`infra.deathSeconds`, so an agent that worked for fifteen minutes and then died leaving fifteen
bytes was graded `incomplete` and charged. That happened to M03 of the v0.5 run: the session pushed
its branch, got a green eight-job matrix, then exited 0 with a transcript reading `Execution error`
and no `result.json`, and the engine charged one of three attempts for a milestone that had already
succeeded. The duration bound was guarding the instant-death rule, which is its job, and also
deciding whether a tiny transcript counts as evidence, which was never its job. Three decisions
separate the two.

**A second, lower threshold, not a dropped bound.** `infra.crashTranscriptBytes` (default 100 B)
marks the line below which a session that wrote no `result.json` is a `crash` whatever the clock
says; `tinyTranscriptBytes` (500 B) keeps its existing job inside `deathSeconds`. The bound is not
dropped from the 500-byte rule because 500 bytes is calibrated for a session that barely started: a
real failing session can end on a short closing message well under 500 bytes, and refunding those
would switch the attempt budget off for every quiet failure. Below 100 bytes there is no verdict,
no diagnosis and not one sentence of narration, so there is nothing a grader could charge. An agent
failure that legitimately says almost nothing is therefore refunded as a `crash` and retried, and
the one shape that small ever observed (`Execution error`, 15 bytes) is precisely the crash the
rule exists to refund.

**Above the line, no refund.** A session that ran an hour and left 4 KB with no `result.json` is an
agent that demonstrably ran and did not close, which is what the attempt budget measures: it stays
`incomplete`, "no result.json written", and is charged. The boundary is the byte count alone,
decided rather than accidental: below `crashTranscriptBytes` the transcript decides, above it the
existing rules decide (patterns and limits inside `deathSeconds`, the grader otherwise). Rejected:
a duration-and-size heuristic ("ran long and wrote little"), which needs two numbers whose product
means nothing and lands exactly on the quiet legitimate failures the budget exists for.

**The ceiling is the existing one, `infra.maxRetries`.** Thirty consecutive infrastructure failures
end the run with exit 1, and any session that produces a gradable verdict resets the counter. That
is enough because the refund requires all of: no supervisor kill (checked before classification
runs), no `result.json`, and under 100 bytes of output. A genuinely failing milestone exceeds 100
bytes with its first tool call, so reaching the ceiling means an agent that died thirty times in a
row without printing a line, which is an infrastructure condition, the thing the refund is for. The
worst case the rule adds is thirty refunded sessions and thirty short waits before
`infra-exhausted`, the same ceiling every other infra rule already had. Rejected: a separate,
smaller cap for crashes, a knob that distinguishes two flavours of the same "not the milestone's
fault".

## D-030 - Re-init refuses another run's protocol, and tags lose their slash (2026-08-20)

`milestoner init` writes the protocol with `writeFileIfMissing`, so scaffolding a new run over an
existing `.milestoner/` kept the old file, previous run's name included. This repository proved the
cost: `.milestoner/protocol.md` told sessions to tag `v04-plugin/<milestoneId>` while the run was
`v05-debt`, every v0.5 session read it, all of them followed the plan document instead, and nothing
anywhere reported that two authority documents disagreed about a concrete instruction. Three
decisions close it.

**A protocol naming a different run stops `init` cold.** It exits 1 before writing anything, names
both runs, and asks the user to bring the file in line - the run name in the header, the tag line
in its Git section - or delete it for a fresh template. The cost is one manual step on every
re-init over a finished run, paid by exactly the person who has to confirm the old rules still
apply to the new one. Rejected: warning and carrying on, because a warning above init's "Next:"
block is precisely the silence being closed - v0.5 showed that a wrong instruction survives being
technically visible; and rewriting only the run references, which edits a hand-owned file by
pattern match and fails badly on a rephrased header or on prose that mentions the old run
legitimately. A protocol whose header names no run at all cannot hand a session another run's
rules, so it is kept, with a warning that `init` cannot check it.

**The run name stays baked into the protocol body.** A protocol that said "this run" could never go
stale, but it would stop being a self-contained document a person can read without context, and the
tag instruction cannot be rendered at all without the name. Staleness is instead caught at the only
moment it can arise - an `init` over an existing file - by the refusal above.

**Tags are `<run>-<milestoneId>`, and the existing tags stay.** The old scheme's tag was the same
string a session naturally picks as a branch name: `v05/M03` existed as both, and
`git push origin v05/M03` failed with `src refspec matches more than one`. Tags now carry no slash
while the workflow's branches (`<run>/<id>`, `wip/<id>`) keep their slash namespace, so the two
cannot share a name; M06 had already tagged `v05-debt-M06` in exactly this shape before the scheme
was written down. `v05/M01` through `v05/M05` and `v0.5.0` are left alone: they are the recorded
rollback points cited by `state.json` evidence and the execution log, and renaming published tags
would rewrite pushed history a second time in one day to repair names nothing generates any more.

## D-031 - Three layers, and the middle one is the only one the engine writes (2026-08-21)

Recorded here on 2026-08-21, when `BRIEF.md` was removed. The framing predates every decision in
this file and was never written down as one, because it arrived as the genesis document's
architecture section rather than as a question anyone had to answer. Three documents cite it, so it
needs to survive the file it came from.

**The engine is generic, the protocol is templated, and milestone prompts are always hand-written.**
The engine is the product: state machine, session runner, infra-failure handling, supervisor
playbook, liveness heuristics, adapter interface. It knows nothing about any particular project. The
project protocol sits between them, generated once from a template by `init` and then owned and
edited by the user: commit conventions, where evidence goes, testing rules, the session ritual.
Milestone prompts are the third layer and the engine never generates them, silently or otherwise.

**That third layer is the deliberate friction, not an unfinished feature.** Writing an objective,
its tasks, its acceptance criteria and its exit by hand is what makes the evidence gate mean
anything: a criterion nobody wrote cannot be a criterion anybody checks. A generated prompt would
produce exactly the vague specification the gate exists to reject, and the run would pass its own
grading while building the wrong thing. It is also the stated difference from task-generating
loops, where an agent decides its own next task and therefore its own definition of done.

Rejected, and still rejected: a flow builder that generates prompts from boxes and arrows. The
argument for revisiting it, and the narrower version that edits ordering and titles while the prompt
files stay hand-written text, are in `docs/NEXT.md`. Superseding this decision is what that would
require, and it has not been superseded.

## D-032 - A planner skill that interviews, and `skill install` learns names (2026-08-21)

The bundle gains a second skill, `milestoner-planner`, and the question it had to answer first is
whether it survives D-031. It does, because the boundary D-031 draws is about who supplies the
substance, not who types the markdown. The engine still writes no prompts. The planner is an
authoring assistant with the user in the loop at both ends: it interviews ("what would you check by
hand to believe this is done?"), proposes the milestone breakdown as a table, and writes nothing to
disk before the user approves it. Its hard rules forbid inventing an acceptance criterion the user
has not confirmed - a criterion nobody meant is a criterion nobody checks - and its final checklist
enforces what the `milestoner lint` experiment in `docs/NEXT.md` item 3 would: at least one
criterion per milestone, each naming a written artifact, an exit section, one gate per milestone,
prompts self-contained. What D-031 rejected - a builder generating specifications on its own -
stays rejected.

Boundaries the planner inherits rather than invents: it may edit `state.json` only for milestone
titles, only while no runner is alive and the milestone is pending with zero attempts (D-006
otherwise stands); it reads `status --json` before touching anything, and a run in flight stops it;
and it never launches `milestoner run` itself - starting an unattended run spends the user's time
and tokens, so the command is handed over, not executed. `src/templates/planner.test.ts` pins the
approval-before-write sentence, the guard on `state.json`, and that the human-only commands are
never spelled runnable.

Distribution follows D-017 unchanged: one source in `src/templates/planner.ts`, shipped twice
(generated into `skills/` for the plugin, written by the CLI), drift-guarded by a test.
`milestoner skill install` now takes an optional name (`supervisor`, `planner`, or the full skill
names); with none it installs everything, and `--print` requires a name now that there are two. The
plugin ships a fifth command, `/milestoner-plan`, which passes D-018's admission test the same way
`/milestoner-init` does: in-session file work, not long-lived, not a decision reserved to a human
or to the supervisor.

## D-033 - The panel spans runs: one machine panel, brought up by the first run (2026-08-20)

D-025 built the registry and stopped short: "the panel deliberately does not span runs yet". This
closes that gap, and item 4 of `docs/NEXT.md` said what had to come first: the decision, because a
cross-run panel is one process acting on projects it was not started in. The precedent argued from
is D-027, which kept `--write` on the attached panel and refused only the one control that
conflicts with a live runner. The same shape holds here: every control the machine panel offers
already ends in a server-side guard (`/api/run/start` checks the target project's pulse and
refuses while a runner is alive), so the panel does not rely on its page to stay honest, and no
new write primitive is introduced - the machine panel calls the same handlers the project panel
always called, just resolved per request from a `root` parameter checked against the registry.

**A daemon owned by no run, found through `~/.milestoner/panel.json`.** The first `milestoner run`
on the machine spawns `serve --all --auto-exit` detached - for the same reason `/api/run/start`
spawns detached: the panel must not die with the run that happened to be first. The daemon binds,
then claims `panel.json` under the machine lock from D-025; when several runs start at once, one
daemon wins and the losers exit silently. A live pid does not defend an entry on its own - pids
are reused, and unlike the registry there is no per-project pulse to corroborate this file - but
the panel is an HTTP server, so the probe asks it: an entry whose pid is alive but whose port does
not answer with its token is a recycled number, and the claim goes through. Every run prints the
panel URL it found or started, and the runner re-checks on every loop pass, so a panel that died
overnight comes back with the next milestone rather than staying down until a human notices.

**It stays while runs are alive, plus ten minutes.** The daemon polls the registry (the cheap
form: entries, pulses and pids, no state.json loads) and exits once nothing has been alive for the
linger window, releasing `panel.json` ownership-checked like the state lock. Exiting the moment
the last run ends was rejected because it kills the panel exactly when its start control is the
point: between two runs, reading how the last one ended and relaunching it from the browser. The
alternative rejected in the other direction - staying the registry's full 24-hour retention - is a
daemon idling overnight to serve a page nobody has open; `milestoner runs` already answers the
morning question, and now names the panel URL when one is live.

**`--open` returns, with the key kept out of the browser.** D-027 refused `--open` because the URL
is the credential and browser history syncs to other devices and a vendor. That reasoning stands,
so the door is different: the CLI asks the panel to mint a single-use token (`POST /api/once`,
authenticated with the real key), opens `/auth?once=...`, and the panel exchanges it for an
HttpOnly cookie and redirects to a clean URL. What history keeps is a link that died on use; two
minutes and one use is all a once-token has. By default the browser opens only on the run that
spawned the daemon - the runs that join print the URL, because the tab is already open - and
`--open` / `--no-open` force either way. The attached `run --serve` panel keeps D-027's refusal:
it has no discovery file and no reason to grow this machinery when the machine panel is the
default path now.

**Read-write by default, unlike `serve`.** The attached panel needed `--write` because a human
typed the command and could type one flag more. The machine panel exists for the 3am intervention
- kill, steer, unblock are why it is up at all - and it is auto-spawned, so there is no command
line on which to opt in at the moment it matters. Its writes are gated exactly as D-020/D-027
gated them: loopback bind, Host allowlist, a generated key, Origin-checked mutations. A read-only
machine panel remains one command away: `--no-panel` on the run, `milestoner serve --all` without
`--write`.

The hub view (no `root`) lists every registered run with its health and progress; the per-run view
is the same page the project panel serves, with a switcher across the top fed by the same registry
listing. A `root` that stops resolving mid-stream falls back to the hub rather than going silent,
which is what a run expiring out of the registry looks like from an open tab.

**The panel remembers what it watched, because D-025 deliberately forgets it.** A clean exit
removes the run's registry entry, which is right for the file - a clean exit leaves nothing behind -
and wrong for an open tab: the run would vanish from the hub at the exact moment its outcome is
the thing worth reading, and the ten-minute linger would be minutes of an empty page. So the
machine panel keeps an in-memory record of every run it has seen registered and goes on
summarising the missing ones from each project's own `state.json`, as `complete` or `gone`,
for as long as the panel process lives. The memory dies with the daemon, which is the point: it is
a courtesy to whoever is watching, not a second registry, and D-025's semantics are untouched.

## D-034 - The plugin channel is retired; the CLI writes the skills, and that is the one channel (2026-08-21)

v0.4 made the repository a Claude Code plugin beside the npm CLI: manifests under
`.claude-plugin/`, five slash commands under `commands/`, the skills mirrored into `skills/` by a
generator, a version sync script, a drift-guard test per copy, and a CI job for the manifests
(D-002, D-018, D-019). All of it is removed. `milestoner skill install` (now with `-g` as the
short `--global`) is the only way the skills reach a machine.

The observation that ends it: the plugin could not do anything by itself. Every slash command and
both skills shell out to the `milestoner` binary, which only the npm install provides, so
"install the plugin" was never a real alternative first step - it was a second install a user
could only perform correctly after the first one, and a second copy of every artifact the repo
already ships. What the channel cost was real, though: two manifests that had to agree with
package.json (a sync script, a check script, a test), a generated `skills/` tree that had to
agree with `src/templates/` (a generator and a drift test per skill), a CI job, and an install
section that had to explain why the optional path did not work alone.

The slash commands go with it. `/milestoner-status` and friends were thin prose over CLI calls;
the two things with real content, the supervisor playbook and the planner interview, are the
skills, and they survive unchanged where they always actually lived: `src/templates/`, written by
the CLI.

Supersedes the plugin half of D-002 and all of D-018/D-019 (their reasoning about what a command
may expose - no runnable `unblock`/`steer`, `state.json` only behind a guard - lives on in the
skill templates and their tests). Reversal is cheap if a reason appears: the manifests are in git
history, and nothing in the engine grew a dependency on their absence.

## D-035 - `milestoner lint` checks form mechanically, and judgement stays with the planner (2026-08-21)

This is the experiment `docs/NEXT.md` item 3 describes and D-032 refers to: before a structured
prompt editor is even considered, a linter measures whether hand-written prompts actually fail the
form rules in practice. The lint core is a pure module, `src/lint.ts`: plain data in, typed
findings out, no filesystem, so every rule is a unit test.

**The linter checks form, never substance.** Every rule is mechanically decidable from the text: a
prompt file exists, scaffold placeholders are gone, an objective and acceptance criteria are
present, each criterion names an evidence artifact, the exit section names the `<run>-<milestoneId>`
tag (D-030's scheme), no prompt file is orphaned, the protocol header names this run (the
convention D-030's re-init refusal already parses), and at least one liveness path is configured.
Whether a criterion is *meaningful*, whether a prompt is self-contained, whether one milestone
carries two unrelated gates - that is judgement, and judgement stays in the planner interview
(D-031/D-032), where a human confirms every criterion.

**Two severities, split by what they say about the run.** A milestone whose prompt is missing,
still scaffold, or short of criteria, evidence notes or an exit tag cannot be graded, so those are
`error`, attributed to the milestone. An orphaned prompt, a protocol naming the wrong run or none,
and an empty liveness list degrade the run around the milestones without making any one of them
ungradable, so those are `warning`, attributed to the run.

**The gating plan.** `milestoner run` will refuse to start while a pending milestone carries
errors; `--no-lint` escapes the gate, because the linter is younger than the prompts it judges and
a false positive must not strand a run a human already reviewed. Warnings never block anything.
Done and blocked milestones never block a run either: their prompts already did their job.

Rejected: heuristics for "unrelated gates" and "not self-contained". Both were named in the
original sketch and both are semantic judgements wearing a mechanical costume - any proxy
(keyword overlap, section counts, prompt length) would reject good prompts and pass bad ones,
and D-031's whole argument is that the substance of a prompt is a human's to supply and to check.
The planner's checklist covers them conversationally, which is where they can be argued with.

## D-036 - The model is a per-milestone choice, made when the run is planned (2026-08-22)

`--model` pinned one model to a whole run, which is the wrong grain for the way a plan is actually
written: the mechanical milestones (scaffolding, a config key, a doc pass) do not need what the hard
ones need, and the difference is known at planning time, not at 3am. `models` in
`.milestoner/config.json` maps a milestone id to the model its session runs on, defaulting to `{}`.

**A flat map keyed by milestone id, not a field on the milestone.** `state.json` is the engine's, and
the engine merges results into it while a session is alive; a model belongs to the plan, so it lives
in the config, which is the file a human edits. The map is also the only shape that reads as one
thing: `{"M03": "opus", "M06": "opus"}` is the whole decision on one line, where a `model` field
spread across six milestone entries is not.

**Resolved at each session launch, not once at startup.** The agent pool is built before the loop,
so the previous `--model` handling could mutate `config.agent.model` once and be done. A per-milestone
model cannot: the resolution moved into the launch, where the milestone is known. The side effect is
that editing the map mid-run applies from the next session, which is the behaviour a long run wants.

**Precedence, and the one place it stops.** The run-level override (`--model`, or the panel's start
field) beats the map, which beats `agent.model`. All three concern the primary agent only: a fallback
agent keeps its own `model`, because model names are not interchangeable across agents and `opus`
means nothing to Codex. That is the same reason `fallbackAgents` entries carried their own `model`
from the day the pool existed.

**No validation against a list of names.** Model names are free text everywhere in this engine, as
agent commands are: the engine knows no agent and no model by name. The one mechanical check worth
making is that a key names a milestone this run has, which is a `lint` warning (`orphan-model`) in
D-035's terms - the run around the milestones is degraded, no single milestone is ungradable.

Rejected: a `model` field on each milestone in `state.json` (the engine's file, and a plan spread
over six places); and validating names against a known list (it would need updating with every
provider release, and would reject a model that exists).

## D-037 - A projects file, so the panel knows a project no runner is announcing (2026-08-22)

The machine panel's listing came from two places: the registry, which holds live runners plus a day
of corpses (D-025), and the panel process's own memory of runs it watched (D-033). Both are keyed on
a runner having existed recently. After a reboot, a project whose run is finished, or never started,
is invisible to the panel until someone types `milestoner run` in a terminal - which is the exact
dependency the panel is meant to remove. `~/.milestoner/projects.json` records where the CLI has
worked: one entry per directory, most recent last, written by `init` and by every command that
resolves a project.

**A remembered list, not a scan.** Walking the disk for `.milestoner/` directories was rejected in
D-025 and is still rejected: it is slow, it reads places the user did not point us at, and it finds
directories nobody has touched in a year. The CLI already knows the answer at the moment it matters,
because it just resolved the project root to do real work. Recording it costs one write.

**Nothing is ever pruned.** An entry whose directory is gone, or which no longer holds a readable
run, is skipped by the panel in silence - the same tolerance `listRuns` has - but it stays in the
file. The registry prunes because an entry there is a claim about a process, and a false claim is
worse than none; an entry here is a claim about a path, and a path that is unreachable today is an
unmounted share or a laptop's external disk tomorrow. Forgetting it would be irreversible and
silent, where keeping it costs a line of JSON. Deleting the file is the way to forget, and the next
command in a project puts that project back.

**`unknown`, not `gone`.** A project the file alone knows about is summarised from its own
`state.json` like a deregistered run, but an unfinished one reports `unknown`. `gone` means a runner
died, and the hub counts those into "runner(s) hung or gone" and turns its verdict red. A machine
with four idle projects would have reported four emergencies every morning.

**Best-effort, like the registry.** Recording is serialised with the machine lock and swallowed on
failure. A convenience across projects must never become a precondition for one, so a read-only home
directory costs the panel a listing and the command nothing.

Rejected: scanning the disk (above); pruning dead entries on read (above); and putting the paths in
`runs.json`, which would give one file two retention rules and make "is this run alive" and "have I
worked here" the same question, which they are not.

## D-038 - The panel scaffolds a project by path, and why that is not a new hole (2026-08-22)

`init` was the one step of the panel-only workflow that still needed a terminal. `POST /api/init`
closes it: the hub takes a directory path, an optional run name and a milestone count, and calls the
same `init()` the CLI calls. The panel can now create the run it will later start, steer and unblock.

**Accepting a filesystem path over HTTP is the part that needs arguing.** It is a new shape of
request - every other route names a project the listing already knows, and this one may name a
directory nothing has heard of - but it is not a new capability. The layers it arrives through are
unchanged and none of them is relaxed: the server binds `127.0.0.1` and that is not configurable,
every request carries the generated key compared in constant time, the `Host` must be a loopback
name, a POST must carry this exact server's `Origin`, and a panel without `--write` answers 403
before the body is even read. What gets through all of that is the local user holding the key, and
that user can run `milestoner init` in any directory they like. D-027 already settled the larger
version of this question - a write-enabled panel starts an agent with
`--dangerously-skip-permissions` and runs `attendCommand` through a shell, so it is a remote code
execution endpoint by construction and is built on that assumption. Writing a directory of Markdown
and JSON is strictly less than what the start button already does.

**No sandbox, no allowlist of directories.** A path allowlist would have to be configured somewhere,
and the only person who could configure it is the person already holding the key. It would buy
nothing against the threat that matters (a stolen URL, which owns the machine through `start`
anyway) and cost the workflow the thing it is for: scaffolding a project the panel has never seen.
What the handler does instead is refuse anything ambiguous. The path must be absolute, because a
relative one would resolve against the panel daemon's working directory - which is wherever the
first run happened to start it, and is nobody's intention. It must already be a directory, because a
typo that creates a tree is worse than a typo that is refused. `milestones` takes the same 1-99
bounds `cli.ts` puts on `--milestones`, and `force` must be an explicit `true`: defaulting it would
turn a re-scaffold into a silent overwrite of a config someone edited.

**The refusals are `init`'s, not a second set.** The handler validates the body and nothing else. The
existing-config refusal and D-030's protocol refusal come back as `init`'s own messages, so the
browser reads what the terminal would have read; `init` now returns them beside its exit code rather
than only printing them. The two cases are distinguished for the page's benefit: an existing config
is answered by `force`, and the hub surfaces a force checkbox after that refusal and only after it,
while a protocol naming another run is not, so nothing offers a checkbox that cannot help. A second
implementation of those rules in the server is the drift D-030 was written to prevent.

**Machine scope only.** The form lives on the hub, and a panel serving one project has no hub, no
listing to add to and no projects file in its scope; there it answers 404. On success the new root
goes into `~/.milestoner/projects.json` (D-037), which is what puts the project in the hub listing on
the very next tick with no CLI command run anywhere.

Rejected: reimplementing the scaffold in the server to get structured errors (two sets of rules, one
of them untested against the CLI's); a path allowlist (above); creating the directory when it is
missing (a typo becomes a tree); and defaulting `force` to true so the form always works (it would
overwrite a hand-edited config on a double click).

## D-039 - One report renderer, and only the served copy knows a panel exists (2026-08-22)

[D-015](#d-015---the-report-is-one-self-contained-html-file-generated-on-demand-2026-08-19) made the
report a single self-contained file, and [D-020](#d-020---the-local-web-panel-superseding-the-rejection-in-d-015-2026-08-19)
gave the panel a live view that serves that same renderer at `GET /api/report`. Served, it was a
dead end: the link on the panel opens in the same tab and the report had no way back. The fix has to
survive both consumers at once, because there is one renderer and the file must keep travelling.

**The difference is one input, supplied by the server.** `buildReport` takes an optional
`panelHref`. `reportHtml` passes the panel view the request came from; `milestoner report` passes
nothing, so the file on disk renders no link and no note about a panel, and the existing test that
it carries no external asset is joined by one asserting it carries no anchor at all. Rejected: a
boolean "served" flag with the URL assembled inside `report.ts`, which would put the panel's routing
in the renderer that must not depend on a panel; and a second renderer for the served case, which is
two files to keep honest for one link.

**The link carries exactly what the report's own URL carried, and nothing more.** `root` when a
machine panel named one, `token` when the caller used one. A report reached through the cookie that
[D-033](#d-033---the-panel-spans-runs-one-machine-panel-brought-up-by-the-first-run-2026-08-20)'s
once-token exchange sets links to `/`, so the key is never written into a page that did not arrive
with it, and the cookie authenticates the way back. Embedding the key unconditionally was rejected
for the reason D-033 refused `--open` in the first place: the URL is the credential, and browser
history syncs.

**The served copy also says what it is.** One line under the headline: the run's archival snapshot,
the same file `milestoner report` writes, made to be kept or sent on, where the panel is the live
view. The panel/report split is a real question for anyone who reaches one from the other, and
answering it in the artifact is cheaper than answering it in the guide alone.

## D-040 - The transcript streams, and the byte rules learn to read it (2026-08-29)

The panel's "watch the live transcript" opened a file that was empty for the whole session and
filled in at the end. That was not a panel bug: with the default `--output-format text`, a headless
`claude -p` prints its answer once, on exit, so there was nothing to watch. The fix is one argument,
`--output-format stream-json --verbose` (the CLI refuses the first without the second), and it lands
squarely on the one thing in the engine that reads a transcript's size for meaning.

**The preamble is not evidence.** A stream-json session opens with a `system`/`init` event listing
every tool, slash command, agent and path available to it. Measured on a session that did nothing
but answer `ok`, that line is 4029 bytes of a 7186-byte transcript, against `tinyTranscriptBytes` of
500 and `crashTranscriptBytes` of 100. Left alone, the switch would have retired
[D-029](#d-029---a-transcript-with-nothing-in-it-is-a-crash-at-any-duration-2026-08-20) silently:
every session, however instantly it died, would have cleared every threshold and been charged an
attempt for an infrastructure failure. So `readTranscriptEvidence` weighs what the agent produced
rather than what the file holds, discounting `system`, `result` and `rate_limit_event`. A plain-text
transcript has none of those, weighs exactly what it always did, and every existing rule and
threshold keeps its calibration - which is the point of fixing the measurement rather than retuning
the numbers per project.

**The preamble is not searchable either.** `infraFailurePatterns` contains `not logged in` and
`usageLimitPatterns` contains `429`. The init inventory carries the description of every skill and
slash command installed on the machine, so leaving it in the searched text meant any session under
`deathSeconds` could be classified from somebody else's prose. It is dropped from the text. The
`result` envelope keeps its words, because a failing session's closing words are where the failure
names itself, but not its counters: it is a kilobyte of `total_cost_usd` to seventeen digits, token
totals and hex uuids, and `429` is a `usageLimitPattern`. Only `result`, `subtype` and
`api_error_status` are searched, which is where a real 429 arrives anyway.

**A reported quota outranks a guessed one, at any duration.** `rate_limit_event` carries a status
and an epoch `resetsAt`. That is the agent stating the quota is gone, not a substring suggesting it,
so it is checked before the patterns and outside the `deathSeconds` bound they sit behind: a limit
reached forty minutes in explains a missing `result.json` exactly as well as one that was gone at
launch. `wroteResult` still outranks it - a session that finished the work is never refunded.

Only `rejected` is the quota being gone, and the check is an allowlist rather than "anything but
allowed". The CLI emits three statuses, and the third is `allowed_warning` - "you're close to your
usage limit" - which a session runs straight through. Read as exhaustion it refunds the attempt and
sleeps until `resetsAt`, five hours of a run that was never rate limited, and it fires exactly when
milestoner is being used: deep into a long night. The cost of the allowlist is that a future status
meaning "gone" would be missed and charge one attempt. One attempt against five hours is the trade
worth taking. `overageStatus` lives in the same object and answers a different question; it is not
read. The last event wins, so a quota rejected early and allowed again is not what ended the
session.

**It streams by event, not by token.** Sampling the file every 1.5s through a real session: 2562 B
at 1.5s (the init inventory), 2872 B at 3s, unchanged at 4.5s, 6s and 7.5s while the model wrote,
then 7431 B at 9s when the assistant message and the result landed together. A turn appears when it
completes. That is worth stating because "streams" invites the question, and because it bounds what
the panel shows: a long generation or a slow tool call is a still frame, not a stall.

Rejected: `--include-partial-messages`, which would stream token deltas as `stream_event` lines. It
buys a smoother panel and costs a transcript inflated by an order of magnitude, every delta counted
as work by `readTranscriptEvidence` - the exact measurement this decision just went to the trouble
of fixing. Anyone who sets it themselves gets that inflation; it makes infra classification less
likely to fire, never more, so it charges an attempt rather than refunding one falsely.

**Liveness still does not watch the transcript.** The old reason is gone; the rule is not, and it is
now better founded. A transcript sits still through a long generation and ticks over steadily while
an agent narrates a retry loop it will never escape. Neither is a signal. A watched path's mtime
moves only when something was done. [D-004](#d-004---observability-status-plus-a-pulse-block-in-v01-2026-08-18) carries a note pointing here.

**One parser, because there are now two readers.** The panel renders the transcript for a person and
`milestoner transcript` renders it for a supervisor, which is what makes a streaming transcript worth
having: an agent that can see what the session is doing can say *why* it killed it rather than
quoting a timer. Two readers of one format is two places to teach every event type the harness adds,
so `src/transcript.ts` is the only thing that knows the shape. `/api/transcript` serves prose and the
page carries no decoder - a test asserts it never grows one back.

Nothing in it is agent-specific by construction. A line without a top-level `type` is not an event,
so a plain-text transcript and NDJSON of another shape (`codex exec --json` nests its type under
`msg`) come back byte-for-byte as written, which for an agent that already speaks prose is the right
answer. Following stops off the pulse rather than off the file's contents, for the same reason: "is
a session still writing to this" is the engine's question and it holds for every agent, where
sniffing for a `result` event held for one.

Rejected: raising `tinyTranscriptBytes` and `crashTranscriptBytes` past the preamble, which trades a
universal constant for a number that has to be measured per project, since the inventory's size is
whatever that machine has installed; narrowing the `429` pattern, which would miss the raw API error
it exists for while leaving every other pattern exposed to the same inventory; and leaving the
default at `text` and having the panel say the transcript arrives at the end, which is an accurate
label on a button worth nothing.

## D-041 - The engine checks a done itself before it believes it (2026-12-13)

D-007 made evidence a gate, and the README described that gate as "the marker moves only when the
session's claim and the evidence it left behind agree". The code did less: `gradeResult` downgraded
a `done` whose `evidence` array was empty, and accepted any other. `["it works"]` closed a milestone
with four acceptance criteria. Every check that gave the evidence meaning lived in the protocol, as
instructions to the same session whose claim was being graded. The twenty-two first-attempt closes in
NEXT.md measured how readily a session wrote `done`; nothing in the engine could have told them from
twenty-two correct milestones.

Three checks now run between the claim and the state change, cheapest first, and a failure in any of
them grades the attempt `incomplete`, consumes it, and stops the checks after it:

1. **One evidence line per criterion.** The runner counts the criterion bullets in the
   `## Acceptance criteria` section of the prompt the session was launched against, with the same
   parser `lint` uses, and a `done` with fewer lines is a retry. A count of zero (no section, which
   only `--no-lint` lets through) falls back to the non-empty rule. Fewer lines is the only thing
   counted: the engine cannot tell that line three is about criterion three, and pretending to would
   be a regex that fails a correct session on its wording.
2. **The tag exists.** `lint` already refuses a prompt whose `## Exit` does not name
   `<run>-<milestoneId>`, and the protocol template tags every green milestone, so every run that
   passes lint has promised the tag. `git rev-parse --verify refs/tags/<tag>` checks the promise.
   On by default (`verify.requireTag`), and skipped outright when the project is not inside a git
   work tree or git is not installed: a project with no repository never had a tag to promise, and
   failing every `done` there would burn the run's attempts on a check it could not pass.
3. **The project's own command passes.** `verify.command` is a shell command line, run in the
   project root with `{{milestoneId}}` and `{{run}}` substituted, and exit 0 confirms the claim.
   `verify.milestones` replaces it per milestone id, `null` skipping it for that one. Its output goes
   to `<transcript>.verify.log` beside the session's transcript, a `verify.timeoutSeconds` (default
   1800) ends it and its whole process tree the way a session is ended (D-026), and a hard stop while
   it runs leaves the milestone `in_progress` exactly as a hard stop during the session does. Off by
   default, because the only command worth running is one the user named; the planner skill asks.

**Why a refused claim consumes the attempt.** Infrastructure is refunded because it says nothing
about the work (D-008). A refuted `done` says exactly one thing about the work, that it is not done,
which is what an attempt is charged for.

**Why the retry is told.** The next kickoff carries one line naming the last graded attempt's
`detail` when it was `incomplete` - the count, the tag or the command, with the log path. It is
inlined for the reason steering is (D-014): a session that never learns why its claim was refused
repeats it. Infrastructure records are skipped when finding that attempt; they say nothing about the
work either.

**Why the session's pid is cleared first.** The pulse's `agentPid` names a process that has exited by
the time the checks run, and pids are recycled. `milestoner kill` acts on that pid, so it is set to
`null` and the pulse's last event to `verifying` before the command starts. The supervisor skill
learned the event: there is no session to kill, and the command ends itself.

Rejected: matching evidence lines to criteria by their `AC<n>` prefix, which the protocol suggests
but nothing requires, and which would make the gate a spelling test. Checking that the paths an
evidence line names exist, which needs the engine to parse free prose for paths and gives a session
that knows the rule a file to touch. Running the project's tests by default, `npm test` or a guess
at one: a wrong guess fails every milestone of a run that was working, and the right command is a
question only the user can answer. Making the checks the supervisor's job: it wakes every ten
minutes, runs on a different budget, and is not there for a run started without it.

## D-042 - A run survives the night on its own (2026-12-23)

A fake agent acting out seven overnight failures found five the engine handled badly. Four are fixed.

**An API outage is refunded at any duration.** The text patterns sit behind `deathSeconds` and did not
name a 529, so three quick failures blocked the milestone. The closing `result` event states the
failure, so it is read there, like a reported quota (D-040). 400 and 413 stay charged: they are the
request being wrong, and refunding them would repeat it thirty times. The wait doubles to 15 minutes
because thirty one-minute retries covered only half an hour.

**The engine ends a silent session itself.** That was the supervisor's rule 4, and a run started
without a supervisor had nobody. Output counts here although it is not a liveness signal: D-040 keeps
the transcript out because it ticks over for a stuck agent, and this limit only asks whether anything
moves at all. An agent that has printed nothing and has no watched paths is never judged, since it
looks the same working as hung. Time is summed in steps, so a suspended laptop does not wake up to a
killed session. The attempt is consumed, as for `milestoner kill`.

**The agent's exit ends the session, not its pipes closing.** What it left behind is reported and left
alone: it may be a dev server the next milestone wants.

**state.json is put back after each session.** Comparing with a snapshot was chosen over making the
file read-only, which an agent with a shell undoes, and over moving it out of the tree, which breaks
every reader. An added milestone and an unblocked one survive, because a user may do both mid-session.

Not fixed: a session that weakens the tests `verify.command` runs. The command belongs to the tree the
session is there to edit, and any rule about which files it may touch would refuse correct work.

## D-043 - Spend caps, and a cost that can be unknown (2026-12-23)

One real session spent $63.65, wrote no result, and was graded incomplete. Passing the agent its own
cap through `agent.args` did not help: the engine read the cut as "no result.json written" and
retried, so a cap was worth itself times `maxAttempts`.

**A session cut at its cap blocks.** It would be cut at the same place again, and whether to raise the
cap or split the milestone is the user's call. A result written before the cut is graded as usual.

**The run cap stops the run and charges nothing.** The money ran out, not the milestone's chances. The
total is summed from the attempt history, so a relaunch cannot reset it. What is left becomes the last
session's cap, because checking only between sessions would overshoot by a whole one.

**The agent enforces the session cap.** Its price table is its own; an engine copy would go stale. So
the flag is config, `budgetArgs`, known only for `claude`. An agent without it is warned about at start.

**No figure is "unknown", never zero.** A total that adds a killed session as free is wrong in the
direction that hurts. Claude's figure is a running total, so the last closing event is the session.

`panel.json` is now written `0600`. It holds the key, the key runs commands as its user, and the default
mode let every other account on a POSIX machine read it.

Both caps are off by default: the right number depends on the model and the project.
