// Перенос P/server/progress.test.ts: команды агента в одноразовом ворктри, потом панель читает
// дашборд. Тесты Paseo про лаунчер, навык, превью файлов и рабочие пространства сюда не входят —
// в Orca этого кода нет (см. README). Один чат = один файл, поэтому тесты «нескольких агентов в одном
// ворктри» заменены на «у каждого чата свой прогон».
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runCli } from "./cli.ts";
import { markPanelOpened, readProgress } from "./progress-file.ts";
import { chatDirectory } from "./paths.ts";
import { formatMinutes, formatTimeOfDay, formatWorkDone } from "../shared/format.ts";
import { finishedToFold, headlineText, livenessOf, statusLineState, type Ticket } from "../shared/dashboard.ts";
import { findAttachment } from "../shared/attachments.ts";
import { questionModePath, readQuestionMode, writeQuestionMode } from "./question-mode.ts";
import type { QuestionMode } from "../shared/question-modes.ts";
import { ticketStory } from "../shared/ticket-story.ts";

process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
// Рабочие файлы лежат в домашней папке, так что у каждого прогона тестов своя.
const HOME = await realpath(await mkdtemp(join(tmpdir(), "progress-home-")));
process.env.HOME = HOME;
test.after(() => rm(HOME, { recursive: true, force: true }));
delete process.env.ORCA_AGENT_SESSION_ID;
const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd })).stdout;

const WORK_AROUND_LINE = `Question mode: Work around, set by the user in Orca's Settings (Plugins → Progress). For each question, do what "question ask" prints.`;
const HOLD_RULE =
  "Build no option before the answer, not even your recommendation. Work on everything the question doesn't affect. If nothing else is left, end your turn, tell the user in chat which questions you're waiting on, and leave the run open.";
const STOP_RULE =
  "Ask any other questions you already have, then stop all work and resume only after an answer. End your turn now, tell the user in chat which questions you're waiting on, and leave the run open.";

const T0 = Date.parse("2026-09-27T19:59:00.000Z");
const minutes = (count: number) => new Date(T0 + count * 60_000);

async function worktree(t: TestContext) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "progress-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await git(directory, "init", "-q");
  const session = randomUUID();
  const store = chatDirectory(session);
  let clock = 0;
  const output: string[] = [];
  return {
    directory,
    session,
    // Где рабочие файлы, вне репозитория.
    store,
    output,
    at(minute: number) {
      clock = minute;
    },
    async run(...argv: string[]) {
      output.length = 0;
      const code = await runCli(argv, { sessionId: session, cwd: directory, now: () => minutes(clock), out: (line) => output.push(line) });
      return { code, text: output.join("\n") };
    },
    // В другом каталоге того же чата.
    async runIn(cwd: string, ...argv: string[]) {
      output.length = 0;
      const code = await runCli(argv, { sessionId: session, cwd, now: () => minutes(clock), out: (line) => output.push(line) });
      return { code, text: output.join("\n") };
    },
    dashboard: (minute = clock) => readProgress(session, minutes(minute)),
  };
}

function ticketsWith(...statuses: Ticket["status"][]) {
  return statuses.map((status, index) => ({ id: `T0${index + 1}`, title: "", estimateMin: 10, status, statusSince: "", history: [] }));
}

function folded(...statuses: Ticket["status"][]) {
  return finishedToFold(ticketsWith(...statuses)).map((ticket) => ticket.id);
}

async function screenshotRun(t: TestContext) {
  const w = await worktree(t);
  await w.run("start", "Loan Options");
  await w.run("ticket", "add", "Ticket 01", "--estimate", "120");
  await w.run("ticket", "add", "Ticket 02", "--estimate", "150");
  await w.run("ticket", "add", "Ticket 03", "--estimate", "120");
  await w.run("ticket", "add", "Ticket 04", "--estimate", "75");
  await w.run("ticket", "update", "T01", "--status", "done");
  await w.run("ticket", "update", "T02", "--status", "done");
  await w.run("ticket", "update", "T03", "--status", "working");
  return w;
}

function eventLine(event: object) {
  return JSON.stringify({ v: 1, ts: minutes(0).toISOString(), ...event });
}

async function questionMode(t: TestContext, mode: QuestionMode) {
  await writeQuestionMode(mode);
  t.after(() => rm(questionModePath(), { force: true }));
}

async function lastEvent(w: Awaited<ReturnType<typeof worktree>>) {
  const lines = (await readFile(join(w.store, "progress.jsonl"), "utf8")).trim().split("\n");
  return JSON.parse(lines.at(-1)!);
}

function oldQuestionLine(event: object) {
  return JSON.stringify({ v: 1, ts: minutes(0).toISOString(), title: "Old", question: "Old?", type: "question.ask", ...event });
}

async function runShow(w: Awaited<ReturnType<typeof worktree>>, minute: number) {
  const output: string[] = [];
  const code = await runCli(["show"], { sessionId: w.session, cwd: w.directory, now: () => minutes(minute), out: (line) => output.push(line) });
  return { code, text: output.join("\n") };
}

test("a line cut short by a killed command doesn't swallow the next event", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Run");
  await appendFile(join(w.store, "progress.jsonl"), '{"v":1,"ts":"2026-01-01T00:00:00.000Z","type":"activity.ad');
  assert.equal((await w.run("activity", "add", "After the crash")).code, 0);
  const { dashboard } = await w.dashboard();
  assert.deepEqual(
    dashboard.activity.map((entry) => entry.text),
    ["After the crash"],
  );
  assert.equal(dashboard.issues.length, 1, "only the cut line is skipped");
});

test("bad values get a usage message, not a schema dump", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Run");
  await w.run("ticket", "add", "Ticket 01", "--estimate", "30");
  const result = await w.run("ticket", "update", "T01", "--title", "");
  assert.equal(result.code, 1);
  assert.match(result.text, /Usage: orca-progress ticket update/);
});

test("a ticket can't wait for one that already waits for it", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Run");
  await w.run("ticket", "add", "Ticket 01", "--estimate", "30");
  await w.run("ticket", "add", "Ticket 02", "--estimate", "30", "--waits-for", "T01");
  await w.run("ticket", "add", "Ticket 03", "--estimate", "30", "--waits-for", "T02");
  const result = await w.run("ticket", "update", "T01", "--waits-for", "T03");
  assert.equal(result.code, 1);
  assert.match(result.text, /neither could start/);
});

test("a name starting with two dots is inside the worktree", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Run");
  await mkdir(join(w.directory, "..notes"));
  await writeFile(join(w.directory, "..notes", "a.md"), "# A");
  await w.run("deliverable", "add", "Notes", "..notes/a.md");
  const { dashboard } = await w.dashboard();
  assert.equal(dashboard.deliverables[0].path, "..notes/a.md");
});

test("finish closes the run only once everything is settled, and keeps it on the dashboard", async (t) => {
  const w = await worktree(t);
  assert.equal((await w.run("finish", "Nothing yet")).code, 1, "no run to finish");
  await w.run("start", "Export");
  await w.run("ticket", "add", "Ticket 01", "--estimate", "30");
  await w.run("question", "ask", "Format", "CSV or JSON?", "--recommend", "CSV");
  await w.run("stuck", "set", "Staging is down");
  const refused = await w.run("finish", "Shipped");
  assert.equal(refused.code, 1);
  assert.match(refused.text, /Can't finish yet\. Still open: open questions Q1 .*; tickets not done or skipped: T01; flagged blockers S1/);

  await w.run("question", "answer", "Q1", "CSV");
  await w.run("ticket", "update", "T01", "--status", "done");
  await w.run("stuck", "clear", "S1");
  await w.run("ticker", "set", "Wrapping up");
  assert.deepEqual(await w.run("finish", "Shipped the CSV export"), { code: 0, text: "Finished run: Export" });

  w.at(120);
  const { dashboard } = await w.dashboard();
  assert.equal(dashboard.run?.title, "Export", "the finished run stays on the dashboard");
  assert.equal(dashboard.run?.finished?.outcome, "Shipped the CSV export");
  assert.equal(dashboard.ticker, null);
  assert.equal(dashboard.stale, false);
  assert.match((await w.run("show")).text, /Finished .*: Shipped the CSV export\nThis run is closed/);

  const after = await w.run("ticket", "add", "Ticket 02", "--estimate", "10");
  assert.equal(after.code, 1);
  assert.match(after.text, /The run "Export" is finished\. Start new work with: orca-progress start/);
  assert.equal((await w.run("start", "Next job")).code, 0);
  assert.equal((await w.dashboard()).dashboard.run?.finished, undefined, "a new run starts open");
});

test("a ticket's story: its stages with durations, and what belongs to it exactly or by time", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Export");
  await w.run("ticket", "add", "Ticket 01: CSV", "--estimate", "30");
  await w.run("ticket", "add", "Ticket 02: JSON", "--estimate", "30");
  await w.run("activity", "add", "Run-wide kickoff");
  w.at(10);
  await w.run("ticket", "update", "T01", "--status", "working", "--stage", "Build");
  w.at(15);
  await w.run("activity", "add", "Untagged, while T01 worked");
  assert.match((await w.run("activity", "add", "Tagged to T01", "--ticket", "t01")).text, /^Logged A3 on T01: /);
  await w.run("question", "ask", "Delimiter", "Comma or tab?", "--recommend", "Comma", "--ticket", "T01");
  await w.run("deliverable", "add", "Sample", "https://example.com/sample.csv", "--ticket", "T01");
  assert.equal((await w.run("activity", "add", "Bad tag", "--ticket", "T09")).code, 1, "an unknown ticket is refused");
  w.at(25);
  await w.run("ticket", "update", "T01", "--stage", "Review", "--note", "Build went fast");
  w.at(40);
  await w.run("ticket", "update", "T01", "--status", "done");
  await w.run("ticket", "update", "T02", "--status", "working");
  await w.run("activity", "add", "Tagged to T01 later", "--ticket", "T01");
  await w.run("activity", "add", "Untagged, while T02 worked");

  const { dashboard } = await w.dashboard(50);
  const t01 = dashboard.tickets.find((ticket) => ticket.id === "T01")!;
  const story = ticketStory(
    t01,
    {
      deliverables: dashboard.deliverables,
      questions: [...dashboard.questions.open, ...dashboard.questions.answered],
      activity: dashboard.activity.toReversed(),
    },
    minutes(50).getTime(),
  );
  assert.deepEqual(
    story.timeline.map((step) => [step.label, step.minutes === null ? null : Math.round(step.minutes)]),
    [
      [{ kind: "added" }, 10],
      [{ kind: "stage", stage: "Build" }, 15],
      [{ kind: "stage", stage: "Review" }, 15],
      [{ kind: "status", status: "done" }, null],
    ],
  );
  assert.deepEqual(story.timeline[2].notes, ["Build went fast"]);
  assert.equal(Math.round(story.workedMin), 30);
  assert.deepEqual(
    story.activity.map((entry) => [entry.text, entry.link]),
    [
      ["Untagged, while T01 worked", "by-time"],
      ["Tagged to T01", "tagged"],
      ["Tagged to T01 later", "tagged"],
    ],
  );
  assert.deepEqual(
    story.questions.map((question) => [question.id, question.link]),
    [["Q1", "tagged"]],
  );
  assert.deepEqual(
    story.deliverables.map((deliverable) => deliverable.id),
    ["D1"],
  );

  const t02 = dashboard.tickets.find((ticket) => ticket.id === "T02")!;
  const current = ticketStory(t02, { deliverables: [], questions: [], activity: dashboard.activity.toReversed() }, minutes(50).getTime());
  assert.deepEqual(
    current.timeline.map((step) => [step.label, Math.round(step.minutes!)]),
    [
      [{ kind: "added" }, 40],
      [{ kind: "status", status: "working" }, 10],
    ],
    "the step still going runs to now",
  );
  assert.deepEqual(
    current.activity.map((entry) => entry.text),
    ["Untagged, while T02 worked"],
    "tags to another ticket never match by time",
  );
});

test("a ticket waiting for another is not stuck, even if marked blocked, until that one is done", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Release");
  await w.run("ticket", "add", "Ticket 01: Build", "--estimate", "30");
  assert.match((await w.run("ticket", "add", "Ship", "--estimate", "10", "--waits-for", "t01")).text, /waits for T01$/);
  await w.run("ticket", "add", "Docs", "--estimate", "10");
  assert.equal((await w.run("ticket", "update", "T02", "--waits-for", "T02")).code, 1, "can't wait for itself");
  assert.equal((await w.run("ticket", "update", "T03", "--waits-for", "T09")).code, 1, "must name a ticket in the run");
  await w.run("ticket", "update", "T02", "--status", "blocked", "--note", "Waits on Ticket 01");
  await w.run("ticket", "update", "T03", "--status", "blocked", "--note", "Staging is down");

  let { dashboard } = await w.dashboard();
  assert.deepEqual(dashboard.tickets.find((ticket) => ticket.id === "T02")?.waitingFor, { id: "T01", title: "Ticket 01: Build" });
  assert.deepEqual(
    dashboard.stuck.map((item) => item.key),
    ["blocked:T03"],
    "only the outside blocker is stuck",
  );
  assert.equal(dashboard.progress.segments.find((segment) => segment.id === "T02")?.waiting, true);
  assert.match((await w.run("show")).text, /T02 {2}Waiting for T01/);

  await w.run("ticket", "update", "T01", "--status", "done");
  ({ dashboard } = await w.dashboard());
  assert.equal(dashboard.tickets.find((ticket) => ticket.id === "T02")?.waitingFor, undefined, "done unblocks the wait");
  assert.deepEqual(
    dashboard.stuck.map((item) => item.key),
    ["blocked:T02", "blocked:T03"],
    "still marked blocked after it: now that's stuck",
  );
  await w.run("ticket", "update", "T02", "--waits-for", "");
  assert.equal((await w.dashboard()).dashboard.tickets.find((ticket) => ticket.id === "T02")?.waitsFor, undefined, "an empty value clears it");
});

test("opening the panel is remembered in the worktree", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Export");
  assert.equal((await w.dashboard()).panelOpened, false);
  await markPanelOpened(w.session);
  assert.equal((await w.dashboard()).panelOpened, true);
  await w.run("start", "Another run");
  assert.equal((await w.dashboard()).panelOpened, true, "a new run doesn't bring the pill back");
});

test("a worktree without a progress file reads as not configured", async (t) => {
  const w = await worktree(t);
  const result = await w.dashboard();
  assert.equal(result.configured, false);
  assert.deepEqual(result.dashboard.tickets, []);
});

test("tickets added and updated by the agent show up with ids, statuses, and the headline", async (t) => {
  const w = await worktree(t);
  assert.deepEqual(await w.run("start", "Loan Options", "--subtitle", "Frozen links"), { code: 0, text: `Started run: Loan Options\n${WORK_AROUND_LINE}` });
  assert.equal((await w.run("ticket", "add", "Ticket 01: Saved table", "--estimate", "120")).text, "Added T01: Ticket 01: Saved table (2h)");
  await w.run("ticket", "add", "Ticket 02: Copy Link", "--estimate", "150");
  await w.run("ticket", "add", "Ticket 03: Frozen links", "--estimate", "120");
  await w.run("ticket", "add", "Ticket 04: Time zones", "--estimate", "75");
  w.at(30);
  await w.run("ticket", "update", "t01", "--status", "done");
  await w.run("ticket", "update", "T02", "--status", "done");
  assert.equal((await w.run("ticket", "update", "T03", "--status", "working", "--note", "Fixes after review")).code, 0);

  const { configured, dashboard } = await w.dashboard();
  assert.equal(configured, true);
  assert.deepEqual(dashboard.run, { title: "Loan Options", subtitle: "Frozen links", itemLabel: "Ticket", startedAt: minutes(0).toISOString() });
  assert.equal(headlineText(dashboard), "2 of 4 tickets done");
  assert.equal(dashboard.updatedAt, minutes(30).toISOString());
  assert.deepEqual(
    dashboard.tickets.map(({ id, status, estimateMin }) => [id, status, estimateMin]),
    [
      ["T01", "done", 120],
      ["T02", "done", 150],
      ["T03", "working", 120],
      ["T04", "not_started", 75],
    ],
  );
  assert.equal(dashboard.tickets[2].note, "Fixes after review");
  assert.deepEqual(dashboard.issues, []);
});

test("an item label in another script keeps its form in the headline instead of an English s", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Отчёт", "--item-label", "шаг");
  await w.run("ticket", "add", "Сверить журналы", "--estimate", "30");
  await w.run("ticket", "add", "Собрать таблицу", "--estimate", "30");
  assert.equal(headlineText((await w.dashboard()).dashboard), "0 of 2 шаг done");
});

test("the panel folds every finished ticket, and only two or more", () => {
  assert.deepEqual(
    folded("done", "skipped", "done", "working", "done", "not_started"),
    ["T01", "T02", "T03", "T05"],
    "the done ticket after the working one folds too",
  );
  assert.deepEqual(folded("not_started", "done", "done"), ["T02", "T03"]);
  assert.deepEqual(folded("done", "working", "not_started"), [], "one finished ticket isn't worth a fold row");
  assert.deepEqual(folded("done", "skipped", "done"), [], "once everything is finished, the whole list shows");
  assert.deepEqual(folded(), []);
});

test("working items move only while an agent is running, hold still when it stops, and warn once the run goes stale", () => {
  assert.equal(livenessOf({ stale: true }, true), "running", "a running agent beats a stale dashboard");
  assert.equal(livenessOf({ stale: false }, true), "running");
  assert.equal(livenessOf({ stale: false }, false), "paused", "idle with a fresh update holds still");
  assert.equal(livenessOf({ stale: true }, false), "stalled");
});

test("the status line shows the liveness until every ticket is done, and a check after", () => {
  const finished = { title: "Run", itemLabel: "ticket", startedAt: "", finished: { at: "", outcome: "Shipped" } };
  const open = { title: "Run", itemLabel: "ticket", startedAt: "" };
  for (const state of ["running", "paused", "stalled"] as const) {
    assert.equal(statusLineState({ run: finished, tickets: ticketsWith("done", "working") }, state), "finished", `finished beats ${state}`);
    assert.equal(statusLineState({ run: finished, tickets: ticketsWith("done", "skipped") }, state), "finished", `finished beats settled and ${state}`);
    assert.equal(statusLineState({ run: open, tickets: ticketsWith("done", "skipped") }, state), "settled", `settled beats ${state}`);
    assert.equal(statusLineState({ run: open, tickets: ticketsWith("done", "working") }, state), state);
  }
  assert.equal(statusLineState({ run: open, tickets: [] }, "paused"), "paused", "no tickets yet is not settled");
});

test("removed tickets leave the dashboard and their ids are never reused", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Run");
  await w.run("ticket", "add", "One", "--estimate", "10");
  await w.run("ticket", "add", "Two", "--estimate", "10");
  assert.equal((await w.run("ticket", "remove", "T02")).text, "Removed T02: Two");
  assert.match((await w.run("ticket", "add", "Three", "--estimate", "10")).text, /^Added T03/);
  await w.run("ticket", "update", "T03", "--status", "skipped");
  const { dashboard } = await w.dashboard();
  assert.deepEqual(
    dashboard.tickets.map((ticket) => ticket.id),
    ["T01", "T03"],
  );
  assert.equal(headlineText(dashboard), "0 of 1 ticket done", "skipped tickets are not counted");
});

test("bad input fails with a clear message and writes nothing", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Run");
  await w.run("ticket", "add", "One", "--estimate", "10");
  const before = await readFile(join(w.store, "progress.jsonl"), "utf8");
  const cases: Array<[string[], RegExp]> = [
    [["ticket", "add", "--estimate", "10"], /Missing ticket title/],
    [["ticket", "add", "Two"], /Missing --estimate/],
    [["ticket", "add", "Two", "--estimate", "ninety"], /whole number of minutes/],
    [["ticket", "update", "T01", "--status", "finished"], /--status must be one of: not_started, working, blocked, done, skipped/],
    [["ticket", "update", "T09", "--status", "done"], /No ticket T09 in this run\. Tickets: T01/],
    [["ticket", "update", "T01"], /Nothing to change/],
    [["ticket", "add", "Two", "--estimate", "10", "--colour", "red"], /Unknown option '--colour'/],
    [["tickets", "add"], /Unknown command: tickets add/],
  ];
  for (const [argv, message] of cases) {
    const result = await w.run(...argv);
    assert.equal(result.code, 1, argv.join(" "));
    assert.match(result.text, message);
  }
  assert.equal(await readFile(join(w.store, "progress.jsonl"), "utf8"), before);
});

test("commands find the worktree root from a subdirectory", async (t) => {
  const w = await worktree(t);
  const nested = join(w.directory, "packages", "app");
  await mkdir(nested, { recursive: true });
  assert.equal(await runCli(["start", "From below"], { sessionId: w.session, cwd: nested, out: () => {} }), 0);
  assert.equal((await w.dashboard()).dashboard.run?.title, "From below");
});

test("a ticket can start in a stage, and an empty ticker hides it", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Run");
  const added = await w.run("ticket", "add", "Step 01: Reproduce it", "--estimate", "20", "--status", "working", "--stage", "Verify");
  assert.equal(added.text, "Added T01: Step 01: Reproduce it (20m), stage Verify");
  const [ticket] = (await w.dashboard()).dashboard.tickets;
  assert.deepEqual(
    { stage: ticket.stage, stageSince: ticket.stageSince, history: ticket.history },
    { stage: "Verify", stageSince: minutes(0).toISOString(), history: [{ at: minutes(0).toISOString(), status: "working", stage: "Verify" }] },
  );
  await w.run("ticker", "set", "Reproducing");
  assert.equal((await w.run("ticker", "set", "")).text, "Ticker cleared");
  assert.equal((await w.dashboard()).dashboard.ticker, null);
  assert.match((await w.run("ticker", "set")).text, /^Missing ticker text\./);
});

// A Paseo project registered at a subfolder of the repo: the workspace
// directory is <worktree>/apps/client, but the agent writes at the root.

test("unchanged dashboards are reused until exact stale and overdue boundaries, including clock rollback", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Run");
  await w.run("ticket", "add", "Work", "--estimate", "20", "--status", "working");
  const first = (await w.dashboard(0)).dashboard;
  assert.strictEqual((await w.dashboard(14)).dashboard, first, "ordinary polls reuse the reduction");
  const stale = (await w.dashboard(15)).dashboard;
  assert.notStrictEqual(stale, first);
  assert.equal(stale.stale, true);
  assert.equal(first.stale, false, "cached snapshots are never mutated");
  assert.strictEqual((await w.dashboard(20)).dashboard, stale, "exactly at the estimate is not overdue");
  const overdue = (await readProgress(w.session, new Date(minutes(20).getTime() + 1))).dashboard;
  assert.equal(overdue.stuck.length, 1);
  assert.equal(overdue.stuck[0].kind, "overdue");
  assert.strictEqual((await w.dashboard(60)).dashboard, overdue, "no further time changes remain");
  const rewound = (await w.dashboard(1)).dashboard;
  assert.equal(rewound.stale, false);
  assert.deepEqual(rewound.stuck, []);
});

test("each working ticket's overdue moment ends the cached dashboard", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Run");
  await w.run("ticket", "add", "Short", "--estimate", "5", "--status", "working");
  await w.run("ticket", "add", "Long", "--estimate", "10", "--status", "working");
  const after = (minute: number) => readProgress(w.session, new Date(minutes(minute).getTime() + 1));
  const first = (await w.dashboard(0)).dashboard;
  assert.strictEqual((await w.dashboard(5)).dashboard, first);
  const one = (await after(5)).dashboard;
  assert.deepEqual(
    one.stuck.map((item) => item.ticketId),
    ["T01"],
  );
  assert.strictEqual((await w.dashboard(10)).dashboard, one);
  const both = (await after(10)).dashboard;
  assert.deepEqual(
    both.stuck.map((item) => item.ticketId),
    ["T01", "T02"],
  );
});

test("rewriting or deleting the file invalidates the reduced dashboard", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Run A");
  const first = (await w.dashboard()).dashboard;
  const path = join(w.store, "progress.jsonl");
  const text = await readFile(path, "utf8");
  await writeFile(path, text.replace("Run A", "Run B"));
  const changed = (await w.dashboard()).dashboard;
  assert.notStrictEqual(changed, first);
  assert.equal(changed.run?.title, "Run B");
  await rm(path);
  assert.equal((await w.dashboard()).configured, false);
  await writeFile(path, text);
  assert.equal((await w.dashboard()).dashboard.run?.title, "Run A");
});

test("the command runs as a script and stamps the real time", async (t) => {
  const w = await worktree(t);
  const cli = fileURLToPath(new URL("../bin/orca-progress.ts", import.meta.url));
  const before = Date.now();
  const { stdout } = await promisify(execFile)(process.execPath, [cli, "start", "Real clock"], { cwd: w.directory, env: { ...process.env, ORCA_AGENT_SESSION_ID: w.session } });
  assert.equal(stdout.trim(), `Started run: Real clock\n${WORK_AROUND_LINE}`);
  const updatedAt = Date.parse((await w.dashboard()).dashboard.updatedAt ?? "");
  assert.ok(updatedAt >= before - 1000 && updatedAt <= Date.now() + 1000);
});

test("a ticket links to where it's written up: a file in the worktree or a link, changed or cleared later", async (t) => {
  const w = await worktree(t);
  await mkdir(join(w.directory, "specs"));
  await writeFile(join(w.directory, "specs", "01-login.md"), "# Login\n");
  await w.run("start", "Run");
  assert.equal(
    (await w.run("ticket", "add", "Ticket 01: Login", "--estimate", "30", "--source", "specs/01-login.md")).text,
    "Added T01: Ticket 01: Login (30m), source specs/01-login.md",
  );
  await w.run("ticket", "add", "Ticket 02: Reset", "--estimate", "20", "--source", "https://linear.app/acme/issue/ENG-12=ENG-12");
  await w.run("ticket", "add", "Ticket 03: No write-up", "--estimate", "20");
  let { dashboard } = await w.dashboard();
  assert.deepEqual(
    dashboard.tickets.map((ticket) => ticket.source),
    [{ path: "specs/01-login.md" }, { url: "https://linear.app/acme/issue/ENG-12", label: "ENG-12" }, undefined],
  );
  assert.deepEqual(findAttachment(dashboard, "T01.source"), { ref: "T01.source", title: "01-login.md", path: "specs/01-login.md", url: undefined });
  assert.equal(findAttachment(dashboard, "T03.source"), null);
  assert.match(
    (await w.run("show")).text,
    /T01 .*Ticket 01: Login\n      Source: specs\/01-login.md\n.*T02 .*\n      Source: https:\/\/linear.app\/acme\/issue\/ENG-12 \(ENG-12\)\n.*T03 .*No write-up(\n|$)/,
  );


  assert.equal((await w.run("ticket", "update", "T03", "--source", "specs/01-login.md=Shared spec")).text, "Updated T03: source specs/01-login.md");
  await w.run("ticket", "update", "T02", "--source", "");
  ({ dashboard } = await w.dashboard());
  assert.deepEqual(
    dashboard.tickets.map((ticket) => ticket.source),
    [{ path: "specs/01-login.md" }, undefined, { path: "specs/01-login.md", label: "Shared spec" }],
  );
});

test("plain steps, with no write-ups or stages, still get a dialog with a time bar and nothing missing", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Clean up the garage", "--item-label", "Step");
  await w.run("ticket", "add", "Sort the shelves", "--estimate", "30");
  await w.run("ticket", "update", "T01", "--status", "working");
  await w.run("ticker", "set", "Sorting tools");
  w.at(12);
  const { dashboard } = await w.dashboard();
  const [step] = dashboard.tickets;
  assert.equal(step.source, undefined, "no write-up section");
  // В Orca у каждого события есть чат: строка агента и тикер принадлежат ему.
  assert.equal(step.agentId, w.session, "the chat's agent row");
  assert.equal(dashboard.ticker?.by, w.session, "the status line goes by the chat");
  assert.deepEqual(
    ticketStory(step, { deliverables: [], questions: [], activity: [] }, minutes(12).getTime()).timeline.map(({ label, minutes: elapsed }) => ({
      label,
      minutes: elapsed,
    })),
    [
      { label: { kind: "added" }, minutes: 0 },
      { label: { kind: "status", status: "working" }, minutes: 12 },
    ],
    "one working span for the time bar",
  );
});

test("progress matches the reference dashboard: 58%, 4h 30m of 7h 45m", async (t) => {
  const w = await screenshotRun(t);
  const { progress } = (await w.dashboard()).dashboard;
  assert.equal(progress.percent, 58);
  assert.equal(formatWorkDone(progress.doneMin, progress.totalMin), "4h 30m of 7h 45m");
  assert.deepEqual(
    progress.segments.map(({ id, estimateMin, status }) => `${id}:${estimateMin}:${status}`),
    ["T01:120:done", "T02:150:done", "T03:120:working", "T04:75:not_started"],
  );
});

test("skipped tickets leave the progress bar and the totals", async (t) => {
  const w = await screenshotRun(t);
  await w.run("ticket", "update", "T04", "--status", "skipped");
  const { progress } = (await w.dashboard()).dashboard;
  assert.equal(progress.totalMin, 390);
  assert.equal(progress.percent, 69);
  assert.deepEqual(
    progress.segments.map((segment) => segment.id),
    ["T01", "T02", "T03"],
  );
});

test("the dashboard turns stale exactly 15 minutes after the last event", async (t) => {
  const w = await screenshotRun(t);
  w.at(10);
  await w.run("ticket", "update", "T03", "--note", "Still going");
  assert.equal((await w.dashboard(24)).dashboard.stale, false);
  assert.equal((await w.dashboard(25)).dashboard.stale, true);
  w.at(26);
  await w.run("ticket", "update", "T03", "--note", "Back");
  assert.equal((await w.dashboard(26)).dashboard.stale, false, "a new event clears it");
});

test("once every ticket is done, the dashboard says how long the run really took", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Run");
  await w.run("ticket", "add", "One", "--estimate", "30");
  await w.run("ticket", "add", "Two", "--estimate", "30");
  await w.run("ticket", "add", "Extra", "--estimate", "30");
  w.at(40);
  await w.run("ticket", "update", "T01", "--status", "done");
  assert.equal((await w.dashboard()).dashboard.progress.tookMin, undefined, "not while work remains");
  w.at(70);
  await w.run("ticket", "update", "T02", "--status", "done");
  w.at(85);
  await w.run("ticket", "update", "T03", "--status", "skipped");
  const { progress } = (await w.dashboard(200)).dashboard;
  assert.equal(progress.tookMin, 85, "from the start to the last ticket settling, not to now");
  assert.match((await w.run("show")).text, /100% of estimated work done, took 1h 25m/);
});

test("a run whose tickets are all done or skipped never turns stale", async (t) => {
  const w = await screenshotRun(t);
  w.at(10);
  for (const id of ["T01", "T02", "T03"]) await w.run("ticket", "update", id, "--status", "done");
  await w.run("ticket", "update", "T04", "--status", "skipped");
  assert.equal((await w.dashboard(60)).dashboard.stale, false);
});

test("display helpers format durations and hours the way the panel shows them", () => {
  const morning = new Date(2026, 9, 5, 2, 8).toISOString();
  // Orca: 24 часа.
  assert.equal(formatTimeOfDay(morning, new Date(2026, 9, 5, 23, 0).getTime()), "02:08", "same day: just the time");
  assert.equal(formatTimeOfDay(morning, new Date(2026, 9, 6, 9, 0).getTime()), "Oct 5, 02:08", "another day: the date too");
  assert.equal(formatMinutes(0.5), "<1m");
  assert.equal(formatMinutes(12), "12m");
  assert.equal(formatMinutes(602), "10h 2m");
  assert.equal(formatMinutes(120), "2h");
  assert.equal(formatMinutes(66), "1h 6m", "estimates read exactly as set");
  assert.equal(formatWorkDone(10, 10), "10m of 10m");
  assert.equal(formatWorkDone(0, 45), "0m of 45m");
  assert.equal(formatWorkDone(30, 120), "30m of 2h");
  assert.equal(formatWorkDone(90, 120), "1h 30m of 2h");
  assert.equal(formatWorkDone(120, 120, 95), "1h 35m", "once done, the real time replaces the estimate");
});

test("a working ticket shows its stage and when that stage started", async (t) => {
  const w = await screenshotRun(t);
  w.at(5);
  await w.run("ticket", "update", "T03", "--stage", "Build");
  w.at(40);
  await w.run("ticket", "update", "T03", "--stage", "Fixes");
  w.at(45);
  await w.run("ticket", "update", "T03", "--stage", "Fixes", "--note", "Same stage, no restart");
  const ticket = (await w.dashboard()).dashboard.tickets.find((candidate) => candidate.id === "T03");
  assert.equal(ticket?.stage, "Fixes");
  assert.equal(ticket?.stageSince, minutes(40).toISOString());
  assert.equal(ticket?.workingSince, minutes(0).toISOString());
  await w.run("ticket", "update", "T03", "--stage", "");
  const cleared = (await w.dashboard()).dashboard.tickets.find((candidate) => candidate.id === "T03");
  assert.equal(cleared?.stage, undefined);
});

test("a working ticket becomes stuck once it goes longer than its estimate without an update", async (t) => {
  const w = await screenshotRun(t);
  assert.deepEqual((await w.dashboard(120)).dashboard.stuck, [], "exactly at the estimate is not stuck");
  const { dashboard } = await w.dashboard(617);
  assert.deepEqual(dashboard.stuck, [
    {
      kind: "overdue",
      key: "overdue:T03",
      ticketId: "T03",
      title: "Ticket 03",
      since: minutes(0).toISOString(),
      estimateMin: 120,
    },
  ]);
  assert.equal(headlineText(dashboard), "2 of 4 tickets done, 1 stuck");
  assert.deepEqual(dashboard.headline.at(-1), { text: "1 stuck", tone: "danger" });
});

test("a stage change, note or tagged activity restarts a working ticket's stuck clock", async (t) => {
  const w = await screenshotRun(t);
  w.at(100);
  await w.run("ticket", "update", "T03", "--stage", "Build");
  assert.deepEqual((await w.dashboard(200)).dashboard.stuck, [], "past the estimate since starting, but updated 100 min ago");
  w.at(210);
  await w.run("activity", "add", "Tests pass", "--ticket", "T03");
  w.at(215);
  await w.run("activity", "add", "Untagged work");
  const { dashboard } = await w.dashboard(340);
  assert.deepEqual(
    dashboard.stuck.map((item) => item.since),
    [minutes(210).toISOString()],
    "timed from the last update that belongs to the ticket",
  );
});

test("blocked tickets and flagged blockers are stuck until cleared", async (t) => {
  const w = await screenshotRun(t);
  w.at(3);
  await w.run("ticket", "update", "T04", "--status", "blocked", "--note", "Waiting on the API key");
  assert.equal((await w.run("stuck", "set", "Staging is down", "--ticket", "t03")).text, "Flagged S1: Staging is down");
  const { dashboard } = await w.dashboard();
  assert.deepEqual(
    dashboard.stuck.map((item) => item.key),
    ["blocked:T04", "manual:S1"],
  );
  assert.equal(dashboard.stuck[0].since, minutes(3).toISOString());
  assert.equal(dashboard.stuck[1].title, "Ticket 03");
  assert.equal((await w.run("stuck", "clear", "s1")).text, "Cleared S1: Staging is down");
  assert.match((await w.run("stuck", "clear", "S1")).text, /No flagged blocker S1\. Flagged: none/);
  await w.run("ticket", "update", "T04", "--status", "working");
  assert.deepEqual((await w.dashboard()).dashboard.stuck, []);
  assert.match((await w.run("stuck", "set", "Again")).text, /^Flagged S2/, "ids are not reused");
});

test("questions carry the agent's recommendation and wait for the answer, then are answered by reference", async (t) => {
  const w = await screenshotRun(t);
  const ask = await w.run(
    "question",
    "ask",
    "Row spacing",
    "Should we even out the spacing?",
    "--option",
    "A=Even it out | Cards look balanced",
    "--option",
    "b=Leave it | No change",
    "--recommend",
    "a",
    "--background",
    "13px left, 20px right.",
    "--file",
    ".scratch/shots/row.png=Before",
    "--raised-by",
    "Ticket 01 design review",
  );
  assert.deepEqual(ask, { code: 0, text: `Asked Q1 (Row spacing). You recommend A. Mode: Work around. ${HOLD_RULE}` });
  await w.run("question", "ask", "PDF check", "Do the PDFs match the page?", "--recommend", "Looks right");
  let { dashboard } = await w.dashboard();
  assert.equal(headlineText(dashboard), "2 of 4 tickets done, 2 questions waiting for you");
  assert.deepEqual(
    dashboard.questions.open.map((question) => [question.id, question.recommended]),
    [
      ["Q1", "A"],
      ["Q2", "Looks right"],
    ],
  );
  assert.deepEqual(dashboard.questions.open[0].options[1], { letter: "B", label: "Leave it", consequence: "No change" });
  assert.deepEqual(dashboard.questions.open[0].files, [{ path: ".scratch/shots/row.png", label: "Before" }]);

  assert.equal(
    (await w.run("question", "update", "Q1", "--background", "Walkthrough: 13px left, 20px right.", "--file", "shots/after.png=After")).text,
    "Updated Q1 (Row spacing)",
  );
  ({ dashboard } = await w.dashboard());
  assert.equal(dashboard.questions.open[0].background, "Walkthrough: 13px left, 20px right.");
  assert.deepEqual(
    dashboard.questions.open[0].files.map((file) => file.label),
    ["Before", "After"],
  );
  assert.equal(dashboard.questions.open[0].recommended, "A", "updates keep the recommendation");
  assert.match((await w.run("question", "update", "Q1")).text, /Nothing to change/);
  assert.match((await w.run("question", "proceed", "Q1")).text, /Unknown command/, "there's no going ahead without the answer");

  w.at(20);
  assert.equal((await w.run("question", "answer", "q1", "b", "--words", "Leave it alone.")).text, "Answered Q1: B (not your recommendation, A). Build it now.");
  w.at(21);
  assert.equal((await w.run("question", "answer", "Q2", "Looks right")).text, "Answered Q2: Looks right (as you recommended). Build it now.");
  ({ dashboard } = await w.dashboard());
  assert.deepEqual(dashboard.questions.open, []);
  assert.deepEqual(
    dashboard.questions.answered.map((question) => question.id),
    ["Q2", "Q1"],
    "most recent answer first",
  );
  assert.deepEqual(dashboard.questions.answered[1].answer, { choice: "B", words: "Leave it alone.", changedCourse: undefined, at: minutes(20).toISOString() });
  assert.equal(headlineText(dashboard), "2 of 4 tickets done");
});

test("questions from before recommendations show their default as the pick, and keep a changed course", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Run");
  await appendFile(
    join(w.store, "progress.jsonl"),
    [
      eventLine({ type: "question.ask", id: "Q1", title: "Old", question: "Old?", default: "Yes", waits: true }),
      eventLine({ type: "question.answer", id: "Q1", choice: "No", changedCourse: true }),
    ].join("\n") + "\n",
  );
  const { dashboard } = await w.dashboard();
  assert.equal(dashboard.issues.length, 0);
  assert.deepEqual(
    dashboard.questions.answered.map((question) => [question.recommended, question.answer?.changedCourse]),
    [["Yes", true]],
  );
});

// The mode the user picked in Orca's Settings, as the server mirrors it, until the test ends.

test("in Stop mode the agent asks what it has, then stops all work until an answer", async (t) => {
  await questionMode(t, "stop");
  const w = await screenshotRun(t);
  assert.equal(
    (await w.run("start", "Next")).text,
    `Started run: Next\nQuestion mode: Stop, set by the user in Orca's Settings (Plugins → Progress). For each question, do what "question ask" prints.`,
  );
  const ask = await w.run("question", "ask", "Spacing", "Even it out?", "--option", "A=Yes", "--option", "B=No", "--recommend", "A");
  assert.equal(ask.text, `Asked Q1 (Spacing). You recommend A. Mode: Stop. ${STOP_RULE}`);
  assert.deepEqual([(await lastEvent(w)).mode, (await lastEvent(w)).big], ["stop", undefined]);
  const big = await w.run("question", "ask", "Push", "Push it?", "--recommend", "Yes", "--big", "pushes to GitHub");
  assert.equal(big.text, `Asked Q2 (Push). You recommend Yes. Mode: Stop. ${STOP_RULE}`, "--big changes nothing");
  assert.equal((await lastEvent(w)).big, "pushes to GitHub", "--big is still recorded");
  const { dashboard } = await w.dashboard();
  assert.deepEqual(
    dashboard.questions.open.map((question) => [question.id, question.state, question.big]),
    [
      ["Q1", "stopped", undefined],
      ["Q2", "stopped", "pushes to GitHub"],
    ],
  );
  const show = (await runShow(w, 0)).text;
  assert.ok(show.includes("Question mode: Stop,"), show);
  assert.ok(show.includes("Even it out? You recommended A, agent stopped until the answer"), show);
  assert.ok(show.includes("Push it? You recommended Yes, agent stopped until the answer. Big: pushes to GitHub"), show);
  assert.equal((await w.run("question", "answer", "Q1", "B")).text, "Answered Q1: B (not your recommendation, A). Build it now.");
  assert.equal((await lastEvent(w)).changedCourse, undefined);
});

test("with no question mode set, the agent works around questions", async (t) => {
  const w = await screenshotRun(t);
  assert.equal(await readQuestionMode(), "work-around");
  assert.equal(
    (await w.run("question", "ask", "Spacing", "Even it out?", "--recommend", "Yes")).text,
    `Asked Q1 (Spacing). You recommend Yes. Mode: Work around. ${HOLD_RULE}`,
  );
  assert.equal((await lastEvent(w)).mode, "work-around");
  assert.equal(
    (await w.run("question", "ask", "Push", "Push it?", "--recommend", "Yes", "--big", "pushes to GitHub")).text,
    `Asked Q2 (Push). You recommend Yes. Mode: Work around. ${HOLD_RULE}`,
    "--big changes nothing",
  );
  assert.equal((await lastEvent(w)).big, "pushes to GitHub", "--big is still recorded");
  const { dashboard } = await w.dashboard();
  assert.deepEqual(
    dashboard.questions.open.map((question) => question.state),
    ["waiting", "waiting"],
  );
  const show = (await runShow(w, 0)).text;
  assert.ok(show.includes(WORK_AROUND_LINE), show);
  assert.ok(show.includes("Even it out? You recommended Yes, waiting for the answer"), show);
  assert.ok(show.includes("Push it? You recommended Yes, waiting for the answer. Big: pushes to GitHub"), show);
  assert.equal((await w.run("question", "answer", "Q1", "No")).text, "Answered Q1: No (not your recommendation, Yes). Build it now.");
  assert.equal((await lastEvent(w)).changedCourse, undefined);
});

test("in Keep building mode the agent builds its recommendation, and changes course when the answer differs", async (t) => {
  await questionMode(t, "keep-building");
  const w = await screenshotRun(t);
  assert.match((await w.run("start", "Next")).text, /^Started run: Next\nQuestion mode: Keep building, set by the user in Orca's Settings \(Plugins → Progress\)\./);
  const ask = await w.run("question", "ask", "Row spacing", "Even out the spacing?", "--option", "A=Even it out", "--option", "B=Leave it", "--recommend", "A");
  assert.equal(
    ask.text,
    "Asked Q1 (Row spacing). You recommend A. Mode: Keep building. Build A now and keep working. If the user picks another option, undo the work built on A and build their choice first. If the rest of the work is done while it's still open, leave it open and tell the user in chat; don't withdraw it.",
  );
  assert.equal((await lastEvent(w)).mode, "keep-building");
  await w.run("question", "ask", "Theme", "Dark by default?", "--option", "A=Yes", "--option", "B=No", "--recommend", "B");
  const { dashboard } = await w.dashboard();
  assert.deepEqual(
    dashboard.questions.open.map((question) => question.state),
    ["building", "building"],
  );
  const show = await runShow(w, 0);
  assert.ok(show.text.includes("Question mode: Keep building"), show.text);
  assert.ok(show.text.includes("Even out the spacing? You recommended A, building with it"), show.text);

  assert.equal(
    (await w.run("question", "answer", "Q1", "B")).text,
    "Answered Q1: B (not your recommendation, A). Undo the work built on your recommendation and build B before anything else.",
  );
  assert.equal((await lastEvent(w)).changedCourse, true);
  w.at(1);
  assert.equal((await w.run("question", "answer", "Q2", "B")).text, "Answered Q2: B (as you recommended). Carry on with it.");
  assert.equal((await lastEvent(w)).changedCourse, undefined);
  const answered = (await w.dashboard()).dashboard.questions.answered;
  assert.deepEqual(
    answered.map((question) => [question.id, question.answer?.changedCourse]),
    [
      ["Q2", undefined],
      ["Q1", true],
    ],
  );
});

test("an open question's recommendation can change, and the answer is compared with the new one", async (t) => {
  const w = await screenshotRun(t);
  await w.run("question", "ask", "Spacing", "Even it out?", "--option", "A=Yes", "--option", "B=No", "--recommend", "B");
  await w.run("question", "ask", "Check", "Do the PDFs match?", "--recommend", "Yes");
  assert.equal(
    (await w.run("question", "update", "Q1", "--recommend", "a", "--background", "On a closer look, the gap is uneven.")).text,
    `Q1 now recommends A (was B). Mode: Work around. ${HOLD_RULE}`,
  );
  assert.equal((await w.run("question", "update", "Q2", "--recommend", "Mostly")).text, `Q2 now recommends Mostly (was Yes). Mode: Work around. ${HOLD_RULE}`);
  const { dashboard } = await w.dashboard();
  assert.deepEqual(
    dashboard.questions.open.map((question) => [question.id, question.recommended, question.state]),
    [
      ["Q1", "A", "waiting"],
      ["Q2", "Mostly", "waiting"],
    ],
  );
  assert.equal(dashboard.questions.open[0].background, "On a closer look, the gap is uneven.");
  assert.ok((await runShow(w, 0)).text.includes("Even it out? You recommended A, waiting for the answer"));

  const cases: Array<[string[], RegExp]> = [
    [["question", "update", "Q1", "--recommend", "C"], /--recommend must be one of the option letters: A, B/],
    [["question", "update", "Q1", "--recommend", "Yes"], /--recommend must be one of the option letters: A, B/],
    [["question", "update", "Q1", "--recommend", "A"], /Q1 already recommends A/],
    [["question", "update", "Q1", "--recommend", " "], /Missing --recommend/],
  ];
  for (const [argv, message] of cases) {
    const result = await w.run(...argv);
    assert.equal(result.code, 1, argv.join(" "));
    assert.match(result.text, message);
  }
  assert.equal((await w.dashboard()).dashboard.questions.open[0].recommended, "A", "a refused change writes nothing");

  assert.equal((await w.run("question", "answer", "Q1", "A")).text, "Answered Q1: A (as you recommended). Build it now.");
  const answered = await w.run("question", "update", "Q1", "--recommend", "B");
  assert.equal(answered.code, 1);
  assert.match(answered.text, /Q1 was already answered, so its recommendation can't change/);
});

test("in Keep building mode a changed recommendation moves the work built on the old one", async (t) => {
  await questionMode(t, "keep-building");
  const w = await screenshotRun(t);
  await w.run("question", "ask", "Spacing", "Even it out?", "--option", "A=Yes", "--option", "B=No", "--recommend", "B");
  assert.equal(
    (await w.run("question", "update", "Q1", "--recommend", "A")).text,
    "Q1 now recommends A (was B). Undo the work built on B and build A instead.",
  );
  assert.equal((await lastEvent(w)).recommend, "A");
  const question = (await w.dashboard()).dashboard.questions.open[0];
  assert.deepEqual([question.recommended, question.state], ["A", "building"]);
  assert.equal((await w.run("question", "answer", "Q1", "A")).text, "Answered Q1: A (as you recommended). Carry on with it.");
  assert.equal((await lastEvent(w)).changedCourse, undefined);
});

test("in Keep building mode a big question holds like Work around, and says why", async (t) => {
  await questionMode(t, "keep-building");
  const w = await screenshotRun(t);
  const ask = await w.run("question", "ask", "Publish", "Publish to npm?", "--recommend", "Yes", "--big", "publishes to npm");
  assert.equal(ask.text, `Asked Q1 (Publish). You recommend Yes. Mode: Keep building. This question is big, so hold it like Work around. ${HOLD_RULE}`);
  const event = await lastEvent(w);
  assert.deepEqual([event.mode, event.big], ["keep-building", "publishes to npm"]);
  const question = (await w.dashboard()).dashboard.questions.open[0];
  assert.deepEqual([question.state, question.big], ["waiting", "publishes to npm"]);
  assert.ok((await runShow(w, 0)).text.includes("Publish to npm? You recommended Yes, waiting for the answer. Big: publishes to npm"));
  assert.match((await w.run("question", "ask", "Other", "Other?", "--recommend", "Yes", "--big", " ")).text, /Missing --big reason/);
  assert.equal((await w.run("question", "answer", "Q1", "No")).text, "Answered Q1: No (not your recommendation, Yes). Build it now.");
  assert.equal((await lastEvent(w)).changedCourse, undefined);
});

test("question ask --help names the three modes and the three big tests", async (t) => {
  const w = await worktree(t);
  const help = (await w.run("question", "ask", "--help")).text;
  assert.match(
    help,
    /Stop \(stop all work until an answer\), Work around \(build nothing the question affects, work on the rest\), or Keep building \(build your recommendation now, change course if the user picks another\)/,
  );
  assert.ok(
    help.includes(
      "A question is big when one of these holds, and only then: (1) building your recommendation before the answer would mean something leaves this computer: pushing, publishing, deploying, changing live data, sending messages, spending money; (2) the answer sets something people or programs outside this repo will rely on: a saved data format, a database schema, a public API, command or setting name, or removing or renaming something people already use; (3) most of the tickets or steps still ahead would be built on the answer. Every other question is small, large code changes included. When you can't name the test it meets, it's small. Name the test in the --big reason.",
    ),
    help,
  );
});

test("questions from earlier versions keep their state: a default without waits was built, the rest waited", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Run");
  await appendFile(
    join(w.store, "progress.jsonl"),
    [oldQuestionLine({ id: "Q1", default: "A" }), oldQuestionLine({ id: "Q2", default: "A", waits: true }), oldQuestionLine({ id: "Q3", recommend: "A" })].join(
      "\n",
    ) + "\n",
  );
  const { dashboard } = await w.dashboard();
  assert.deepEqual(
    dashboard.questions.open.map((question) => [question.id, question.state]),
    [
      ["Q1", "building"],
      ["Q2", "waiting"],
      ["Q3", "waiting"],
    ],
  );
});

test("question references are never reused and bad questions are refused", async (t) => {
  const w = await screenshotRun(t);
  await w.run("question", "ask", "One", "First?", "--recommend", "Yes");
  assert.equal((await w.run("question", "remove", "Q1")).text, "Removed Q1 (One)");
  assert.match((await w.run("question", "ask", "Two", "Second?", "--recommend", "Yes")).text, /^Asked Q2/);
  await w.run("start", "Next run");
  assert.match((await w.run("question", "ask", "Three", "Third?", "--recommend", "Yes")).text, /^Asked Q3/, "references stay unique across runs");
  const cases: Array<[string[], RegExp]> = [
    [["question", "ask", "T", "Q?", "--option", "A=One", "--option", "B=Two", "--recommend", "C"], /--recommend must be one of the option letters: A, B/],
    [["question", "ask", "T", "Q?"], /Missing --recommend \(the option you would pick\)/],
    [["question", "ask", "T", "Q?", "--option", "A=One", "--option", "a=Again", "--recommend", "A"], /Option A is given twice/],
    [["question", "ask", "T", "Q?", "--option", "One", "--recommend", "A"], /--option must look like/],
    [["question", "answer", "Q9", "A"], /No question Q9 in this run/],
    [["question", "remove", "Q1"], /No question Q1/],
  ];
  for (const [argv, message] of cases) {
    const result = await w.run(...argv);
    assert.equal(result.code, 1, argv.join(" "));
    assert.match(result.text, message);
  }
  await w.run("question", "ask", "Four", "Pick?", "--option", "A=One", "--option", "B=Two", "--recommend", "A");
  assert.match((await w.run("question", "answer", "Q4", "C")).text, /Q4 has options A, B, not C/);
});

test("deliverables are listed newest first with root-relative paths, their ticket, and a kind", async (t) => {
  const w = await screenshotRun(t);
  await mkdir(join(w.directory, ".scratch", "shots"), { recursive: true });
  const nested = join(w.directory, "packages", "app");
  await mkdir(nested, { recursive: true });
  assert.equal(
    (await w.run("deliverable", "add", "Browser check screenshots", ".scratch/shots", "--ticket", "T03")).text,
    "Added D1: Browser check screenshots",
  );
  const fromBelow = await runCli(["deliverable", "add", "Review report", "report.html", "--kind", "report"], {
    sessionId: w.session,
    cwd: nested,
    now: () => minutes(1),
    out: () => {},
  });
  assert.equal(fromBelow, 0);
  await w.run("deliverable", "add", "Preview", "https://example.com/preview");
  await w.run("deliverable", "add", "Outside", "/tmp/elsewhere.png");
  const { dashboard } = await w.dashboard();
  assert.deepEqual(
    dashboard.deliverables.map(({ id, path, url, kind, ticketLabel }) => ({ id, path, url, kind, ticketLabel })),
    [
      { id: "D4", path: "/tmp/elsewhere.png", url: undefined, kind: "screenshot", ticketLabel: undefined },
      { id: "D3", path: undefined, url: "https://example.com/preview", kind: "link", ticketLabel: undefined },
      { id: "D2", path: "packages/app/report.html", url: undefined, kind: "report", ticketLabel: undefined },
      { id: "D1", path: ".scratch/shots/", url: undefined, kind: "folder", ticketLabel: "Ticket 03" },
    ],
  );
  assert.equal((await w.run("deliverable", "remove", "d2")).text, "Removed D2: Review report");
  assert.deepEqual(
    (await w.dashboard()).dashboard.deliverables.map((deliverable) => deliverable.id),
    ["D4", "D3", "D1"],
  );
  for (const [argv, message] of [
    [["deliverable", "add", "Bad", "ftp://example.com/x"], /Only http\(s\) URLs/],
    [["deliverable", "add", "Bad", "x.txt", "--kind", "video"], /--kind must be one of/],
    [["deliverable", "add", "Bad", "x.txt", "--ticket", "T09"], /No ticket T09/],
    [["deliverable", "remove", "D2"], /No deliverable D2/],
  ] as Array<[string[], RegExp]>) {
    const result = await w.run(...argv);
    assert.equal(result.code, 1, argv.join(" "));
    assert.match(result.text, message);
  }
});

test("activity notes list newest first and can be reworded or removed; the ticker sets and clears", async (t) => {
  const w = await screenshotRun(t);
  assert.equal((await w.run("activity", "add", "Dashboard set up.")).text, "Logged A1: Dashboard set up.");
  w.at(5);
  await w.run("activity", "add", "Ticket 03 moved to Fixes.");
  w.at(6);
  await w.run("activity", "add", "Typo");
  assert.equal((await w.run("activity", "update", "a2", "Ticket 03 moved to its Fixes stage.")).code, 0);
  await w.run("activity", "remove", "A3");
  assert.equal((await w.run("ticker", "set", "Running the browser check")).text, "Ticker: Running the browser check");
  let { dashboard } = await w.dashboard();
  assert.deepEqual(
    dashboard.activity.map(({ id, text, at }) => [id, text, at]),
    [
      ["A2", "Ticket 03 moved to its Fixes stage.", minutes(5).toISOString()],
      ["A1", "Dashboard set up.", minutes(0).toISOString()],
    ],
  );
  assert.deepEqual(dashboard.ticker, { text: "Running the browser check", since: minutes(6).toISOString(), by: w.session });
  await w.run("ticker", "clear");
  ({ dashboard } = await w.dashboard());
  assert.equal(dashboard.ticker, null);
  assert.match((await w.run("activity", "update", "A3", "Back")).text, /No activity A3 in this run\. Activity: A2, A1/);
  assert.match((await w.run("activity", "add", "Next")).text, /^Logged A4/);
});

test("bad lines are skipped and named while the rest of the dashboard renders", async (t) => {
  const w = await screenshotRun(t);
  const file = join(w.store, "progress.jsonl");
  const lines = (await readFile(file, "utf8")).split("\n");
  lines.splice(
    2,
    0,
    "{not json",
    JSON.stringify({ v: 2, ts: minutes(0).toISOString(), type: "ticket.add" }),
    JSON.stringify({ v: 1, ts: "yesterday", type: "ticket.add" }),
    "[]",
  );
  const text = lines.join("\n") + JSON.stringify({ v: 1, ts: minutes(1).toISOString(), type: "ticket.update", id: "T09", status: "done" }) + "\n";
  await writeFile(file, `${text}{"v":1,"ts":"2026-09-27T20:00:00.000Z","type":"ticket.upd`);
  const { dashboard } = await w.dashboard();
  assert.equal(dashboard.progress.percent, 58, "good lines still count");
  assert.deepEqual(
    dashboard.issues,
    [
      { line: 3, reason: "not valid JSON" },
      { line: 4, reason: "written by a newer version of the plugin (v2)" },
      { line: 5, reason: "invalid ticket.add event" },
      { line: 6, reason: "not a progress event" },
      { line: 13, reason: "unknown ticket T09" },
    ],
    "the unfinished last line is skipped without an issue",
  );
});

test("a new run shows a fresh dashboard while the old history stays in the file", async (t) => {
  const w = await screenshotRun(t);
  await w.run("question", "ask", "Old", "Old question?", "--recommend", "Yes");
  w.at(30);
  await w.run("start", "Second run");
  const { dashboard } = await w.dashboard();
  assert.equal(dashboard.run?.title, "Second run");
  assert.deepEqual([dashboard.tickets, dashboard.questions.open, dashboard.stuck], [[], [], []]);
  assert.match((await w.run("ticket", "add", "Fresh", "--estimate", "5")).text, /^Added T01/, "ticket ids restart per run");
  const history = await readFile(join(w.store, "progress.jsonl"), "utf8");
  assert.match(history, /"title":"Loan Options"/);
});

test("concurrent writers never share an id or produce a broken line", async (t) => {
  const w = await worktree(t);
  await w.run("start", "Busy");
  const cli = fileURLToPath(new URL("../bin/orca-progress.ts", import.meta.url));
  const spawned = Array.from({ length: 6 }, (_, index) =>
    promisify(execFile)(process.execPath, [cli, "ticket", "add", `Spawned ${index}`, "--estimate", "5"], { cwd: w.directory, env: { ...process.env, ORCA_AGENT_SESSION_ID: w.session } }),
  );
  const inProcess = Array.from({ length: 14 }, (_, index) =>
    runCli(["ticket", "add", `Local ${index}`, "--estimate", "5"], { sessionId: w.session, cwd: w.directory, out: () => {} }),
  );
  await Promise.all([...spawned, ...inProcess]);
  const { dashboard } = await w.dashboard();
  const ids = dashboard.tickets.map((ticket) => ticket.id);
  assert.equal(ids.length, 20);
  assert.equal(new Set(ids).size, 20, "every ticket got its own id");
  assert.deepEqual(dashboard.issues, []);
  const text = await readFile(join(w.store, "progress.jsonl"), "utf8");
  assert.ok(
    text.endsWith("\n") &&
      text
        .trim()
        .split("\n")
        .every((line) => JSON.parse(line)),
  );
});

test("a lock left behind by a crashed command is taken over", async (t) => {
  const w = await worktree(t);
  const lock = join(w.store, "progress.jsonl.lock");
  await mkdir(lock, { recursive: true });
  const old = new Date(Date.now() - 60_000);
  await utimes(lock, old, old);
  assert.equal((await w.run("start", "After crash")).code, 0);
});

test("show prints the dashboard as text for the agent", async (t) => {
  const w = await screenshotRun(t);
  await w.run("ticket", "update", "T03", "--stage", "Fixes");
  await w.run("question", "ask", "Row spacing", "Even out the spacing?", "--option", "A=Yes", "--option", "B=No", "--recommend", "B");
  await w.run("deliverable", "add", "Screenshots", ".scratch/shots/", "--ticket", "T03");
  await w.run("activity", "add", "Ticket 03 moved to Fixes.");
  const { code, text } = await runShow(w, 617);
  assert.equal(code, 0);
  assert.ok(text.startsWith(`Chat: ${w.session}\nWorktree: ${w.directory}\n`), "show names the chat and the worktree it read");
  for (const expected of [
    "Loan Options",
    "2 of 4 tickets done, 1 question waiting for you, 1 stuck",
    "58% of estimated work done, 4h 30m of 7h 45m",
    "POSSIBLY STALE: no update for 10h 17m.",
    "Ticket 03 (no update for longer than its 2h estimate)",
    "T03  Working, Fixes stage  2h  Ticket 03",
    "Q1 (Row spacing): Even out the spacing? You recommended B",
    "      B) No",
    "D1  Screenshots: .scratch/shots/, Ticket 03",
    "A1  Ticket 03 moved to Fixes.",
  ])
    assert.ok(text.includes(expected), `missing: ${expected}\n\n${text}`);
});
