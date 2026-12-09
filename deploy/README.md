# Hooman Cloud Deploy Kit

Deploy Hooman CEO Cockpit and the background Hooman Daemon on any Linux VPS or cloud VM with automatic Let's Encrypt HTTPS via Caddy in under 2 minutes.

## Architecture

- **`caddy`** — Automatic TLS termination on ports `80` / `443` for `{$HOOMAN_DOMAIN:ai.example.com}` with HSTS and security headers, proxying to `cockpit:4173`.
- **`hooman-cockpit`** — Hosted CEO Cockpit bound to `0.0.0.0:4173` behind `HOOMAN_CONSOLE_AUTH_TOKEN` (and optional reverse-proxy SSO headers).
- **`hooman-daemon`** — Background MCP automation & scheduled workflows sharing the same persistent `hooman-data` and `hooman-workspace` volumes.

## 2-Minute Setup

1. **Point DNS** — Create an `A` record for your domain (for example `ai.example.com`) pointing to your server's public IPv4 address, and allow inbound TCP `80` and `443`.

2. **Create `deploy/.env`**:

   ```bash
   cat <<'EOF' > deploy/.env
   HOOMAN_DOMAIN=ai.example.com
   HOOMAN_CONSOLE_AUTH_TOKEN=$(openssl rand -hex 32)
   # Set to 1 only if fronting with Cloudflare Access / OAuth2 Proxy
   HOOMAN_CONSOLE_TRUST_PROXY=0
   EOF
   ```

3. **Start the stack**:

   ```bash
   docker compose --env-file deploy/.env -f deploy/docker-compose.cloud.yml up -d --build
   ```

4. **Open your Cockpit**:

   Visit `https://ai.example.com` and sign in with your `HOOMAN_CONSOLE_AUTH_TOKEN`, then complete the 3-step Setup Wizard (Company name → AI Provider & key → Connect tools).

## Operations

- **View logs**:

  ```bash
  docker compose -f deploy/docker-compose.cloud.yml logs -f hooman-cockpit hooman-daemon
  ```

- **Update to a new release**:

  ```bash
  git pull
  docker compose --env-file deploy/.env -f deploy/docker-compose.cloud.yml up -d --build
  ```

- **Back up state**: Back up the `hooman-data` (`/home/hooman/.hooman`) and `hooman-workspace` (`/workspace`) Docker volumes regularly.
