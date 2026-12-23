# Working on QORE

## Where things are

| Path                         | Package         | What it holds                                                       |
| ---------------------------- | --------------- | ------------------------------------------------------------------- |
| `apps/api`                   | `@qore/api`     | The server and its tests                                            |
| `apps/api/src/kernel.ts`     |                 | How an endpoint and a module are written, and small helpers         |
| `apps/api/src/modules`       |                 | One file per server feature, or a folder whose `index.ts` lists it  |
| `apps/api/src/db/migrations` |                 | The schema, in order                                                |
| `apps/web`                   | `@qore/web`     | The web app                                                         |
| `apps/web/src/shell`         |                 | The frame around every screen: navigation, switcher, search         |
| `apps/web/src/pages`         |                 | The core screens                                                    |
| `apps/web/src/features`      |                 | One folder per optional feature                                     |
| `apps/web/src/registry.tsx`  |                 | The places where a feature can appear in the app                    |
| `apps/web/src/ui`            |                 | Shared components. Use these before writing new ones                |
| `apps/preview`               | `@qore/preview` | The app and the server as one static page, with sample data         |
| `apps/docs`                  | `@qore/docs`    | The documentation site                                              |
| `packages/shared`            | `@qore/shared`  | Types, roles and workflows that the server and the web app both use |
| `packages/reporter`          | `qore-reporter` | What sends results from Playwright and Cypress. Plain JavaScript    |
| `e2e`                        | `@qore/e2e`     | Browser tests of the built app                                      |

QORE is a [Bun](https://bun.com) workspace. `bun install` at the top installs everything, and there is one lockfile. Run
the scripts in the top `package.json` from the top folder: the server reads `.env` and `.data` from there.

Between packages, import by name: `@qore/shared/types`. A package can only import what its own `package.json` lists. The
web app never imports the server.

## Documentation

The site in `apps/docs` is made with [Zudoku](https://zudoku.dev). Pages are Markdown in `apps/docs/pages`, and
`apps/docs/zudoku.config.ts` sets their order. The API reference is made from the endpoint definitions.

```sh
bun run --filter @qore/docs dev
```

A push to `main` publishes it. In the repository's Settings, Pages, the source must be GitHub Actions.

## Adding a feature

A feature is a server module, a migration and a web folder. It registers itself in three index files and should not need
to change the core.

1. **Tables.** Add a migration. Every table that holds a workspace's data has `workspace_id`, a primary key of
   `(workspace_id, id)`, and foreign keys that include `workspace_id`. End with `...tenantTable('name')`, which turns on
   row level security. Never edit a migration that has shipped.
2. **Endpoints.** Use `endpoint({...})`. Pick the permission, describe `params`, `query` and `body` with zod, and use
   `c.sql`, which only sees the caller's workspace. Call `c.record` for each change: it writes the activity feed,
   updates open screens and tells other modules.
3. **Calling other servers.** Only through `env.fetch`, which refuses private addresses, and never inside the
   transaction: return a function from the handler, and it runs after the commit. For work that can wait or must be
   retried, write a row and send it from the module's `tick`.
4. **Credentials.** Add a `connections` entry to the module. The form, encryption and permissions come with it. Read the
   values with `openConnection`. Never return or log them.
5. **Web.** Export a `Feature`. Fill the slots you need. Read with `useGet`, write with `send`, then call `refresh`. Hide
   what a role can't do with `can`. The server is what enforces it.
6. **Tests.** Cover the happy path, a wrong role, and another workspace asking for the same id.

## Style

- `bun run format` before committing.
- Bun runs the server without a build. Write only types that can be erased: no enums and no parameter properties. Imports
  inside a package end in `.ts`.
- The code in `apps/api/src/modules` also runs in the browser preview, so keep Bun's own APIs to `main.ts` and tests.
- Call other servers only through `env.fetch`. Bun's `fetch` can't refuse private addresses.
- Comments say why, not what.
- One subject per file. When a feature or a screen grows past one, make it a folder: `index.ts` puts the parts together,
  and each part is named for what it holds. A feature imports from `ui`, never from a page.
- Icons come from Lucide, one set so their weight matches. Pick one that shows the thing or the action itself. If none
  does, use words alone.
- Words on screen: plain and short, sentence case, a button says what it does. An error says what to do next.
- Every screen works at 390 px wide, by keyboard, and in light and dark. Results are never shown by colour alone.
- What you contribute is under the same terms as the rest of QORE: [LICENSE](LICENSE) and
  [ADDITIONAL-TERMS.md](ADDITIONAL-TERMS.md). Contribute only what you have the right to.
- Keep the attribution and the About page reachable from every screen that shows them now.
- New dependencies need a permissive licence (MIT, ISC, BSD, Apache-2.0).
- No secrets, customer names or private addresses in code, tests or history.
