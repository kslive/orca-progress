---
name: orca-progress
description: Keep the Orca Progress dashboard live with the Progress tools or the orca-progress command. Use when working through a spec or a set of tickets, on any job over 5 steps or 30 minutes, or when the user asks for a progress dashboard.
---

# Orca progress

The user watches a live dashboard for this chat in Orca: the «Прогресс» panel and its status bar pill, and the «Все Маки» list that shows every run on every Mac and opens its chat. Keep it live: record each change the moment it happens, so the dashboard is a side effect of the work. Use plain words in **the user's language** for all fields: titles, notes, questions, options, activity, ticker, deliverable titles and the outcome.

Use the Progress tools when you have them. Orca's Progress plugin adds them to every new chat as the `progress` MCP server. Claude Code hides their inputs until you load them, and a compacted conversation loses what you loaded. So before your first update, and again after each compaction, load them all in one `ToolSearch` call with `max_results` 11 and this query:

```text
select:mcp__progress__progress_show,mcp__progress__progress_start,mcp__progress__progress_ticket_add,mcp__progress__progress_ticket_update,mcp__progress__progress_question_ask,mcp__progress__progress_question_answer,mcp__progress__progress_deliverable_add,mcp__progress__progress_activity_add,mcp__progress__progress_ticker,mcp__progress__progress_finish,mcp__progress__orca_progress
```

If the tools are unavailable, run the `orca-progress` command (`~/.local/bin/orca-progress`) from inside the worktree. When a tool call says the tool isn't found, use the command for the rest of that reply. The command finds this chat by itself; when it says the chat is unknown, put `--session <chat id>` first (the id is in `$ORCA_AGENT_SESSION_ID` or `orca agent list`).

The tools and the command take the same values and print the same answers. The steps below use the command's words: `--estimate` is `estimateMinutes` in the tools, `--waits-for` is `waitsFor`, and `question answer Q7 A` is `id` and `choice`. `orca-progress --help` is the reference for every command and flag.

## 1. Set up

Run `show` and continue an open run for this job. A Finished run is closed, so `start` a new one, then add every ticket in order:

- Title each `"Ticket 01: <title>"` (in Russian: `"Тикет 01: <название>"`). The dashboard shortens titles to that prefix.
- Give each an `--estimate` in whole minutes, plus `--waits-for` when it can't start before another and `--source` when a spec file or issue describes it.
- For a job without tickets, add its steps and pass `--item-label Step` to `start`.
- Add tickets you discover later with `ticket add` too, and fix an estimate that turns out wrong with `ticket update --estimate`.

Done when `show` lists every ticket with an estimate.

## 2. Work

Move each ticket through `--status working --stage Build`, then the stages `Review`, `Fixes` and `Verify`, then `--status done`. Along the way, record what the user would want to see: `deliverable add` for anything reviewable (every artifact and proof of work: files, screenshots, reports, test logs, PR links), `activity add` for milestones, `ticker set` for what you are doing right now. Tag each with `--ticket` unless it covers the whole run.

- Save deliverable files inside the worktree (a subagent may use its own worktree): the panel opens them inside Orca. HTML pages, PDFs, video, audio and images open in an Orca tab, code and text in Orca's editor, a folder as a file list in the panel, a screenshot as a preview. A link opens in the browser. A subagent in its own worktree should pass absolute paths.
- A ticket past its estimate with no update turns stuck. Keep its stage current, or raise its `--estimate`.
- For a long job that reports how far it is, like a training run or a big import, put that on its ticket while it runs: `ticket update T07 --progress 73 --eta 16m --detail "Step 26000/36400"`. `--progress` takes a percent or a count like `26000/36400`, and `--eta` the time left like `1h 20m`, a clock time like `16:10`, or an ISO time. Report as often as every minute, from a loop or the job's own log; repeated reports don't clutter the dashboard. They go away when the ticket is done. Don't repeat the percent or time left in `ticker set`: the ticket already shows them. Never estimate progress or ETA for coding work.
- Your run is your chat's own. Another chat has a separate run, with its own ticket and question ids, so don't look for its tickets in yours.
- `--status blocked` and `stuck set` are for things outside the run, like a service that's down or missing access.
- Put this in a subagent's prompt, with the ticket id filled in. While you wait on it, its updates are the dashboard's only sign the work is moving:

  ```text
  Record progress on the Orca dashboard as you work, in the user's language. Use the
  Progress tools if you have them (search your tools for progress_), otherwise the
  orca-progress command. If a tool call says the tool isn't found, use the command
  for the rest of that reply.
  - at each new stage: progress_ticket_update with id T03 and stage <stage>,
    or: orca-progress ticket update T03 --stage <stage>
  - between stages:    progress_ticker with "<what you are doing now>",
    or: orca-progress ticker set "<what you are doing now>"
  ```

Done when every ticket is done or skipped, or waits on a question.

## 3. Ask

When a decision belongs to the user, ask it with `question ask`, lettered `--option`s and your `--recommend`. Read the `progress_question_ask` description or `orca-progress question ask --help` before your first question. Both define a big question, which you mark with `--big "<the test it meets>"`.

The user picks the question mode in Orca's Settings (Plugins → Прогресс), and `question ask` prints what that mode means for this question. Do what it prints. The user can answer from the panel at any moment, even while you work: the answer arrives in this chat as `Q7 B` or `Q7: <their words>`. Record it with `question answer Q7 B --words "<their words>"`, and do what that prints too.

- When the question is about how something looks, attach the screenshot or link with `--file`.
- When the user asks about a question, answer in chat and add the explanation with `question update Q7 --background`. If explaining it changes your mind, also pass `--recommend` with the new option, say in `--background` what changed, and do what it prints.

## 4. Finish

The job is over when every ticket is done or skipped and every question is answered. While questions wait on the user, leave the run open and tell the user in chat which ones. Then `finish` with a one-line outcome, and settle whatever it lists if it refuses.

Done when `show` says Finished with the right outcome.
