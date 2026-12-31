<!-- fork-showcase:start -->

# kargnas/t3code · Unofficial fork

This personal fork of [T3 Code](https://github.com/pingdotgg/t3code) adds a persistent bot that works across projects. Ask it to start coding threads, review its progress from your phone, or let a second machine take over when the first goes offline.

**Fork downloads** · [macOS (Apple silicon) and Windows (x64)](https://github.com/kargnas/t3code/releases) · [Linux server (x64 and arm64)](#run-the-bot-on-a-linux-server) · [Android APK](https://github.com/kargnas/t3code/releases/tag/android-latest)

## Keep the bot beside your work

Open **Bot** from the sidebar. On desktop, press <kbd>Alt</kbd> + <kbd>&#96;</kbd> from another app to open the floating window. When you switch back to work, the composer stays on top and the conversation moves behind other windows. Click the composer or a visible part of the conversation to bring it back to the front. Hovering makes it easier to read but leaves it where it is.

The **Coding** tab shows what the bot started, grouped by repository and status. Here, the bot is testing an offline map while you discuss which trail to feature.

<p align="center">
  <img src="./docs/fork-readme/floating-bot.webp" width="388" alt="Floating bot discussing offline maps and recommending a trail to feature" /><img src="./docs/fork-readme/coding.webp" width="342" alt="Coding tab with one map test running and four finished threads grouped under Trail Atlas and Field Notes" />
</p>

## Answer questions and review to-dos

In **Questions**, pick the bot’s recommendation, write your own answer or choose **Answer later**. Links in a question and its options open without picking an answer. Choose **Decline** to close just that question and tell the bot immediately. Press the **✕** on a question and confirm to ignore it: it leaves the list without approving or declining anything, and the bot gets no message. A question you have dealt with folds to two lines, what it asked and what you answered, so the next one is in sight. Press it to open it again, and change the answer as long as you have not sent it. In **To-dos**, each open to-do tells when it was added and when it was last worked on, and finished work that waits for your review is boxed by group. Close one item or a whole group with its round check, or the whole section with **Close all**, and press **Undo** within ten seconds to bring it back. Swipe an item to the left to close it at once, on the phone or with two fingers on a Mac trackpad. On web and desktop, press **Regroup by service** under the list to have the bot sort the unclosed items into one group per service. Right-click an unclosed item, or long-press it on the phone, and choose **Mention this** to put it in your next message. Unfold an item, a closed one too, and press **Go to related message** to go to the message that added it, handed it over, told its result or closed it. When there are several, you pick one from a list.

<p align="center">
  <img src="./docs/fork-readme/questions.webp" width="364" alt="Questions tab with the first question folded to its text and the answer Pine Loop, and the next one open with a recommendation, a field for a different answer and an ✕ to ignore it" />
  <img src="./docs/fork-readme/todos.webp" width="364" alt="To-dos tab with a boxed group of three items waiting for review, a round check beside the group and each item, a Close all button for the group and for the section, and a Regroup by service button under the list" />
</p>

## Follow the bot from your phone

On **mobile**, answer a question right under the message that prompted it. [Reply to one message](./docs/user/thread-sidebar.md#talk-to-the-bot) with a long press, and tap the quote above your reply to go back to the original. A mark on the corner of each bot message tells its tone by icon and color, and the button beside the machine name switches between messages only and every step. Open the work drawer for the same four tabs as the floating window.

The **Tokens** tab splits usage across the conversation, routines and delegated tasks. Filter by machine to see where the work ran.

<p align="center">
  <img src="./docs/fork-readme/mobile-bot.webp" width="316" alt="Android bot conversation with a trail recommendation and an inline answer card, with an ✕ to ignore the question" />
  <img src="./docs/fork-readme/tokens.webp" width="322" alt="Floating window’s Tokens tab showing sample hourly usage, estimated cost and filters for two machines" />
</p>

## Switch machines and track pull requests

[Pair two trusted machines](./docs/user/thread-sidebar.md#sync-the-bot-between-trusted-machines) to sync bot messages, files and schedules, and move the bot from one to the other from its header. It goes on with the same conversation and model. Open the sync status on either machine to see which local files it skipped and why. Choose a machine in the bot header to keep its conversation on screen, or turn on **Follow the running bot** to move with the bot.

**Thread badges** use the latest reply and linked pull request states to flag work in review, awaiting merge, merged or deployed. You can customize the rules and icons.

<p align="center">
  <img src="./docs/fork-readme/sync.webp" width="396" alt="Bot sync showing Studio running the bot and Cabin connected as its synced backup" />
  <img src="./docs/fork-readme/thread-status.webp" width="291" alt="Four Trail Atlas threads with icons for merged, awaiting merge, deployed and in review beside the timestamps" />
</p>

_The screenshots use fictional projects, conversations, machine names and usage data._

## Run the bot on a Linux server

On an x64 or arm64 Linux server, install the `t3` server and command line from this fork’s newest nightly:

```sh
curl -fsSL https://raw.githubusercontent.com/kargnas/t3code/main/scripts/install.sh | sh
```

Start it with `t3 serve`, or run `t3 up --lan` to keep it running in the background and [connect your other devices](./docs/user/remote-access.md#pair-over-a-lan-or-private-network) over your network or Tailscale. This fork’s builds do not include T3 Connect. `t3 update` moves the server to this fork’s newest nightly. While it runs in the background, you can also update it from the app.

## More in this fork

- **Thread list** — Switch between **Projects** and **No project** without losing your place. On web and desktop, one button shows or hides the threads agents started, with its own setting on each side; on mobile it is in the **No project** filter. On web and desktop, archive a settled thread from its row, or several at once from the right-click menu. [Mute one thread’s completion notifications](./docs/user/thread-sidebar.md#sidebar-layout-and-organization) from its menu on any device; approvals, questions and failures still reach you.
- **Web and desktop** — Open the repository from the chat header, jump to queued messages and preview how many older threads a bulk archive will move. Click a skill in the composer to turn it into [plain text](./docs/user/composer.md#commands-and-skills).
- **Bot chat** — React to a message with an emoji, and get a 👌 back from the bot in place of a written reply. Reply to any message with a quote that leads back to it, switch between messages and the full timeline, steer an active turn and tuck the desktop panel against a screen edge. In the floating panel and on mobile, [send follow-ups](./docs/user/thread-sidebar.md#talk-to-the-bot) while earlier messages upload and retry a failed message from its bubble. There you can also send, edit or remove the messages that wait their turn, right at the end of the conversation. In the floating panel, type `$` to pick one of the bot’s skills from a list.
- **Mobile** — Search and pin projects, start another thread in the same project from a row’s menu, rewind a prompt into the composer and check the context meter and reasoning level as you type. In the bot’s work drawer, **To-dos** splits into **Review** and **Open**, and each section folds when you tap its title.
- **Android** — Keep the connection active in the background, stay on the same page when the system text size changes, and check for APK updates from this fork.

The original project's README and official download links follow below.

---

<!-- fork-showcase:end -->

<p align="center">
  <a href="https://t3.codes">
    <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="T3 Code logo" />
  </a>
</p>

<h1 align="center">T3 Code</h1>

<p align="center">The open-source control plane for coding agents.</p>

<p align="center">
  <a href="https://t3.codes/download"><strong>Download</strong></a> ·
  <a href="https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824">iOS</a> ·
  <a href="https://play.google.com/store/apps/details?id=com.t3tools.t3code">Android</a> ·
  <a href="https://app.t3.codes">Web</a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="https://discord.gg/jn4EGJjrvv">Discord</a>
</p>

<p align="center">
  <a href="https://t3.codes">
    <img src="./.github/readme/hero.webp" width="100%" alt="T3 Code on desktop with a finished Claude thread, next to the phone app asking to approve a command from Codex" />
  </a>
</p>

T3 Code runs the coding agents on your machine and gives them one fast interface. Start a thread at your desk, then approve the next step from your phone.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, T3 Code can control it.

## What you get

- **Your subscriptions.** T3 Code does not resell tokens. It drives the agents you are already signed in to.
- **Every agent in one place.** Change models in the middle of a thread. Let Claude hand a task to Codex.
- **Desktop, web, and phone.** One server, and every client shows the same threads. There are apps for iOS and Android.
- **Remote ready.** Run agents on any machine. Connect over your local network, Tailscale, or [T3 Connect](./docs/user/remote-access.md).
- **Git built in.** Each thread can work in its own worktree. Review the diff, then commit, push, and open a pull request with one button.
- **Fast.** Performance is a feature here. We measure it, and we treat a dropped frame as a bug.
- **Open.** Source code is MIT licensed. If you don't like something, fork it under your own branding (see [Trademarks and forks](#trademarks-and-forks)).

## Install

### Desktop app

[Download T3 Code](https://t3.codes/download) for macOS, Windows, or Linux. You can also use a package manager:

| Platform       | Command                                                              |
| -------------- | -------------------------------------------------------------------- |
| macOS          | `brew install --cask t3-code`                                        |
| Windows        | `winget install T3Tools.T3Code` or `scoop install extras/t3code`     |
| Arch Linux     | `yay -S t3code-bin`                                                  |
| Nix            | `nix profile add github:NixOS/nixpkgs/nixos-unstable#t3code`         |
| Debian, Ubuntu | `.deb` from [Releases](https://github.com/pingdotgg/t3code/releases) |

If you haven't added the Extras bucket, run `scoop bucket add extras` before installing with Scoop.

### Command line

This installs the `t3` command. Run `t3` to start the server and open the web app.

```bash
curl -fsSL https://t3.codes/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://t3.codes/install.ps1 | iex
```

To try it once without an install, run `npx t3@latest`.

### Phone

Get the app from the [App Store](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or [Google Play](https://play.google.com/store/apps/details?id=com.t3tools.t3code). Then follow [remote access](./docs/user/remote-access.md) to connect it to your computer.

### Sign in to an agent

T3 Code needs one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`.

[Provider setup](./docs/user/install.md#providers) has the steps for each agent. [Install T3 Code](./docs/user/install.md) covers nightly builds, AppImage, WSL, and NixOS.

## "Wait, what are you selling me?"

Nothing. We built T3 Code because we wanted the best possible development experience with agents. We were inspired by existing solutions like the Codex desktop app, Conductor, Claude Desktop and Cursor Glass, but none met our bar.

We wanted something performant, remote-ready, and truly open. If we ever go the wrong direction, we want you to have everything you need to fork the source code and build the tool that you want, under your own name and branding.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Contributing

We have limited review capacity. Small, focused fixes are the most likely to be merged. Features need an approved discussion first.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Put feature requests in [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas).
- Build from source with the [development runbook](./docs/operations/00_development.md#first-checkout). The [architecture overview](./docs/internals/01_architecture.md) explains how it works.
- Get help in [Discord](https://discord.gg/jn4EGJjrvv).

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks and forks

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code** name, wordmark, logos, and application icons.

If you fork, redistribute, or build on T3 Code's source code:

- **Use your own branding.** Replace the T3 Code name, wordmark, logos, and application icons in any public fork, redistributed build, website, package, or app store listing.
- **Be explicitly clear that your project is unofficial.** Do not use the T3 Code name, wordmark, logo, or branding in your own projects without making it unmistakably clear that your project is unofficial and not affiliated with or endorsed by T3 Tools, Inc.

Using our name, wordmark, logo, or branding in a way that suggests official status or affiliation is trademark infringement and unlawful. **Any project indicating or implying that it is an official version of T3 Code when it is not will be pursued to the full extent of the law.**

See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
