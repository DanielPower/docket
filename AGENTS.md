# Docket: notes for agents

Docket is a self-hosted document archive (see `README.md`): a Fastify + Postgres
server in `server/` and a React + Vite web UI in `web/`, in one npm workspace.

## UI work

**Read [`docs/DESIGN.md`](docs/DESIGN.md) before any change to the web UI, and
follow it.** It defines the design tokens (in `web/src/global.css`), the
shared building blocks (in `web/src/ui.module.css`), how colour is used by
role, the date format (`YYYY-MM-DD` everywhere), and the checks to do before
finishing. Use tokens and shared classes instead of raw values; if something
new is needed, add it there and document it in `docs/DESIGN.md`.

- Styles go in the component's `*.module.css`; `web/src/global.css` holds only
  variables and element defaults (`web/scripts/check-css-modules.mjs` enforces
  this and flags unused classes).
- Every UI change must work in light and dark mode and on a phone (390px wide).

## Checks

```bash
npm run typecheck   # server and web, plus the CSS modules check
npm test            # server and web unit tests
npm run build       # web build
```
