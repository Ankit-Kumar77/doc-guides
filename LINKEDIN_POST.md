# Kubernetes Ingress LinkedIn drafts

## Option 1 — Discussion opener

Your frontend and API can share a Kubernetes edge. A rule for `/api` sends API requests to one Service, and a rule for `/` sends the rest to another.

The distinction that makes this easier to debug is that the Ingress resource declares the route and the controller puts it into effect. When a request fails, check the host and path first, then confirm which controller handles the resource and whether the backend has ready endpoints.

I wrote a walkthrough that follows a request from the browser to the backend, with examples for routing, TLS, and troubleshooting.

[Paste Medium article URL]

#Kubernetes #Ingress #PlatformEngineering #SRE

---

## Option 2 — Technical walkthrough

I use three checks to narrow down an Ingress failure.

- Does the request’s host and path match a rule handled by the intended controller?
- Does the rule reference the right Service port, and does the Service have ready endpoints?
- Does the backend accept the protocol the controller uses to connect?

Those checks are also a useful starting point when replacing an Ingress controller. I wrote up the request path and the checks I’d run before moving traffic.

[Paste Medium article URL]

#Kubernetes #Ingress #CloudNative #SRE

---

## Option 3 — Short post

Migrating off Kubernetes community Ingress NGINX? Take an inventory of your rewrites, redirects, TLS behavior, and access policies before you switch traffic. Two controllers can accept the same Ingress resource and handle their annotations differently.

Here’s my walkthrough of Kubernetes Ingress and where Gateway API fits.

[Paste Medium article URL]

#Kubernetes #Ingress #GatewayAPI
