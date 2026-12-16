# Service Mesh LinkedIn drafts

## Option 1 — Discussion opener

Checkout can find Payments through Kubernetes DNS. How does Payments know the call actually came from Checkout?

A service mesh can authenticate the workload making the connection. An authorization policy decides whether that identity is allowed to connect. I find that distinction helpful when planning a rollout. It gives the team two separate things to prove.

I put together a walkthrough of the Istio ambient data path, mTLS, and the tests I’d run before enforcing a policy on a production service.

[Paste Medium article URL]

What would you validate first on your busiest service-to-service path?

#ServiceMesh #Kubernetes #Istio #PlatformEngineering

---

## Option 2 — Technical walkthrough

Three requests are worth testing before you enforce an Istio policy on a Kubernetes service.

- A request from the intended workload identity succeeds.
- A request from another enrolled identity is rejected.
- A reachable plaintext client is rejected once strict mTLS applies.

Those checks separate reachability, authentication, and authorization. If the service also requires an HTTP rule at a waypoint, test the destination through ingress and by Pod IP so you know where the rule takes effect.

The article follows one request through ambient mode and shows where to start with a pilot.

[Paste Medium article URL]

#Istio #ServiceMesh #Kubernetes #SRE

---

## Option 3 — Short post

A good first service mesh pilot can be one rule on one internal dependency. Verify that Checkout’s workload identity can reach Payments, test which callers are denied, and measure what the proxies add to tail latency.

I wrote a practical walkthrough of the Istio ambient data path and how to stage that rollout.

[Paste Medium article URL]

#ServiceMesh #Istio #Kubernetes
