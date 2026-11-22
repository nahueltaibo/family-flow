# Family Flow

A small family app: kids' routines and tasks that earn rewards, shared lists, and a family calendar. Everyone uses it from their own phone or tablet, and a shared screen like a kitchen frame is one more view. The plan, epics and stories live in the [Family Flow plan](https://claude.ai/artifact/RULP6zdJEM7hnVAKbzMnWh).

It's one Node server with SQLite (the one built into Node, so there's nothing native to compile) and a front end with no build step.

## Run it

Needs Node 24 or later.

```bash
npm install
npm run dev
```

It serves http://localhost:8071. The first visit shows the setup form, which creates your family and its admin. Data lives in `data/`.

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `8071` | Port to listen on |
| `HOST` | `0.0.0.0` | Interface to listen on |
| `FF_DATA_DIR` | `./data` | Database and backups folder |
| `FF_BACKUP_KEEP` | `7` | Daily snapshots to keep |

## Test

```bash
npm test
npm run check
```

## How it fits together

```mermaid
flowchart TD
    P[Phones, tablets,<br/>shared screen] -->|/api/v1| S[Fastify server]
    S --> D[(SQLite<br/>data/family-flow.db)]
    S -->|server-sent events| P
    D -->|VACUUM INTO, daily| B[data/backups/]
```

- **Every record belongs to a household.** One server can host more than one family later, without a rewrite.
- **Change notices carry ids, never contents.** A page refetches through the API, so its permission checks always apply.
- **Migrations** are numbered `.sql` files in `src/db/migrations/`. Each runs once, in order, inside a transaction.
- **Backups** are one consistent snapshot a day in `data/backups/`. The homelab's nightly backup copies that folder, not the live database.

| Endpoint | What it does |
|---|---|
| `GET /healthz` | Health check for Docker |
| `GET /api/v1/meta` | Name, version, API version |
| `GET /api/v1/setup` | Whether first-run setup is still needed |
| `POST /api/v1/setup` | Creates the first household and its admin |
| `GET /api/v1/stream` | Server-sent change notices |

There's no sign-in yet, so anyone who can reach the server can read the stream and run setup once. Accounts, PINs and device approval come in E1.

## Deploy

Every merge to main is a release. [ci.yml](.github/workflows/ci.yml) runs the checks, tags the next patch version and calls [deploy.yml](.github/workflows/deploy.yml). That builds `ghcr.io/nahueltaibo/family-flow:<tag>`, and a runner on homelab-p1 swaps the container over. If the new one isn't healthy within 3 minutes, it rolls back. It runs beside family-calendar, at http://homelab-p1:8071.

The box needs a one-time setup before the first deploy:

- Copy [deploy/docker-compose.yml](deploy/docker-compose.yml) to `~/homelab/docker/family-flow/`, next to a `.env` with `TZ` and `APPDATA_ROOT`.
- Register a repo-scoped runner with the `family-flow` label, the same way as family-calendar's.
