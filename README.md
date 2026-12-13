**English** · [Russian](README.ru.md)

![Progress for Orca. A photo import at 67% with a decision about duplicate files.](assets/cover.png)

# Progress for Orca

**Follow agent runs across all Macs connected to Orca.** Open one sidebar to see which steps are done, answer a question on another Mac and preview the finished work.

[Install](#install) · [Language](#language) · [Try a run](#try-a-run) · [All Macs](#all-macs-in-one-sidebar) · [Pairing guide](SETUP-OTHER-MACS.md) · [Access and storage](#access-and-storage)

## All Macs in one sidebar

Open **All Macs** to see runs grouped by Mac, with a connection indicator, completion percentage and pending questions. Select a run to see its steps. If an agent on your desktop needs a decision while you’re on your laptop, answer from the laptop. Progress sends the reply to the chat on the desktop.

![The All Macs view with sample runs grouped by Mac and pending questions.](assets/macs.png)

[Set up each Mac that shares runs](SETUP-OTHER-MACS.md). The viewing Mac can use a standard GitHub install. Each sharing Mac needs a paired Orca connection and the Progress worker loaded from a development folder.

## A decision in the middle of a run

An agent is building a photo importer. It finds 12 duplicate files. Should the importer skip them or keep both copies? Progress shows the trade-offs, marks the recommendation and sends your choice back to the chat that asked.

![Two choices for duplicate photos, the agent’s recommendation and a field for a custom reply.](assets/detail.png)

Choose how the agent handles a pending question in **Settings → Plugins → Progress**.

| Mode | What the agent is asked to do |
| --- | --- |
| Stop | Pause work until you reply. |
| Work around | Continue independent steps. Leave the decision open. |
| Keep building | Use the recommendation for reversible choices. Wait on consequential decisions. |

You can also choose whether to send a reply immediately or queue it until the current turn ends.

## Language

Open the gear in the panel and choose **Language**. **Match Orca** follows the app language, with English for other locales. You can also select English or Russian in **Settings → Plugins → Progress**. The language setting applies to this plugin on this Mac. It leaves your own content unchanged.

*All screenshots show fictional data.*

## Install

Use **Orca 1.4.291 or later** on macOS with the Orca CLI on your path. Node.js 24 is recommended for the companion commands.

Copy the repository’s clone URL from **Code** on GitHub. Run the first line, paste the URL at the prompt, then run the second line.

```sh
printf 'Git URL  ' && read -r repo
orca plugin install "$repo" --ref v1.1.2 --json
```

Orca displays the publisher, requested access and an approval command. Review them before running that command. Keep credentials out of the URL.

Already using a folder install? A Git install has a different plugin key. Keep just one Progress worker active per Mac, since the CLI launchers and agent skill are shared. See [installation and updates](DEVELOPMENT.md#updates).

## Try a run

Open a new chat and ask the agent to track its work.

> Use the Progress tools for this task. Plan the steps, update the active one, ask me about decisions and attach the final report.

Select **Progress** in the sidebar or click the gauge in the status bar. Switch chats to follow a different run. Open **All Macs** to browse runs on connected Macs.

- **Read the timeline.** Each step keeps its estimate, stage changes and notes. The overall percentage weights steps by estimated time. A measured job can report its own progress and ETA.
- **Review a result.** Open a report, inspect a folder or preview a screenshot. Earlier runs retain references to their files, so keep those files available.
- **Use the terminal.** Run `~/.local/bin/orca-progress show` in an Orca chat terminal. See [the agent skill](src/skills/orca-progress/SKILL.md) for the full workflow.

## Access and storage

Progress runs a trusted Node worker with workspace read/write access, private plugin settings and storage. It uses Orca’s local CLI and runtime to follow the selected chat, open files and send answers. The plugin registers the `progress` MCP server for new chats.

| Location | Contents |
| --- | --- |
| `~/.local/state/orca-progress/` | Per-chat event logs, answers and dashboard state |
| `~/.local/bin/` | Managed `orca-progress` and `orca-progress-mcp` launchers |
| Agent skill folders | The `orca-progress` skill in Claude Code, shared agent and Gemini skill directories |

Run history stays outside the repository by default. Saving runs into a project is optional. Review those logs before sharing them. Previewing files can start a loopback server with temporary URLs. Paired Macs can exchange dashboard data and requested file contents.

[Development and tests](DEVELOPMENT.md) · [Manifest](orca-plugin.json) · [MIT license](LICENSE)

Adapted from the [Paseo Progress plugin by Steve Castaneda](licenses/Progress.txt). Includes [Geist](licenses/Geist.txt) and [Lucide](licenses/Lucide.txt).
