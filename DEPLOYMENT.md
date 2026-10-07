# Deployment handoff

Golden Tornado is a stateful Python/Flask simulator. It serves HTTP and an
optional raw TCP protocol from the same process. Run exactly **one** Gunicorn
worker and one PM2 instance; multiple workers would create independent game
states and contend for the TCP port.

## Host prerequisites

- Linux host with Python 3.10 or newer
- Node.js 20 or newer and npm
- PM2 installed globally
- `rsync`, `curl`, and Nginx
- A GitLab shell runner on the destination host, tagged `deploy_stage` and/or
  `deploy_int`
- Write access for the runner to the applicable `/var/www/golden-tornado-*`
  directory

The checked-in pipeline deploys `fdev` to stage and `fint` to integration.
Stage uses HTTP port `7654` and TCP port `9999`; integration uses `7655` and
`10000`, allowing both environments to share a host. Change these values if
the environments use separate machines or the ports are occupied.

## GitLab variables

Configure these in **Settings > CI/CD > Variables**:

| Variable | Required | Notes |
|---|---:|---|
| `GT_SECRET_KEY` | yes | Masked; protect it only if the deploy branches are protected |
| `STAGE_BACKV2_URL` | stage | BackV2 HTTP(S) origin reachable by the host |
| `INT_BACKV2_URL` | integration | BackV2 HTTP(S) origin reachable by the host |

Do not store real secrets in `.gitlab-ci.yml` or `.env.example`.

The pipeline intentionally runs the required backend and frontend checks before
restarting PM2. A failed test leaves the currently running process untouched
and makes the deployment job fail visibly.

## Domain and HTTPS

1. Add an A/AAAA DNS record for each required hostname pointing to the host.
2. Copy `deploy/nginx-golden-tornado.conf` to the Nginx configuration and
   replace its example hostname and upstream port.
3. Enable the site and verify it with `sudo nginx -t` before reloading Nginx.
4. Issue an HTTPS certificate using the organization's standard ACME/Certbot
   process.
5. Enable Basic Auth, a VPN, or an IP allowlist. The simulator exposes manual
   game controls and must not be anonymous on the public Internet.

Nginx buffering is disabled because `/api/events` is a long-lived Server-Sent
Events stream.

## Networking

Public browser access normally requires only ports 80 and 443. The raw TCP
ports (`9999` for stage and `10000` for integration) should remain firewalled
unless an external integration explicitly needs them. If exposed, restrict
their source IP ranges. DNS can point TCP clients to the same hostname, but
the TCP protocol itself is not TLS-encrypted.

The BackV2 tab opens a browser WebSocket directly to the configured BackV2
origin. When this simulator is served over HTTPS, BackV2 must also use HTTPS
and WSS and must allow the simulator's origin.

## Operations

Useful commands on the host:

```bash
pm2 status
pm2 logs golden-tornado-stage
curl --fail http://127.0.0.1:7654/healthz
```

PM2 startup persistence must be installed once for the runner/service user:

```bash
pm2 startup
pm2 save
```

The `pm2 startup` command prints a privileged command that an administrator
must run. The CI pipeline should not be given unrestricted sudo access.
