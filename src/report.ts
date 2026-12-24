import { formatUsd, runCost, sumCost } from "./cost.js";
import { summarize } from "./state.js";
import type { AttemptRecord, Milestone, RunState } from "./types.js";

export interface ReportInput {
  state: RunState;
  /** The configured attempt budget: the report must not infer it from what happened to be spent. */
  maxAttempts: number;
  runLog: string[];
  supervisorLog: string[];
  generatedAt: Date;
  /**
   * Where the panel that served this report lives. Set only by the server: the file `milestoner
   * report` writes has no panel to go back to, so it renders no link and stays self-contained.
   */
  panelHref?: string;
}

const OUTCOME_LABEL: Record<AttemptRecord["outcome"], string> = {
  done: "done",
  blocked: "blocked",
  incomplete: "incomplete",
  "infra-failure": "infrastructure",
};

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** A session with no figure is named, never added up as free. */
function costText(cost: { usd: number; unknown: number }, sessions: number): string {
  if (cost.unknown === sessions) return "no data";
  return cost.unknown ? `${formatUsd(cost.usd)} + ${cost.unknown} unknown` : formatUsd(cost.usd);
}

function attemptsOf(state: RunState): AttemptRecord[] {
  return state.milestones.flatMap((m) => m.history);
}

function stamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ");
}

function clock(ms: number): string {
  return new Date(ms).toISOString().slice(11, 16);
}

interface Window {
  from: number;
  to: number;
}

/** One attempt placed on the clock. `end` is null when the record carries no usable end stamp. */
interface Segment {
  attempt: AttemptRecord;
  start: number;
  end: number | null;
}

function segmentsOf(milestone: Milestone): Segment[] {
  const placed: Segment[] = [];
  for (const attempt of milestone.history) {
    const start = Date.parse(attempt.startedAt);
    // Without a start there is nowhere on the clock to put the bar at all.
    if (!Number.isFinite(start)) continue;
    const end = Date.parse(attempt.endedAt);
    placed.push({ attempt, start, end: Number.isFinite(end) ? end : null });
  }
  return placed;
}

function runWindow(state: RunState, now: Date): Window {
  const segments = state.milestones.flatMap(segmentsOf);
  const stamps = segments.flatMap((s) => (s.end === null ? [s.start] : [s.start, s.end]));
  const from = stamps.length ? Math.min(...stamps) : Date.parse(state.createdAt) || now.getTime();
  let to = stamps.length ? Math.max(...stamps) : now.getTime();
  // A session with no end recorded has run at least until this report was generated, so the
  // timeline has to reach that far or its bar would sit outside the track.
  if (segments.some((s) => s.end === null)) to = Math.max(to, now.getTime());
  return { from, to: to > from ? to : from + 1000 };
}

function timelineRow(milestone: Milestone, window: Window): string {
  const span = window.to - window.from;
  const segments = segmentsOf(milestone);
  const bars = segments
    .map((s) => {
      const width = s.end === null ? 0.6 : Math.max(((s.end - s.start) / span) * 100, 0.4);
      const left = Math.min(Math.max(((s.start - window.from) / span) * 100, 0), Math.max(100 - width, 0));
      const title =
        s.end === null
          ? `attempt ${s.attempt.attempt}: started ${clock(s.start)}, no end recorded`
          : `attempt ${s.attempt.attempt}: ${OUTCOME_LABEL[s.attempt.outcome]}, ${duration(s.end - s.start)}`;
      const cls = s.end === null ? "seg open" : `seg ${s.attempt.outcome}`;
      return `<span class="${cls}" style="left:${left.toFixed(3)}%;width:${width.toFixed(3)}%" title="${escapeHtml(title)}"></span>`;
    })
    .join("");
  const times = segments.map((s) => (s.end === null ? "no end recorded" : duration(s.end - s.start))).join(" &middot; ");
  return `<div class="track-row"><span class="track-id">${escapeHtml(milestone.id)}</span><span class="track">${bars}</span><span class="track-time">${times}</span></div>`;
}

function axisRow(window: Window): string {
  const ticks = 5;
  const labels = Array.from({ length: ticks }, (_, i) => {
    const at = window.from + ((window.to - window.from) * i) / (ticks - 1);
    const cls = i === 0 ? "tick first" : i === ticks - 1 ? "tick last" : "tick";
    return `<span class="${cls}" style="left:${((i / (ticks - 1)) * 100).toFixed(3)}%">${escapeHtml(clock(at))}</span>`;
  }).join("");
  return `<div class="track-row"><span class="track-id"></span><span class="axis">${labels}</span><span class="track-time"></span></div>`;
}

function attemptTable(milestone: Milestone): string {
  if (milestone.history.length === 0) return "";
  const rows = milestone.history
    .map((a) => {
      const steering = a.steering ? `<div class="steer">steering: ${escapeHtml(a.steering)}</div>` : "";
      const agent = a.agent ? `<div class="steer">agent: ${escapeHtml(a.agent)}</div>` : "";
      const model = a.model ? `<div class="steer">model: ${escapeHtml(a.model)}</div>` : "";
      const detail = a.detail ? `<div class="detail">${escapeHtml(a.detail)}</div>` : "";
      return `<tr>
        <td>${a.attempt}</td>
        <td><span class="pill ${a.outcome}">${OUTCOME_LABEL[a.outcome]}</span></td>
        <td>${a.seconds}s</td>
        <td>${sumCost([a]).unknown ? "no data" : formatUsd(a.costUsd!)}</td>
        <td>${a.exitCode === null ? "-" : a.exitCode}</td>
        <td class="mono">${escapeHtml(a.transcript)}${detail}${agent}${model}${steering}</td>
      </tr>`;
    })
    .join("");
  return `<table class="attempts">
    <thead><tr><th>#</th><th>outcome</th><th>time</th><th>cost</th><th>exit</th><th>transcript</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

function milestoneCard(milestone: Milestone, maxAttempts: number): string {
  const evidence = milestone.evidence.length
    ? `<ul class="evidence">${milestone.evidence.map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul>`
    : milestone.status === "in_progress"
      ? `<p class="none">no evidence yet - the milestone was still in progress when this report was generated</p>`
      : `<p class="none">no evidence recorded</p>`;

  const diagnosis = milestone.diagnosis
    ? `<div class="diagnosis">
        <div><span class="k">symptom</span> ${escapeHtml(milestone.diagnosis.symptom)}</div>
        ${milestone.diagnosis.tried.length ? `<div><span class="k">tried</span> ${escapeHtml(milestone.diagnosis.tried.join(" | "))}</div>` : ""}
        <div><span class="k">user action</span> <strong>${escapeHtml(milestone.diagnosis.userAction)}</strong></div>
      </div>`
    : "";

  const wasted = milestone.history.filter((a) => a.outcome === "infra-failure").length;
  const sessions = milestone.history.length;
  // The report gets state only, never the pulse, so an in-progress card must not claim a session
  // is live: "in progress since" is what state can vouch for whether or not the runner survived.
  const started = milestone.startedAt ? escapeHtml(milestone.startedAt.slice(0, 16).replace("T", " ")) : null;
  const meta = [
    milestone.status === "in_progress" && sessions === 0
      ? `in progress${started ? ` since ${started}` : ""}, no session graded yet`
      : `${sessions} ${sessions === 1 ? "session" : "sessions"}`,
    `${milestone.attempts}/${maxAttempts} attempts charged`,
    sessions ? `cost ${costText(sumCost(milestone.history), sessions)}` : null,
    milestone.finishedAt ? `finished ${escapeHtml(milestone.finishedAt.slice(0, 16).replace("T", " "))}` : null,
    wasted ? `${wasted} infrastructure ${wasted === 1 ? "retry" : "retries"} (not charged)` : null,
  ]
    .filter(Boolean)
    .join(" &middot; ");

  return `<section class="card ${milestone.status}">
    <header>
      <span class="pill ${milestone.status}">${milestone.status.replace("_", " ")}</span>
      <h3>${escapeHtml(milestone.id)} &middot; ${escapeHtml(milestone.title)}</h3>
    </header>
    <p class="meta">${meta}</p>
    ${diagnosis}
    <h4>Evidence</h4>
    ${evidence}
    ${attemptTable(milestone)}
  </section>`;
}

function logBlock(title: string, lines: string[], empty: string): string {
  const body = lines.length
    ? `<pre>${lines.map((l) => escapeHtml(l)).join("\n")}</pre>`
    : `<p class="none">${escapeHtml(empty)}</p>`;
  return `<section class="card log"><h3>${escapeHtml(title)}</h3>${body}</section>`;
}

export function buildReport(input: ReportInput): string {
  const { state, generatedAt } = input;
  const { done, total, blocked } = summarize(state);
  const firstBlocked = state.milestones.find((m) => m.status === "blocked");
  const window = runWindow(state, generatedAt);
  const placed = state.milestones.flatMap(segmentsOf);
  const attempts = attemptsOf(state);
  const worked = attempts.filter((a) => a.outcome !== "infra-failure");
  const sessionSeconds = worked.reduce((sum, a) => sum + a.seconds, 0);
  // A run nothing has touched: every milestone still pending and no session ever graded. Saying
  // "in progress" there is the one thing the headline must not do.
  const started = state.milestones.some((m) => m.status !== "pending" || m.history.length > 0);

  const verdict = state.runComplete
    ? { label: "run complete", cls: "done" }
    : blocked
      ? { label: `blocked at ${firstBlocked?.id ?? "?"}`, cls: "blocked" }
      : started
        ? { label: "in progress", cls: "in_progress" }
        : { label: "not started yet", cls: "pending" };

  const stats = [
    { k: "milestones", v: `${done}/${total}` },
    { k: "sessions", v: String(attempts.length) },
    { k: "session time", v: duration(sessionSeconds * 1000) },
    { k: "wall clock", v: placed.length ? duration(window.to - window.from) : "-" },
    { k: "estimated cost", v: attempts.length ? costText(runCost(state), attempts.length) : "-" },
    { k: "infrastructure retries", v: String(attempts.length - worked.length) },
    { k: "evidence lines", v: String(state.milestones.reduce((n, m) => n + m.evidence.length, 0)) },
  ];

  const timeline = placed.length
    ? `<p class="meta">Every session that ran, placed on the run's wall clock. Gaps are waits: usage limits, retry delays, a runner that was not running.</p>
    <div class="timeline" style="margin-top:.9rem">${state.milestones.map((m) => timelineRow(m, window)).join("")}${axisRow(window)}</div>
    <p class="meta scale">Scale: ${escapeHtml(stamp(window.from))} to ${escapeHtml(stamp(window.to))}, ${escapeHtml(duration(window.to - window.from))} end to end. Each bar carries its own duration on the right.</p>
    <div class="legend"><span class="l-done">done</span><span class="l-incomplete">incomplete</span><span class="l-blocked">blocked</span><span class="l-infra">infrastructure, attempt not charged</span></div>`
    : `<p class="none">no session has run yet, so there is nothing to place on the clock</p>`;

  const backLink = input.panelHref
    ? `<p class="crumb"><a href="${escapeHtml(input.panelHref)}">&larr; back to the panel</a></p>`
    : "";
  const purpose = input.panelHref
    ? `<br>The run's archival snapshot: the same self-contained file <span class="mono">milestoner report</span> writes, made to be kept or sent on. The panel is the live view.`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>milestoner - ${escapeHtml(state.run)}</title>
<style>
:root {
  --bg: #fbfbfa; --fg: #1c1c1a; --muted: #6b6b66; --line: #e2e2dd; --panel: #ffffff;
  --done: #3f7d51; --blocked: #b4453c; --incomplete: #b07d2b; --infra: #8a8a84; --progress: #3b6ea5;
}
@media (prefers-color-scheme: dark) {
  :root { --bg: #161714; --fg: #e8e8e3; --muted: #9a9a92; --line: #2e2f2b; --panel: #1e201c;
    --done: #6aa87c; --blocked: #d4726a; --incomplete: #d0a054; --infra: #75756e; --progress: #6f9fd0; }
}
* { box-sizing: border-box; }
body { margin: 0; padding: 2.5rem 1.25rem 4rem; background: var(--bg); color: var(--fg);
  font: 15px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 62rem; margin: 0 auto; }
h1 { font-size: 1.6rem; margin: 0 0 .2rem; letter-spacing: -.01em; }
h3 { font-size: 1rem; margin: 0; }
h4 { font-size: .78rem; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 1.1rem 0 .35rem; }
.sub { color: var(--muted); margin: 0 0 1.6rem; font-size: .9rem; }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr)); gap: .75rem; margin-bottom: 1.75rem; }
.stat { background: var(--panel); border: 1px solid var(--line); border-radius: .5rem; padding: .7rem .85rem; }
.stat .v { font-size: 1.25rem; font-weight: 600; font-variant-numeric: tabular-nums; }
.stat .k { color: var(--muted); font-size: .74rem; text-transform: uppercase; letter-spacing: .05em; }
.card { background: var(--panel); border: 1px solid var(--line); border-radius: .6rem; padding: 1rem 1.15rem; margin-bottom: 1rem; }
.card header { display: flex; align-items: center; gap: .6rem; flex-wrap: wrap; }
.card.blocked { border-color: var(--blocked); }
.meta { color: var(--muted); font-size: .84rem; margin: .45rem 0 0; }
.pill { font-size: .72rem; font-weight: 600; text-transform: uppercase; letter-spacing: .05em;
  padding: .16rem .5rem; border-radius: 1rem; color: #fff; background: var(--infra); white-space: nowrap; }
.pill.done { background: var(--done); } .pill.blocked { background: var(--blocked); }
.pill.incomplete { background: var(--incomplete); } .pill.in_progress { background: var(--progress); }
.pill.pending { background: var(--infra); } .pill.infra-failure { background: var(--infra); }
.evidence { margin: .3rem 0 0; padding-left: 1.1rem; }
.evidence li { margin-bottom: .3rem; }
.none { color: var(--muted); font-style: italic; margin: .3rem 0 0; }
.diagnosis { border-left: 3px solid var(--blocked); padding: .5rem .8rem; margin-top: .8rem;
  background: color-mix(in srgb, var(--blocked) 8%, transparent); border-radius: 0 .3rem .3rem 0; font-size: .9rem; }
.diagnosis .k { color: var(--muted); display: inline-block; min-width: 6rem; font-size: .78rem;
  text-transform: uppercase; letter-spacing: .05em; }
.timeline { display: flex; flex-direction: column; gap: .3rem; }
.track-row { display: flex; align-items: center; gap: .6rem; }
.track-id { width: 3.5rem; flex: none; font-size: .8rem; color: var(--muted); font-variant-numeric: tabular-nums; }
.track-time { width: 9rem; flex: none; text-align: right; font-size: .78rem; color: var(--muted); font-variant-numeric: tabular-nums; }
.track { position: relative; height: 1.1rem; flex: 1; background: color-mix(in srgb, var(--fg) 6%, transparent); border-radius: .25rem; }
.axis { position: relative; height: 1.1rem; flex: 1; border-top: 1px solid var(--line); }
.tick { position: absolute; top: .15rem; transform: translateX(-50%); font-size: .72rem; color: var(--muted);
  white-space: nowrap; font-variant-numeric: tabular-nums; }
.tick.first { transform: none; } .tick.last { transform: translateX(-100%); }
.scale { margin-top: .6rem; }
.crumb { margin: 0 0 1.1rem; font-size: .85rem; }
.crumb a { color: var(--progress); text-decoration: none; }
.crumb a:hover { text-decoration: underline; }
.seg { position: absolute; top: 0; height: 100%; border-radius: .2rem; background: var(--infra); min-width: 2px; }
.seg.open { background: transparent; border: 1px dashed var(--progress); }
.seg.done { background: var(--done); } .seg.blocked { background: var(--blocked); }
.seg.incomplete { background: var(--incomplete); } .seg.infra-failure { background: var(--infra); opacity: .55; }
.legend { display: flex; gap: 1rem; flex-wrap: wrap; color: var(--muted); font-size: .78rem; margin-top: .8rem; }
.legend span::before { content: ""; display: inline-block; width: .7rem; height: .7rem; border-radius: .15rem; margin-right: .35rem; vertical-align: middle; }
.legend .l-done::before { background: var(--done); } .legend .l-incomplete::before { background: var(--incomplete); }
.legend .l-blocked::before { background: var(--blocked); } .legend .l-infra::before { background: var(--infra); opacity: .55; }
table.attempts { width: 100%; border-collapse: collapse; margin-top: 1rem; font-size: .85rem; }
table.attempts th { text-align: left; color: var(--muted); font-weight: 500; font-size: .74rem;
  text-transform: uppercase; letter-spacing: .05em; border-bottom: 1px solid var(--line); padding: .3rem .5rem .3rem 0; }
table.attempts td { padding: .4rem .5rem .4rem 0; border-bottom: 1px solid var(--line); vertical-align: top; }
.mono, pre { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: .8rem; }
.detail, .steer { color: var(--muted); font-size: .78rem; margin-top: .15rem; }
pre { overflow-x: auto; margin: .5rem 0 0; padding: .7rem .8rem; background: color-mix(in srgb, var(--fg) 4%, transparent);
  border-radius: .35rem; white-space: pre; }
footer { color: var(--muted); font-size: .8rem; margin-top: 2rem; text-align: center; }
</style>
</head>
<body>
<main>
  ${backLink}
  <h1>${escapeHtml(state.run)} <span class="pill ${verdict.cls}">${escapeHtml(verdict.label)}</span></h1>
  <p class="sub">started ${escapeHtml(state.createdAt.slice(0, 16).replace("T", " "))} &middot; report generated ${escapeHtml(
    generatedAt.toISOString().slice(0, 16).replace("T", " "),
  )}${purpose}</p>

  <div class="stats">
    ${stats.map((s) => `<div class="stat"><div class="v">${escapeHtml(s.v)}</div><div class="k">${escapeHtml(s.k)}</div></div>`).join("")}
  </div>

  <p class="sub">Cost is the agent's own estimate at list price, not a bill. "No data" is a session that reported none.</p>

  <section class="card">
    <h3>Timeline</h3>
    ${timeline}
  </section>

  ${state.milestones.map((m) => milestoneCard(m, input.maxAttempts)).join("")}

  ${logBlock("Interventions", input.supervisorLog, "no supervisor intervened in this run")}
  ${logBlock("Engine events", input.runLog, "no engine events recorded")}

  <footer>milestoner report &middot; ${escapeHtml(String(state.milestones.length))} milestones &middot; generated locally, no external assets</footer>
</main>
</body>
</html>
`;
}
