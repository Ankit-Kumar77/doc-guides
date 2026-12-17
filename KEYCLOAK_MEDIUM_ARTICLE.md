# Keycloak in Practice: Your First OpenID Connect Sign-In

*Connect a browser app to Keycloak, follow the authorization-code flow with PKCE, and learn what your API needs to verify.*

![Keycloak cover showing the browser, identity provider, and protected API.](assets/keycloak-medium-article/cover.png)

You have a small application and want people to sign in with a shared company account. Keycloak can authenticate the user and issue tokens. Your application still decides what each user can do, and your API enforces that decision on each protected request.

## 1. Start with the realm, client, and user

- A **realm** holds its own users, clients, roles, and authentication configuration. Create an application realm and reserve `master` for Keycloak administration.
- A **client** represents an application in the realm. It controls how the app signs users in and which callback URLs Keycloak accepts.
- A **user** signs in to the realm. Roles and groups can help represent permissions and membership, but your API still has to enforce its access rules.

[Keycloak Docker quickstart](https://www.keycloak.org/getting-started/getting-started-docker) · [Server Administration Guide](https://www.keycloak.org/docs/latest/server_admin/)

## 2. Run Keycloak locally

Use Docker and Bash or Git Bash. Pick a password used only for this local lab. The container listens on loopback, and Docker removes it when it stops. Use a browser on the same machine.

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

Open `http://localhost:8080/admin/`. Create a realm named `demo`, then create an enabled user `alex` in that realm. Fill in the profile fields and set a lab password in **Credentials**. Turn **Temporary** off for this exercise. Verify that `alex` can sign in at `http://localhost:8080/realms/demo/account/`. [Keycloak Docker quickstart](https://www.keycloak.org/getting-started/getting-started-docker)

## 3. Register a browser application

In `demo`, create an **OpenID Connect** client called `browser-demo`. Turn **Client authentication** off because this browser app is a public client. Keep **Standard flow** enabled and turn **Direct access grants** off. Set the valid redirect URI and web origin as shown below. In the client’s advanced settings, set the PKCE code challenge method to `S256`.

| Setting | Lab value |
| --- | --- |
| Valid redirect URI | `http://localhost:5173/` |
| Web origin | `http://localhost:5173` |
| PKCE code challenge method | `S256` |

[Keycloak JavaScript adapter](https://www.keycloak.org/securing-apps/javascript-adapter) · [Keycloak client settings](https://www.keycloak.org/docs/latest/server_admin/)

## 4. Sign in from the browser app

In another terminal, use a Node.js version supported by Vite and scaffold a vanilla project. If the scaffolder offers to install dependencies and start the server, decline so you can edit the starter file first.

```bash
npm create vite@latest keycloak-browser-lab -- --template vanilla
cd keycloak-browser-lab
npm install keycloak-js
```

Replace the contents of `src/main.js` with the following. The page displays the login result and keeps token handling inside the adapter.

```javascript
import Keycloak from 'keycloak-js';

const keycloak = new Keycloak({
  url: 'http://localhost:8080',
  realm: 'demo',
  clientId: 'browser-demo',
});

const output = document.querySelector('#app');

try {
  const authenticated = await keycloak.init({
    onLoad: 'login-required',
    pkceMethod: 'S256',
    checkLoginIframe: false,
  });
  output.textContent = authenticated ? 'Signed in to the demo realm.' : 'Sign-in required.';
} catch {
  output.textContent = 'Sign-in failed. Check the realm, client, and callback URL.';
}
```

```bash
npm run dev -- --host localhost --port 5173 --strictPort
```

Open `http://localhost:5173/` in a private window and sign in as `alex`. Keycloak redirects the browser back to the app, which should show the signed-in message. Use the exact hostname and port you registered. [Vite setup](https://vite.dev/guide/) · [Keycloak JavaScript adapter](https://www.keycloak.org/securing-apps/javascript-adapter)

![The browser starts sign-in at Keycloak, receives an authorization code, and exchanges it using the original PKCE verifier.](assets/keycloak-medium-article/diagram-01.png)

*Figure 1. The browser application completes the code exchange before it can use an access token.*

## 5. Use the right token at the right boundary

The **ID token** tells the client about the authenticated session. The **access token** is what the application sends to an API. A **refresh token**, when issued, lets the client request fresh tokens under the session policy. The API should use a trusted library to validate the access token’s signature, expected issuer, audience, and expiry before applying an authorization rule.

For example, a token from the right realm can still target a different API. Configure an audience for the intended API and verify that the API enforces it. Keep bearer tokens out of logs. The JavaScript adapter stores access and refresh tokens in memory. [Keycloak OpenID Connect guidance](https://www.keycloak.org/securing-apps/oidc-layers) · [Keycloak audience configuration](https://www.keycloak.org/docs/latest/server_admin/#_audience)

## 6. Move toward production

Start with a stable HTTPS issuer, a supported external database, and a reverse proxy or load balancer configured for your TLS model. Use scoped administrative access and rehearse restoring the database before onboarding applications. Confirm that the issuer advertised by discovery is the issuer your clients and APIs validate. [Keycloak production configuration](https://www.keycloak.org/server/configuration-production) · [Hostname configuration](https://www.keycloak.org/server/hostname)

## Key takeaways

A successful redirect proves that the app can sign a user in. API access is a separate check. Before handing the integration to another team, verify the exact callback, the issuer and audience expected by the API, and a request from a user without the required permission.
