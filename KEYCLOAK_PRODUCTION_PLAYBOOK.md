# Running Keycloak in Production with TLS, PostgreSQL, and Token Validation

- **Audience** — Platform engineers, SREs, identity administrators, security engineers, and application owners
- **Target environment** — Keycloak 26.x, HTTPS ingress, and a supported external PostgreSQL database. Verify the exact version and upgrade path before deployment.
- **Suggested Confluence location** — Infrastructure Architecture / Platform Engineering / Identity and Access Management

## Executive summary

Keycloak can provide a common sign-in service and issue tokens for multiple applications. In production, treat the issuer URL, signing keys, database, and application client configuration as dependencies. This guide starts with a local realm and discovery check, then covers API enforcement, high availability, and recovery.

## 1. Architecture and trust boundaries

![Browsers reach Keycloak through an HTTPS proxy. Keycloak uses PostgreSQL, while APIs validate access tokens against the configured issuer and public keys.](assets/keycloak-enterprise-guide/diagram-01.png)

*Figure 1. Production sign-in and API token-validation paths.*

| Component | Responsibility | Operational dependency |
| --- | --- | --- |
| Public HTTPS endpoint | Exposes the issuer and sign-in endpoints | DNS, TLS, trusted proxy configuration |
| Keycloak nodes | Run authentication, issue tokens, and expose discovery and public keys | Database availability, capacity, and cluster health |
| PostgreSQL | Persists realm and service data | Connection limits, backups, and tested restore |
| Application client | Starts sign-in and handles the callback | Exact callback and logout URLs, client type, session design |
| Resource server | Validates the access token and enforces permissions | Expected issuer, audience, signing keys, and access policy |

[Keycloak production configuration](https://www.keycloak.org/server/configuration-production) · [Keycloak database configuration](https://www.keycloak.org/server/db)

## 2. Realm and client design

Reserve `master` for administration. Define application realms around ownership, identity, and configuration boundaries. Record who approves changes to client flows, scopes, and protocol mappers. Select the client type for each application and narrow its permissions to the intended use.

| Application | Client approach | What to check |
| --- | --- | --- |
| Browser SPA | Public OIDC client with Authorization Code and PKCE `S256` | Exact redirect URI and origin. Browser bundle contains no client credential. |
| Server-rendered web app | Confidential OIDC client with server-side token handling | Protect the client credential. Scope and secure the application’s session cookie. |
| Service acting on its own behalf | Confidential client with service-account roles for Client Credentials | Scope the service account to the APIs and roles it needs. Rotate credentials. |

[Keycloak JavaScript adapter](https://www.keycloak.org/securing-apps/javascript-adapter) · [Keycloak OIDC endpoints and grant types](https://www.keycloak.org/securing-apps/oidc-layers)

## 3. Hands-on lab

Use Docker and Bash or Git Bash on a disposable workstation environment. Start a local instance with a dedicated lab password and keep the process running while you work in another terminal.

```bash
read -rsp 'Local Keycloak admin password: ' KC_BOOTSTRAP_ADMIN_PASSWORD
printf '\n'
export KC_BOOTSTRAP_ADMIN_PASSWORD
docker run --rm --name keycloak-lab \
  -p 127.0.0.1:8080:8080 \
  -e KC_BOOTSTRAP_ADMIN_USERNAME=lab-admin \
  -e KC_BOOTSTRAP_ADMIN_PASSWORD \
  quay.io/keycloak/keycloak:26.8.3 start-dev
unset KC_BOOTSTRAP_ADMIN_PASSWORD
```

1. Open `http://localhost:8080/admin/` and create the realm `demo`.
2. Create an enabled user `alex`, fill in profile fields, and set a lab password under **Credentials**. Turn **Temporary** off for the exercise.
3. Sign in to `http://localhost:8080/realms/demo/account/` as `alex` using a private browser window.
4. Register the OIDC client `browser-demo`. Enable Standard flow, turn off Client authentication and Direct access grants, and set PKCE to `S256`. Use `http://localhost:5173/` as the redirect URI and `http://localhost:5173` as the web origin if following the browser lab.

Check the discovery document from the realm URL. The optional `jq` command verifies that the issuer agrees with your expected value and prints the public key endpoint.

```bash
issuer='http://localhost:8080/realms/demo'
curl --fail --silent --show-error \
  "$issuer/.well-known/openid-configuration" \
  | jq -er --arg issuer "$issuer" 'select(.issuer == $issuer) | .jwks_uri'
```

The expected output is `http://localhost:8080/realms/demo/protocol/openid-connect/certs`. The Account Console verifies the test user. To validate the `browser-demo` registration as well, run the JavaScript adapter example from the companion tutorial and verify that the app displays the signed-in message. Stop the Docker process when finished. [Keycloak Docker quickstart](https://www.keycloak.org/getting-started/getting-started-docker) · [JavaScript adapter](https://www.keycloak.org/securing-apps/javascript-adapter)

## 4. Token validation and authorization

![An API receives an access token, checks its signature and claims, evaluates permissions, then serves or rejects the request.](assets/keycloak-enterprise-guide/diagram-02.png)

*Figure 2. The API checks the token and the caller’s permission before serving the request.*

Configure the API’s OIDC or JWT library with the expected issuer, audience, and supported signing algorithms. Use discovery and public keys from the trusted issuer and allow controlled key refresh on rotation. Validate the signature, audience, issuer, and validity times before enforcing the scopes or mapped roles appropriate to each operation. Configure the audience explicitly if the access token omits the intended resource server. [Keycloak audience configuration](https://www.keycloak.org/docs/latest/server_admin/#_audience) · [JWT access-token profile](https://www.rfc-editor.org/rfc/rfc9068.html)

| Acceptance test | Expected result |
| --- | --- |
| Valid access token with the required permission | Protected request succeeds |
| Valid access token from a user without that permission | API denies access |
| Expired token or token intended for a different API | API rejects authentication |
| New signing key after rotation | API refreshes public keys and accepts a valid token under the new key |

## 5. Hostname, TLS, and reverse proxy

Use a stable external issuer such as `https://id.example.com/realms/workforce`. Configure the public hostname explicitly and verify that discovery, login redirects, and application configuration agree. For TLS re-encryption, validate the backend certificate at the proxy. Restrict backend access to the proxy. If using forwarded headers, configure the proxy to overwrite them and restrict which proxy addresses Keycloak trusts. [Hostname configuration](https://www.keycloak.org/server/hostname) · [Reverse proxy configuration](https://www.keycloak.org/server/reverseproxy)

Keep the management interface on private networking. If using a separate administrative hostname, enforce access restrictions at the proxy and network boundary. Check administrative paths on the public listener as part of the deployment test. [Keycloak production configuration](https://www.keycloak.org/server/configuration-production) · [Management interface](https://www.keycloak.org/server/management-interface)

## 6. Persistence, availability, and capacity

Use a PostgreSQL version supported by the selected Keycloak release. Plan for database failover and a combined connection budget across all replicas. Verify cache discovery and session behavior before scaling or draining nodes. Load-test login bursts and token refresh patterns, then test a node restart and a database failover. Include downstream identity providers and user directories in dependency monitoring. [Database configuration](https://www.keycloak.org/server/db) · [Distributed caches](https://www.keycloak.org/server/caching) · [Keycloak high availability](https://www.keycloak.org/high-availability/introduction)

## 7. Administration, federation, and secrets

- Grant administrative access through scoped roles and named accounts. Set an owner for break-glass credentials and test that those credentials work through the planned access path.
- Scope client roles and token mappers to the application’s needs. Keep service-account grants separate from end-user permissions.
- When adding an external identity provider or directory, test first sign-in, account linking, group changes, and deprovisioning on representative accounts.
- Store application credentials in the platform secret store. Set a rotation owner and verify the application can pick up the new credential before retiring the old one.

[Keycloak Server Administration Guide](https://www.keycloak.org/docs/latest/server_admin/)

## 8. Health, metrics, and incident signals

![The monitoring path combines Keycloak readiness, login success, token endpoint latency, and database health.](assets/keycloak-enterprise-guide/diagram-03.png)

*Figure 3. Probe service readiness and measure the user flows that depend on it.*

Enable health and metrics according to the deployed build. Route probes to the management interface and keep it private. Track sign-in success and latency, token endpoint errors, database pool usage, and proxy errors. Correlate application, proxy, and Keycloak logs with safe request identifiers. Exclude passwords and bearer tokens from logs and incident attachments. [Keycloak health checks](https://www.keycloak.org/observability/health) · [Keycloak metrics](https://www.keycloak.org/observability/metrics)

## 9. Upgrades and recovery

1. Read the upgrade notes for the exact source and target versions. Keep a record of themes, providers, custom flows, and client changes that must be checked.
2. Back up the database and the associated deployment configuration. Include any signing material managed outside the database and document how it is restored.
3. Rehearse the upgrade and restore in an isolated environment. Test sign-in, API authorization, logout, key discovery, and integrations with upstream identity providers.
4. Follow the version-specific upgrade sequence. If the change includes a database schema migration, document the tested recovery sequence before changing production. A return to the earlier container image alone can be insufficient.

Use realm export for the realm data supported by that operation. Use database backups and restore drills for production recovery. [Keycloak upgrading guide](https://www.keycloak.org/docs/latest/upgrading/) · [Realm import and export](https://www.keycloak.org/server/importExport)

## 10. Troubleshooting runbook

| Symptom | What to check first |
| --- | --- |
| Browser callback fails | Compare the selected client and exact registered scheme, host, port, and callback path |
| App loops between the login page and callback | Check the public hostname, proxy scheme, browser cookies, and application session handling |
| API rejects tokens after successful login | Check token type, expected issuer and audience, token validity times, and signing key refresh |
| Signed-in user lacks access | Check client and realm role mappings, selected scopes, and the API’s authorization rule |
| Sign-in errors rise across applications | Compare Keycloak readiness, proxy errors, database pool pressure, and upstream identity-provider health |

## 11. Production readiness checklist

- [ ] Public issuer, TLS trust, callbacks, and logout redirects tested.
- [ ] APIs validate access tokens and enforce least-privilege permissions.
- [ ] Management access and forwarded-header trust are restricted.
- [ ] Owners and alert thresholds exist for sign-in and token endpoint availability.
- [ ] Database restore, credential rotation, and an upgrade rehearsal have succeeded.
- [ ] Application and platform teams know how to verify recovery.
