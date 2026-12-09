# Roadmap

What Corbot should grow next, by area. Priorities: **P1** closes a visible gap, **P2** adds depth,
**P3** is platform work. Effort: **S** ≤ 2 days, **M** 3–5 days, **L** 1–2 weeks, **XL** more.

Status: [ ] todo · [~] in progress · [x] done

## 1. Library and files

Today: one flat page of every Bot's files, type tabs, search by name or Bot, open and download.

- [x] **P1·M** Side tree: All files, Recent, Out of folder, Favourites, Trash; an Agents section and a
      Workflows section, each with counts; collapsed state remembered.
- [x] **P1·L** Folders as placement only (nothing moves on disk): create, rename, delete, move,
      place, restore; five levels, 500 folders, 20 000 placements; optimistic writes with rollback.
- [x] **P1·M** Views: mosaic (large pictures and file cards with a type badge and a provenance line),
      grid, list grouped by day (size · conversation · Bot · folder · date).
- [x] **P1·M** Folder tiles showing the three newest files, owner and a menu.
- [x] **P1·S** Type filters with counts, sort (newest, largest, name), search on file name or
      conversation title.
- [x] **P1·M** Built-in viewer (markdown, text, image, PDF, audio, video, spreadsheet, document) and
      a gallery for pictures; open externally, reveal, download.
- [x] **P1·M** Multi-selection (click, Ctrl, Shift, rubber band) with an action bar: download, move,
      delete; toasts with undo.
- [~] **P1·L** Drag and drop for files and folders, including "out of folder" and a new-folder target;
      the drag chip explains a refusal; undo after every move.
- [ ] **P2·M** Where files come from: attachments, files an agent produced, workflow outputs; an agent
      tool to file its own outputs.
- [ ] **P2·M** A Files panel per conversation and per Bot, and a storage page (bytes by type, by Bot,
      by conversation, free space).
- [ ] **P3·S** File states (missing, remote, failed with retry); missing files leave the Library.

## 2. Chat

- [~] **P1·S** Emoji reactions from the user are in; an agent tool to react comes later.
- [~] **P1·M** Pinned messages, day markers and the unread marker are in; a scroll rail and a
      virtualised list remain.
- [~] **P1·M** Search inside a conversation is in; the search across every Bot has its API, its
      window comes next.
- [~] **P1·M** Message actions: reply with quote, copy, pin, mark unread and delete are in; branch
      from here, read aloud and channels come with threads.
- [x] **P1·M** Collapsible thinking/steps row with a trace beside it.
- [~] **P1·L** Composer: drafts now survive a reload and a failed upload can be retried; thumbnails,
      progress and the send-shortcut choice remain (dictation and the add-to-prompt menu exist).
- [ ] **P2·M** Skill picker by `$slug`, and "try this skill" without sending.
- [ ] **P2·M** Context ring: fill, tokens, auto-compaction threshold, "compact now".
- [ ] **P2·L** Rich approval cards: accept, decline, always allow (keys 1 and 2); choice questions;
      plan cards; secret cards; payment cards.
- [ ] **P3·S** Bubble colour and conversation background per Bot.

## 3. Threads and the queue

Done in this pass: the Threads page lists every conversation with its role, its last words and what
it owes; tabs for all and unread; the items waiting for the person and the agents at work; a
composer that starts a conversation with the Bot of your choice.

- [~] **P1·M** Thread tabs are in, with an "archived" group in the menu; reordering and a draft
      tab remain.
- [~] **P1·S** A thread is titled from its first message; titles written by the model remain.
- [~] **P1·M** Rename, archive and restore are in; delete has no undo yet, and branch from here,
      run in a new thread, older messages and unread badges remain.
- [ ] **P1·L** Visible queue above the composer: reorder by drag or keyboard, edit, remove, steer or
      send now, reasons for waiting, survives a restart.
- [ ] **P2·M** "While the agent is working" mode: steer the running turn or queue, per Bot with a
      server default.

## 4. Sidebar and navigation

- [~] **P1·L** Groups are in (waiting for you, unread, pinned, the rest) with a place for hidden
      Bots; folders three levels deep remain.
- [~] **P1·M** Menu per Bot: new conversation, pin, read or unread, settings, hide and restore,
      delete with undo are in; mute, duplicate and move remain.
- [ ] **P2·M** Tabs (All, Unread, one per folder) with counts.
- [ ] **P2·M** Drag to reorder; order by manual, recent or unread.
- [ ] **P2·M** Page rail (dashboard, workflows, tasks, calendar, usage, library, settings), pinnable.
- [ ] **P3·L** Floating Bot dock above other applications.

## Marketplace

Apps, ready-made agents and skills are one place: the Marketplace has a section for each, and the
connected apps are listed beside them.

- [x] **P1·M** One page with three sections (apps, agents, skills), the connected apps beside them,
      and a section for the skills the app ships with.
- [x] **P1·L** A catalogue of ready-made agents that covers the job families: 520 agents in 26 sections
      (work, documents, design, research, data, automation, coding, management, networks and security,
      engineering, finance, legal, human resources, sales, marketing, customer care, logistics, health,
      teaching, construction, crafts, hospitality, public service, science, media, other), each section
      folded to eight cards with a "show all" button.
- [ ] **P2·M** Publish a skill or an agent from one account to another.

## 5. Bots

- [~] **P1·L** Settings have an Access section and autosaved instructions; the regrouping into
      brain, knows, does and rules remains.
- [x] **P1·M** Editable instructions: saved as they are typed, checked against the version the editor
      started from, with the earlier versions kept and one click to take the last change back.
- [~] **P1·M** Access levels per Bot are in (workspace only, ask first, full access), enforced on the
      app's tools and stated in the Bot's prompt, with a confirmation when widening; allowed folders
      remain.
- [x] **P1·S** Duplicate, hide and restore, delete with undo.
- [ ] **P2·L** Ordered fallback models (switch on usage limit or provider error) with a badge in the
      header.
- [ ] **P2·M** Notifications per Bot (all activity, only when it needs me, nothing), mute, rules.
- [ ] **P2·M** Avatar editor (shapes, expressions, exact colours, imported image).
- [ ] **P2·M** Publish and install Bot templates with a review of their sections.
- [ ] **P2·L** Memories per Bot with a choice of source; shared tables.
- [ ] **P3·M** Import existing Bots from a folder or another tool, with a review list.
- [ ] **P3·XL** More providers: OpenAI-compatible endpoints, detection of local model servers,
      ACP agents.

## 6. Workflows

Today: chains of steps with templates, run on demand.

- [ ] **P1·XL** Canvas editor: trigger, prompt, agent, LLM, condition, approval, output, image and
      file nodes; typed edges; yes/no branches.
- [~] **P1·L** Template fields with an insert-field picker and typed, validated answers are in; the
      condition language remains.
- [~] **P1·L** Triggers: manual, schedule and webhook are in; the app connectors remain.
- [x] **P1·L** Inspectable runs: status and output per step, stop, retry from the failed step, history.
- [~] **P2·M** Versions are in (a snapshot per save, fifty kept, restore); preview and run-from-version
      remain.
- [ ] **P2·M** Output steps: notify, channel, GitHub, Discord, Telegram, Slack.
- [ ] **P2·L** Folders, tabs, search, undo and redo, autosave with a three-way merge on conflict,
      read-only mode.
- [x] **P2·M** Portable export and import as a file.
- [ ] **P2·M** Agent tools to read, edit and run workflows.
- [ ] **P3·L** Media steps (image, video) with a model catalogue.

## 7. Routines and calendar

- [x] **P1·M** Rich schedules: hourly, daily, weekdays, weekly, monthly, every N minutes, free cron,
      once (then paused); a time zone per routine; nothing runs more often than every three minutes.
- [x] **P1·M** Policies: wait or skip when the Bot is busy, skip or run once for a missed occurrence,
      an optional daily token limit.
- [~] **P1·S** Run history is in (status, reason, source, "ran late"); the link to the message remains.
- [x] **P1·M** Inbound webhooks per routine: its own address, an optional event type, receipts
      (started or ignored, with the reason), rate limit; event data is marked as data, never as
      instructions.
- [ ] **P2·M** Quiet runs (no notification), a check script before a run, run in its own thread.
- [ ] **P2·S** Calendar: create a routine from a slot; open the routine or the Bot.
- [ ] **P3·M** Result destinations with delivery states and a resend button.

## 8. Apps, connectors and messaging

Today: connected apps through one aggregator; no chat integrations.

- [~] **P2·L** The catalogue and the browser sign-in flow already run on the connected-apps
      service; every app now has a page. Key and local setup flows remain.
- [x] **P2·M** Access control per app: an app is open to every Bot until it is closed to one, and
      a Bot that may not use it is refused.
- [ ] **P2·M** Agent tools to suggest, test, enable and disable an app.
- [x] **P2·M** Approval cards for sensitive actions, now answering to the keyboard (1, 2, 3).
- [x] **P2·M** Signed inbound webhooks, with their own section in the settings.
- [ ] **P2·XL** Messaging connectors: Telegram, Discord, Slack, WhatsApp (mentions, direct messages,
      threads, approvals, history).
- [ ] **P3·M** GitHub connector (tools and command line).
- [ ] **P3·L** Browser extension (side panel, tab sharing).

## 9. The Bot's browser and computer

- [ ] **P2·L** Structured browser tools (open, snapshot, click, type, fill, wait, screenshot, script)
      with persistent tabs and a profile per Bot.
- [ ] **P2·M** User takeover (the agent leaves the tab alone), element picker.
- [ ] **P2·M** Filling secrets without ever seeing them (the vault, extended to the browser).
- [ ] **P3·L** Built-in terminal per Bot; sub-agents.

## 10. Accounts, teams and roles

- [ ] **P2·M** Roles (owner, admin, member) and access levels per Bot.
- [ ] **P2·M** Invitations (link, email, QR) and ownership transfer.
- [ ] **P2·S** Audit log (sign-ins, role changes, access changes).
- [ ] **P3·M** Account deletion with a delay and a cancel window.
- [ ] **P3·L** Company sign-in (OIDC).

## Usage

Done in this pass: the estimated cost in US dollars, per provider, per model, per Bot and per day;
the daily chart; the totals; the breakdown table; and a note on where the estimates come from.

## 11. Platform

- [x] **P2·M** Staged update rollout (a release can name the share of installs it goes to) and the
      updater waits for the Bots to be idle.
- [~] **P2·M** A Dockerfile and docs/SELF-HOSTING.md are in; the image has not been built yet (no
      container engine on the machine it was written on).
- [x] **P2·S** Diagnostics export (one file: versions, what runs, how much there is, last log lines)
      and every log line goes through the same mask, so no key or token reaches a log file.
- [~] **P2·L** The page follows the direction of the language and the checker reports translations
      that may no longer fit; the languages themselves still have to be written.
- [ ] **P2·L** Shared design system with a component catalogue and accessibility gates.
- [~] **P3·M** Code signing is wired (build configuration, notarization, a signing script that says
      what it skipped, docs/RELEASING.md); it signs once a Windows certificate and an Apple account
      are provided.
- [ ] **P3·M** Themes (importable palettes, light, dark, system).
- [x] **P3·S** Status page: a page to bookmark, a short form for monitors, and a section in the
      settings, all fed by the same six checks.
- [ ] **P3·M** Optional telemetry with an allow-list of events.

## 12. Mobile

Today: the web app installed as a PWA; phones watch a Bot's screen through pictures.

- [ ] **P3·XL** Native iOS and Android app with push notifications and QR pairing.
- [ ] **P3·L** Over-the-air updates.
- [ ] **P3·XL** Offline mode, widgets, watch.

## Suggested order

1. Library: tree, folders, views, viewer, selection (§1)
2. Chat: reactions, pins, search, message actions (§2)
3. Threads: tabs, automatic titles, archiving (§3)
4. Sidebar: groups and the per-Bot menu (§4)
5. Bots: settings panel, editable instructions, access levels (§5)
6. The visible queue (§3)
7. Routines: schedules, policies, history, webhooks (§7)
8. Workflows: template fields, triggers, inspectable runs (§6)
9. Apps: catalogue, access control, approval cards (§8)
10. Platform: diagnostics, secret masking, staged rollout (§11)
