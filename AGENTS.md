# Working in Family Flow

Family Flow is one Node server (Fastify, the SQLite built into Node) with a no-build front end in `web/`. The [README](README.md) covers how it fits together, and the [plan](https://claude.ai/artifact/RULP6zdJEM7hnVAKbzMnWh) has the epics and stories.

## Every change

A change isn't done until all three of these hold:

1. **It has test coverage.** Add or update tests in `test/*.test.js` for the behaviour you changed, including the refusals: wrong role, unknown device, bad input.
2. **`npm test` and `npm run check` pass.**
3. **A Sonnet subagent has tried it in a local UI,** and you've read its report. See below.

Say in the PR what the tests cover and what the UI check found, and show it with screen captures. See [Screen captures in the PR](#screen-captures-in-the-pr).

## Check it in a local UI

Tests drive the API, so they miss what the page does. After the tests pass, start a throwaway local server:

```bash
FF_DATA_DIR="$TEMP/ff-check" PORT=18071 node src/server.js
```

Then spawn a subagent with `model: sonnet` to use the app in a browser at `http://localhost:18071`. Its brief names:

- **What changed,** and the flows to walk through as each role it touches (admin, parent, kid).
- **What to try that should fail:** wrong PIN, a kid opening an admin action, an empty form.
- **Light and dark,** and a phone-sized viewport, when the change touches layout.
- **What to capture:** a screenshot of each flow it tested, saved to `docs/pr/<branch>/` with a name that says what it shows, like `kid-pin-pad.png`.
- **What to report:** each flow as pass or fail, with its screenshot and any console error for a failure.

Fix what it finds and run it again. Afterwards stop the server and delete the data folder.

- **Never point the check at homelab-p1.** That's the family's real data.
- **Use made-up names and PINs,** never the family's.
- **A second device** is a second cookie jar: a separate browser context, or `curl -c`.
- **The first run shows setup.** To start from a family that already exists, seed the database before starting the server.

## Screen captures in the PR

Every PR that changes what someone sees or does shows the tested functionality in its description. A PR with no visible change says so instead.

- **One capture per tested flow,** final state. Add the failure case when the change is about a refusal or an error message.
- **Commit them** under `docs/pr/<branch>/`. `gh` can't upload an image to a PR, and the repo is private, so a committed file is the only link that renders.
- **Link each by commit,** so it still shows after the branch is deleted:

  ```markdown
  ![Kid PIN pad](https://github.com/nahueltaibo/family-flow/blob/<commit sha>/docs/pr/<branch>/kid-pin-pad.png?raw=true)
  ```

- **Keep them small:** PNG, about 800 px wide, cropped to the part that changed. They stay in the repo's history.
- **Made-up data only.** A capture with the family's real names or events never goes in.

## Conventions

- **Every `/api` route sets `config.access`:** `public`, `device`, or an action from `src/permissions.js`. New actions go in that file.
- **Check the household on every query.** A record from another family must look like it doesn't exist.
- **Change notices carry ids only.** The page refetches through the API.
- **Schema changes are new numbered files** in `src/db/migrations/`. Never edit one that has shipped.
- **Record who changed what** with `recordAudit`. Never log a PIN.
- **The front end stays build-free:** plain ES modules, and `h()` from `web/dom.js` so names can't inject markup.
- **Merging to main deploys to homelab-p1.** Work on a branch and open a PR.
