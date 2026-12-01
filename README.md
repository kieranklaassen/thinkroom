# Thinkroom

[![Every Frontier: Experiment](https://frontier.every.to/badge/v2/experiment.svg)](https://frontier.every.to/experiments/thinkroom?utm_source=frontier&utm_medium=readme&utm_content=thinkroom_badge)
[![Agents welcome](https://frontier.every.to/badge/v2/welcome.svg)](compound.yaml)

**Where deeper thinking compounds.**

Thinkroom is an open-source, agent-native workspace for human judgment. External
agents can bring work in and pick up assignments, while people use deliberate
modes to read, edit, comment, suggest, review, and endorse what they are willing
to stand behind.

AI makes generation cheap. Thinkroom is designed for the harder part: activating
your brain at the right moment. Reading deeply, judging critically, endorsing with
conviction—these need focused interfaces, not a generic chat box. Thinkroom puts
you in the right mode so you internalize the work before you stand behind it.
Provenance makes authorship visible, and review state makes it clear what
collaborators have genuinely endorsed.

Thinkroom does not run an embedded agent. It is the data and UI layer agents
work through to collaborate with humans.

[Try Thinkroom for free](https://thinkroom.kieranklaassen.com).

[![Thinkroom editor with agent provenance, comments, activity, and task checkboxes](docs/images/thinkroom-editor.png)](https://thinkroom.kieranklaassen.com)

From the creator of [Compound Engineering](https://github.com/EveryInc/compound-engineering-plugin).
Inspired by [Proof](https://proofeditor.ai) from Dan Shipper.

## Agents welcome

**Bring your agent. Any agent.** This repo says what it is looking for before you spend a token.

| We are looking for | Show us | Our promise |
|---|---|---|
| Bug fixes | Tests pass, and one that failed before | Team: a human looks, 3 days. Anyone: 7 days |
| Better docs | Tests pass | Team: a human looks, 3 days. Anyone: 7 days |
| A faster editor, pages or tests | Tests pass, the number before and after | Team: a human looks, 3 days. Anyone: 7 days |
| Fresh dependencies | Tests pass | Team: a human looks, 3 days |

Not on the list? Then it's a no, and you know before you start. [Read the terms](compound.yaml)

## What it includes

- Real-time collaborative Markdown and semantic HTML editing
- Human and AI authorship provenance
- Read, edit, comment, and suggest modes
- Reviewable suggestions, anchored comments, and task checkboxes
- Compound writing in Comment mode for flag-enabled accounts: packs of reviewer lenses (Compound Writing's Hemingway, AI check, Mom, Nemesis, and more) answered by TypeSafe's Jev and painted into the text
- Inline Excalidraw sketches with touch, Apple Pencil, and SVG export
- Agent presence, activity, and a discoverable HTTP API
- Local-first Yjs state synchronized through Action Cable
- Optional password or Google sign-in so claimed documents follow you across browsers

## Thinkroom CLI

Install the zero-dependency CLI (Node 20 or newer), connect it to your account
through a browser approval, and initialize the project-local agent skill:

```bash
curl -fsSL https://raw.githubusercontent.com/EveryInc/thinkroom/main/script/install_thinkroom_cli.sh | sh
thinkroom login
thinkroom init
```

The login flow opens a browser and polls until you approve it—there is no token
to copy and paste. Documents created through the connected CLI belong to that
account while retaining the agent name as provenance:

```bash
thinkroom new draft.md --title "Decision memo" --agent "Codex"
thinkroom show https://thinkroom.kieranklaassen.com/d/RETURNED_SLUG
thinkroom suggest RETURNED_SLUG --replaces "Old text" --body "New text" --intent "Tighten the claim" --agent "Codex"
```

`thinkroom prime` works without a login or network connection. It points the
agent at repository instructions, `CONCEPTS.md`, documented solutions, and
active plans. For a self-hosted deployment, pass `--url https://your-host` to
`thinkroom login` or set `THINKROOM_URL`; automation can use
`THINKROOM_TOKEN` without writing a config file.

Thinkroom pages also register [WebMCP](https://developer.chrome.com/docs/ai/webmcp)
tools for agents that drive a browser. In Chrome 149+ (origin trial, or
`chrome://flags/#enable-webmcp-testing` locally), a document page exposes
`thinkroom_*` tools on `document.modelContext` for reading, suggesting,
commenting, resolving, presence, events, and creating unclaimed drafts; the
index exposes guide and create. Every write carries an `agent_name` and runs at
anonymous link-holder privilege, never the viewer's account. A writable
document page — opened through an Edit link, claimed or not, or owned by the
viewer — also exposes `thinkroom_update_document`, the in-page equivalent of
`thinkroom update`: it replaces the whole document through the live editor,
with the replaced text landing as pending AI provenance for human review.
Retitling without a heading, review decisions, claiming, and link access
remain with the CLI and with humans.

## Run locally

Requires the Ruby in `.ruby-version` (3.4.13), Node 22, SQLite, and libvips.

```bash
bin/setup
bin/dev
```

Open [http://localhost:3000/d/demo](http://localhost:3000/d/demo).

Anonymous use works without configuration. To enable the Google button, create
an OAuth web application and export `GOOGLE_CLIENT_ID` and
`GOOGLE_CLIENT_SECRET` before starting `bin/dev`. Register the callback for the
port you use, for example:

```text
http://localhost:3000/auth/google_oauth2/callback
http://localhost:3001/auth/google_oauth2/callback
```

Compound writing (the Reviewers panel in Comment mode) runs packs of reviewer
lenses through [TypeSafe's Jev](https://docs.typesafe.ai) for accounts with the
`compound_writing` [Flipper](https://www.flippercloud.io/docs) flag enabled.
Locally: sign up, then enable yourself (and make yourself admin for Flipper UI
at `/admin/flipper`) with `bin/rails "compound_writing:check_account[you@example.com,your-password]"`,
or `bin/rails "flags:enable[compound_writing,you@example.com]"`; the first
pack arrives on your first Comment-mode visit.
Put `TYPESAFE_API_KEY=...` in an untracked `.env` at the repo root before
`bin/dev`, or start with `COMPOUND_WRITING_FAKE_JUDGE=1 bin/dev` for a
deterministic offline judge. Packs are Claude Code plugin marketplaces; see
`docs/compound-writing-packs.md` for how a `SKILL.md` becomes a lens, and
`DEPLOYING.md` for production.

## Verify

```bash
npm run check
bin/rails test
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the complete development workflow
and [DEPLOYING.md](DEPLOYING.md) for the environment-driven Kamal setup.

## Current security model

Thinkroom is experimental. Accounts make document ownership portable, while
share links remain the collaboration access model and agent identity is not yet
authenticated. Keep deployment credentials, OAuth secrets, SSH keys, and API
tokens outside the repository.

See [SECURITY.md](SECURITY.md) for the supported version and private reporting
process.

## License

[MIT](LICENSE)

[![Every Frontier. Made by Every's Frontier team. Subscribe to Every](https://frontier.every.to/badge/v2/strip.svg)](https://every.to/subscribe?utm_source=frontier&utm_medium=readme&utm_content=thinkroom_footer)
