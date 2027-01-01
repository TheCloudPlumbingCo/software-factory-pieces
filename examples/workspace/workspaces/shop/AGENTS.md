# Workspace: shop

| Repo | What it is | Connects to |
|---|---|---|
| `shop-web` | The web app | Calls `shop-api` |
| `shop-api` | The service, port 8080 | Uses the database `shop-db` |
| `shop-infra` | Local and cloud infrastructure | Creates `shop-db` |

| If a change touches | Also look at |
|---|---|
| The API of `shop-api` | `shop-web` |
| A database name, a port or a host name | `shop-infra` and the service that uses it |
