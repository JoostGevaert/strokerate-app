# Issue tracker: GitHub

Issues and specs live as GitHub issues on JoostGevaert/strokerate-app. Use the `gh` CLI.

- **Create** (a skill's "publish to the issue tracker"): `gh issue create --title "..." --body "..."`, with a heredoc for multi-line bodies.
- **Read** (a skill's "fetch the ticket"): `gh issue view <number> --comments`
- **List**: `gh issue list --state open`
- **Comment**: `gh issue comment <number> --body "..."`
- **Close**: `gh issue close <number> --comment "..."`
