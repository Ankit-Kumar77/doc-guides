# Keycloak LinkedIn drafts

## Option 1 — Discussion opener

A successful Keycloak login answers “Who signed in?” The API still needs to answer “Can this user do that?”

I wrote a hands-on walkthrough that starts with a local Keycloak realm and follows a browser sign-in through OpenID Connect. It also shows what to check at the API boundary once the browser is signed in.

[Paste Medium article URL]

Which part usually takes your team longer to configure: browser sign-in or API permissions?

#Keycloak #OpenIDConnect #IdentityAccessManagement #PlatformEngineering

---

## Option 2 — Technical walkthrough

Three checks I make when onboarding an app to Keycloak:

- Register the exact callback URI and browser origin.
- Use Authorization Code with PKCE for the browser client.
- Validate the access token at the API, including its issuer and audience, before evaluating permissions.

I put those checks into one tutorial, starting with a disposable Docker lab and ending with the decisions a production deployment needs.

[Paste Medium article URL]

#Keycloak #OAuth2 #OIDC #DevOps

---

## Option 3 — Short post

Set up a Keycloak realm, register a browser client, and complete your first OpenID Connect sign-in. The tutorial follows the code exchange and explains what the API needs to verify before granting access.

[Paste Medium article URL]

#Keycloak #OIDC #IdentityEngineering
