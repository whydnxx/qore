<!-- Security problem? Don't open a pull request. Follow SECURITY.md. -->

## What changes and why

<!-- Link the issue if there is one: Closes #123 -->

## How you checked it

<!-- What you ran or clicked through. For a change on screen, add screenshots at 390 px wide, in light and dark. -->

## Checklist

Tick what you did, and delete what doesn't apply. [CONTRIBUTING.md](../blob/HEAD/CONTRIBUTING.md) has the details.

- [ ] `bunx prettier --check .`, `bun run build`, `bun run test` and `bun run e2e` pass
- [ ] Tests cover the happy path, a wrong role, and another workspace asking for the same id
- [ ] Database changes are in a new migration, and no shipped migration is edited
- [ ] Changed screens work at 390 px wide, by keyboard, and in light and dark
- [ ] New dependencies have a permissive licence (MIT, ISC, BSD, Apache-2.0)
- [ ] No secrets, customer names or private addresses in code, tests or history
- [ ] I have the right to contribute this, under [LICENSE](../blob/HEAD/LICENSE) and
      [ADDITIONAL-TERMS.md](../blob/HEAD/ADDITIONAL-TERMS.md)
