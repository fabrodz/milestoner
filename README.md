<p align="center">
  <img src="https://raw.githubusercontent.com/fabrodz/milestoner/main/docs/assets/logo.jpg" alt="Milestoner" width="500">
</p>

<p align="center">
  <strong>Give a coding agent hours of work. Wake up to results you can check.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/milestoner"><img src="https://img.shields.io/npm/v/milestoner?color=cb3837&logo=npm" alt="npm"></a>
  <a href="https://github.com/fabrodz/milestoner/actions/workflows/ci.yml"><img src="https://github.com/fabrodz/milestoner/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="https://github.com/fabrodz/milestoner/releases"><img src="https://img.shields.io/github/v/release/fabrodz/milestoner" alt="Release"></a>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/node/v/milestoner" alt="Node version">
</p>

<p align="center">
  <a href="#how-it-works">How it works</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#while-it-runs">While it runs</a> ·
  <a href="#commands">Commands</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="https://github.com/fabrodz/milestoner/blob/main/docs/GUIDE.md">Full guide</a>
</p>

milestoner is a command-line tool that runs a long plan with a coding agent while you are away. You
split the plan into milestones. It gives each one a fresh agent session, checks the result, and
retries, moves on, or stops and tells you what it needs.

It works with Claude Code by default, and with any agent you can start from a command line.

## How it works

<p align="center">
  <img src="https://raw.githubusercontent.com/fabrodz/milestoner/main/docs/assets/pipeline.svg" alt="The pipeline. Input: milestone prompts, a protocol and a config. The engine picks a milestone, launches a fresh agent session, the session claims a result, the engine checks it, and the loop repeats. Output: tagged work, evidence and a report, or a stop with a diagnosis." width="1000">
</p>

### What goes in

Everything lives in a `.milestoner/` folder inside your project. `milestoner init` creates it.

| You write | What it holds |
| --- | --- |
| `prompts/M01.md`, `M02.md`, ... | One milestone each: the goal, the tasks, and acceptance criteria that name their evidence. |
| `protocol.md` | The rules every session reads first: how to run the tests, how to commit, when to stop. |
| `config.json` | Which agent to run, the command that verifies its work, and what it may spend. |

### What happens to each milestone

A session ends by writing `result.json`, its own claim about the work. The engine never takes a
`done` at its word:

<p align="center">
  <img src="https://raw.githubusercontent.com/fabrodz/milestoner/main/docs/assets/gate.svg" alt="A claim of done passes three checks in order: evidence for every criterion, the git tag, and your verify command. A failed check spends an attempt and a new session retries. A blocked session stops the run. An infrastructure failure is retried without spending an attempt." width="1000">
</p>

The tag check applies when the project is a git repository, and the last check when you set
`verify.command`. A milestone gets three attempts by default.

### What comes out

| You get | Where |
| --- | --- |
| The work, committed, with a tag to roll back to | your git history, `<run>-M01`, `<run>-M02`, ... |
| The evidence for every criterion, and every attempt | `.milestoner/state.json` |
| The decisions the agent made without you | `.milestoner/decisions.md` |
| The whole night on one page: timeline, retries, evidence, estimated cost | `milestoner report --open` |
| If it got stuck: the symptom, what was tried, and what you need to do | `milestoner status` |

<p align="center">
  <img src="https://raw.githubusercontent.com/fabrodz/milestoner/main/docs/assets/report.png" alt="A run report: five of five milestones done in 6 hours 20 minutes, with a timeline that shows one refused attempt and one usage-limit wait" width="860">
</p>

<p align="center">
  <sub>The report of a five-milestone run (sample data). M02 was refused once and retried. M03 waited out a usage limit.</sub>
</p>

## Quick start

You need Node 20 or later and an agent on your PATH, already signed in. It runs on Windows, macOS
and Linux.

```sh
npm install -g milestoner
cd your-project
milestoner init --run my-run --milestones 5
```

**Write the plan.** Fill in the prompts and the protocol by hand, or have Claude interview you and
draft them for your approval. Install the planner skill, then ask for it in a Claude Code session:

```sh
milestoner skill install planner
# in Claude Code: "Use the milestoner-planner skill to plan this run."
```

**Check it and start it:**

```sh
milestoner lint      # finds unfinished prompts and criteria with no evidence
milestoner run       # works through the milestones, and opens the web panel
```

If a milestone blocks, fix what the diagnosis asks for, then `milestoner unblock M03` and
`milestoner run`. The run continues from there.

The [step-by-step guide](https://github.com/fabrodz/milestoner/blob/main/docs/GUIDE.md#quickstart-your-first-run)
covers a first run from start to finish, with a complete example prompt.

> [!WARNING]
> By default the agent runs with `--dangerously-skip-permissions`, because nobody is there to answer
> a prompt. During a run it can read, change and delete anything your user account can.
> Commit and push before you start, and use a VM, a container or a separate account for projects you
> do not trust. [What you are agreeing to](https://github.com/fabrodz/milestoner/blob/main/docs/GUIDE.md#what-you-are-agreeing-to)
> explains how to narrow this.

### Is it a good fit?

| Good fit | Poor fit |
| --- | --- |
| Hours of work that split into 3 to 15 parts | A task that fits in one prompt |
| Each part ends in something a command can check | Results only you can judge by looking |
| You know what "finished" means | You are still exploring what to build |

## While it runs

| You want to | Use |
| --- | --- |
| See progress and whether it is alive | `milestoner status` |
| Read what the agent is doing right now | `milestoner transcript` |
| Do everything from a browser | the web panel, which opens with the first run |
| Correct the course without stopping | `milestoner steer "prefer the simpler fix"` |
| Restart a stuck session | `milestoner kill --reason "no test output for 40m"` |
| Add work to the plan | `milestoner add --title "Export to CSV"` |

**The web panel** shows every run on the machine and does what the commands do. It listens on
`127.0.0.1` only, and its URL carries a key. Treat that URL like a password: the panel can start
agents and run commands as you.
[How the panel is secured](https://github.com/fabrodz/milestoner/blob/main/docs/GUIDE.md#what-you-are-running).

**The supervisor** is optional: a Claude session that looks at the run every ten minutes. It can
restart a stuck session or a dead runner, and it reports to you. It never edits your code and never
clears a block.

```sh
milestoner skill install supervisor
# in Claude Code: /loop 10m Use the milestoner-supervisor skill to perform one supervision cycle.
```

## Commands

| Command | What it does |
| --- | --- |
| `init` | Create `.milestoner/` with a config, a protocol template and prompt skeletons |
| `add` | Append a milestone, even during a run |
| `lint` | Check the prompts, the protocol and the config before spending a session on them |
| `run` | Work through the milestones until the run is complete or blocked |
| `status` | Show milestones, attempts, and whether the run is alive |
| `runs` | List every run on this machine |
| `transcript` | Show what the current session is doing |
| `steer` | Give a correction to every session launched from now on |
| `unblock` | Put a blocked milestone back in play once you have fixed the cause |
| `kill` | End a stuck session; the runner starts a new one |
| `attend` | Run your own script to unstick the environment, such as a frozen editor |
| `report` | Write the run as a single HTML file |
| `serve` | Open the web panel by hand |
| `skill install` | Install the planner and supervisor skills for Claude Code |

Exit codes: `0` ok, `1` error, `2` needs you. Every flag is in the
[command reference](https://github.com/fabrodz/milestoner/blob/main/docs/GUIDE.md#command-reference).

## Configuration

`init` writes a working `.milestoner/config.json`. These are the parts of it worth setting before a
long run:

```json
{
  "verify": { "command": "npm test" },
  "liveness": ["src", "tests/results"],
  "budget": { "sessionUsd": 20, "runUsd": 100 },
  "models": { "M03": "opus" }
}
```

| Setting | Why it matters |
| --- | --- |
| `verify.command` | The engine runs it after every `done`. Without it, "the tests pass" is only the agent's word. |
| `liveness` | Paths that change while work is happening. This is how a slow session is told apart from a stuck one. |
| `budget` | Caps on what one session and the whole run may spend, as estimated by the agent. Off by default. |
| `models` | A model per milestone, so you can keep the expensive one for the hard parts. |

To use Codex or another agent, change `agent.command` and `agent.args`. You can also list
`fallbackAgents` to take over when the first one reaches its usage limit.
[Agent recipes](https://github.com/fabrodz/milestoner/blob/main/docs/GUIDE.md#running-a-different-agent) ·
[Every setting](https://github.com/fabrodz/milestoner/blob/main/docs/GUIDE.md#configuration-reference)

## Documentation

| | |
| --- | --- |
| [User guide](https://github.com/fabrodz/milestoner/blob/main/docs/GUIDE.md) | Walkthrough, reference, recipes, troubleshooting and known limits |
| [Changelog](https://github.com/fabrodz/milestoner/blob/main/CHANGELOG.md) | What changed in each version |
| [Design decisions](https://github.com/fabrodz/milestoner/blob/main/docs/DECISIONS.md) | Why it works this way, and what was rejected |
| [What is next](https://github.com/fabrodz/milestoner/blob/main/docs/NEXT.md) | Open work, in order |

## Development

```sh
git clone https://github.com/fabrodz/milestoner.git
cd milestoner && npm install
npm run typecheck && npm test && npm run build
npm link    # puts your build on PATH as `milestoner`
```

milestoner was built with itself: versions 0.4 to 0.6, 0.8 and 0.9 were milestoner runs, and
several of its bugs were found that way.

## License

MIT. See [LICENSE](https://github.com/fabrodz/milestoner/blob/main/LICENSE).
