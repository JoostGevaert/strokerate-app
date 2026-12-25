# strokerate.app

Offline rowing computer for your phone. `README.md` maps the code, the outing file format, publishing and how to run the tests.

- Plain static site: ES modules, plain CSS, no build step and no npm dependencies. Vendored libraries live in `site/**/vendor/`.
- `node --test test/*.mjs` runs every test.

## Rules

- **UI text** (labels, buttons, menus, messages, any page): follow `docs/agents/ui-text.md`.

## Agent skills

### Issue tracker

Issues live in GitHub Issues on JoostGevaert/strokerate-app. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` and `docs/adr/` at the repo root, created when needed. See `docs/agents/domain.md`.
