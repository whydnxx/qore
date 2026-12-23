---
title: Roles
---

Each role can do what the ones to its right can, plus more. Set them in Settings, Members and roles.

| What                                    | Owner | Admin | Lead | Tester | Viewer |
| --------------------------------------- | ----- | ----- | ---- | ------ | ------ |
| View cases, runs and reports            | Yes   | Yes   | Yes  | Yes    | Yes    |
| Comment                                 | Yes   | Yes   | Yes  | Yes    | No     |
| Record results                          | Yes   | Yes   | Yes  | Yes    | No     |
| Log and update defects                  | Yes   | Yes   | Yes  | Yes    | No     |
| Create and edit cases, suites and plans | Yes   | Yes   | Yes  | No     | No     |
| Start, edit and finish runs             | Yes   | Yes   | Yes  | No     | No     |
| Delete cases, plans, runs and defects   | Yes   | Yes   | Yes  | No     | No     |
| Create and edit projects                | Yes   | Yes   | No   | No     | No     |
| Change workflows and custom fields      | Yes   | Yes   | No   | No     | No     |
| Manage integrations and API tokens      | Yes   | Yes   | No   | No     | No     |
| Invite people and change roles          | Yes   | Yes   | No   | No     | No     |
| Delete the workspace                    | Yes   | No    | No   | No     | No     |

Nobody can give or manage a role above their own. API tokens have a role too, and the same limits.

When you remove someone, the API tokens they made stop working and the invitations they sent are cancelled. When you give
someone a lower role, that happens to the ones above their new role. QORE names the tokens before you confirm, so you can
replace those that your CI uses.
