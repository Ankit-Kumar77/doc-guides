# Istio LinkedIn drafts

## Option 1 — Discussion opener

You set a 90/10 split in Istio. How do you tell whether Envoy actually loaded it?

I check the route on the caller’s proxy, then check whether the named subset has ready endpoints. That helps distinguish a missing or stale route from a canary that has nowhere to send requests.

I wrote an Istio walkthrough using Bookinfo to show how VirtualService, DestinationRule, and Envoy fit together during a rollout.

[Paste Medium article URL]

#Istio #Kubernetes #ServiceMesh #SRE

---

## Option 2 — Technical walkthrough

For an Istio traffic shift, I look at three things together.

- VirtualService tells me which subset should receive requests and at what weight.
- DestinationRule tells me which workload labels define that subset.
- The caller’s Envoy config tells me which routes and endpoints the proxy received.

Then I compare error rate and tail latency by version before increasing traffic. The walkthrough includes the route manifest and the proxy inspection commands.

[Paste Medium article URL]

#Istio #Envoy #Kubernetes #PlatformEngineering

---

## Option 3 — Short post

An Istio canary is easier to debug when you check both the configured weight and the endpoints Envoy sees. I put together a practical guide to routing, proxy inspection, and rollback using Bookinfo.

[Paste Medium article URL]

#Istio #Kubernetes #ServiceMesh
