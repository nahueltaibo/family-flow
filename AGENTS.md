# Working in Family Flow

Family Flow is one Node server (Fastify, the SQLite built into Node) with a no-build front end in `web/`. The [README](README.md) covers how it fits together, and the [plan](https://claude.ai/artifact/RULP6zdJEM7hnVAKbzMnWh) has the epics and stories.

## Every change

A change isn't done until all of these hold:

1. **It has test coverage.** Add or update tests in `test/*.test.js` for the behaviour you changed, including the refusals: wrong role, unknown device, bad input.
2. **A change to an existing flow updates its e2e test** in `e2e/` in the same PR.
3. **`npm test`, `npm run check` and `npm run e2e` pass.**
4. **New or changed areas have had a QA check in a local UI,** and you've read its report. See below.

The PR says what the tests cover and links the test report. See [Test report](#test-report).

## End-to-end tests

`npm run e2e` runs the Playwright suite in `e2e/` against a throwaway server it starts itself, on port 18090 with an empty data folder in the temp dir. Install the browser once with `npx playwright install chromium`.

- **`setup.spec.js` runs first.** It does the real first-run setup in the UI and saves the admin's device for the other specs.
- **Each spec seeds what it needs** through the API with the helpers in `e2e/fixtures.js`, and uses its own made-up kid so specs don't share balances or tasks.
- **A second device is `devices.blank()` or `devices.as(member)`,** each its own browser context.
- **Wait on what the page shows,** never a fixed sleep.
- **CI runs it on every PR,** and uploads the HTML report when a test fails. Reports and traces never go in the repo.

## Check it in a local UI

The e2e suite covers the main flows, so QA doesn't walk through all of them again. A Sonnet subagent checks only what's new or changed. Start a throwaway local server:

```bash
FF_DATA_DIR="$TEMP/ff-check" PORT=18071 node src/server.js
```

Then spawn a subagent with `model: sonnet` to use the app in a browser at `http://localhost:18071`. Its brief names:

- **What changed,** and the flows to walk through as each role it touches (admin, parent, kid).
- **What to try that should fail:** wrong PIN, a kid opening an admin action, an empty form.
- **Light and dark,** and a phone-sized viewport, when the change touches layout.
- **What to report:** each flow as pass or fail, with a screenshot and any console error for a failure, published as the test report below.
- **Missing coverage:** any flow it walked with no e2e test, or with one that no longer matches the page. Add or update that test before the PR merges.

Fix what it finds and run it again. Afterwards stop the server and delete the data folder.

- **Never point the check at family.taibo.ca.** That's the family's real data.
- **Use made-up names and PINs,** never the family's.
- **A second device** is a second cookie jar: a separate browser context, or `curl -c`.
- **The first run shows setup.** To start from a family that already exists, seed the database before starting the server.

## Test report

Every PR that changes what someone sees or does links a test report for the areas QA walked through. A PR with no visible change says so instead.

- **The report is a private Claude artifact,** one per branch, titled after it, like `e2-tasks test report`. Screenshots never go in the repo.
- **It shows each tested flow:** what was done, pass or fail, and a screenshot of the final state. Add the failure case when the change is about a refusal or an error message.
- **A rerun updates the same artifact,** so the link in the PR stays current.
- **The PR description** carries the report's link and a short pass/fail list, so the PR still reads on its own if the report is gone.
- **Made-up data only.** A screenshot with the family's real names or events never goes in.

## Conventions

- **Every `/api` route sets `config.access`:** `public`, `device`, or an action from `src/permissions.js`. New actions go in that file.
- **Check the household on every query.** A record from another family must look like it doesn't exist.
- **Change notices carry ids only.** The page refetches through the API.
- **Schema changes are new numbered files** in `src/db/migrations/`. Never edit one that has shipped.
- **Record who changed what** with `recordAudit`. Never log a PIN.
- **The front end stays build-free:** plain ES modules, and `h()` from `web/dom.js` so names can't inject markup.
- **Merging to main deploys to family.taibo.ca on Fly.io.** Work on a branch and open a PR.
- **Merge once green.** After opening a ready (non-draft) PR, run `gh pr checks <n> --watch --fail-fast`. When every check passes, run `gh pr merge <n> --squash --delete-branch`. Skip this when the user says to wait or asks for review first.
- **Push once, when the change is ready.** Every push to an open PR runs Test and E2E on paid Actions minutes. Run `npm test` and `npm run e2e` locally first, and open the PR as a draft if you'll keep pushing: drafts skip CI until marked ready.
- **Worktrees live in `worktrees/`** at the repo root, which git ignores: `git worktree add worktrees/<branch> -b <branch> origin/main`. Remove the worktree and its branch once the PR merges.
