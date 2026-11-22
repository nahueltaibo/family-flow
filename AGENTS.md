# Working in Family Flow

Family Flow is one Node server (Fastify, the SQLite built into Node) with a no-build front end in `web/`. The [README](README.md) covers how it fits together, and the [plan](https://claude.ai/artifact/RULP6zdJEM7hnVAKbzMnWh) has the epics and stories.

## Every change

A change isn't done until all three of these hold:

1. **It has test coverage.** Add or update tests in `test/*.test.js` for the behaviour you changed, including the refusals: wrong role, unknown device, bad input.
2. **`npm test` and `npm run check` pass.**
3. **A Sonnet subagent has tried it in a local UI,** and you've read its report. See below.

The PR says what the tests cover and links the test report. See [Test report](#test-report).

## Check it in a local UI

Tests drive the API, so they miss what the page does. After the tests pass, start a throwaway local server:

```bash
FF_DATA_DIR="$TEMP/ff-check" PORT=18071 node src/server.js
```

Then spawn a subagent with `model: sonnet` to use the app in a browser at `http://localhost:18071`. Its brief names:

- **What changed,** and the flows to walk through as each role it touches (admin, parent, kid).
- **What to try that should fail:** wrong PIN, a kid opening an admin action, an empty form.
- **Light and dark,** and a phone-sized viewport, when the change touches layout.
- **What to report:** each flow as pass or fail, with a screenshot and any console error for a failure, published as the test report below.

Fix what it finds and run it again. Afterwards stop the server and delete the data folder.

- **Never point the check at homelab-p1.** That's the family's real data.
- **Use made-up names and PINs,** never the family's.
- **A second device** is a second cookie jar: a separate browser context, or `curl -c`.
- **The first run shows setup.** To start from a family that already exists, seed the database before starting the server.

## Test report

Every PR that changes what someone sees or does links a test report. A PR with no visible change says so instead.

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
- **Merging to main deploys to homelab-p1.** Work on a branch and open a PR.
