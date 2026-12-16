# Service Mesh in Practice: Identity, Traffic, and Kubernetes Rollouts

*Follow a request through Istio ambient mode and see how to roll out workload identity without disrupting service traffic.*

![Service mesh cover. Checkout calls Payments across a network boundary where the mesh authenticates the workload connection.](assets/service-mesh-medium-article/cover.png)

Checkout calls Payments every time someone places an order. Kubernetes gives Checkout a stable name for Payments, but the Payments team still has to answer a harder question. Which workload made the call, and should it be allowed?

A service mesh puts part of that decision in the network path. Proxies can authenticate services, apply traffic policies, and record request metrics for traffic they handle. The application still owns business rules such as whether a shopper can access a particular order.

## Where the mesh fits

A typical request has two legs. A browser reaches your application through an ingress gateway. Once inside, Checkout calls Payments over the internal service network. That second leg is called **east-west traffic**, and it is the one we will focus on.

Kubernetes Services and DNS still give callers stable endpoints. NetworkPolicies can constrain which Pods may exchange traffic when the CNI supports them. A mesh adds authenticated workload identity and, where an HTTP-aware proxy is in the path, request-level policy and telemetry.

## What happens on the wire

In a sidecar deployment, a proxy runs with each enrolled workload. In Istio ambient mode, a node-level proxy called **ztunnel** provides Layer 4 transport and identity. If a destination needs HTTP-aware features, you can enroll it with a **waypoint**, a separate proxy that applies Layer 7 policies to the traffic it handles.

![Checkout sends traffic through its node ztunnel. The encrypted tunnel goes to the destination node ztunnel, which forwards to Payments.](assets/service-mesh-medium-article/diagram-01.png)

*Figure 1. An enrolled Checkout workload reaches Payments through the ambient Layer 4 data path.*

For a simple Layer 4 flow between two enrolled workloads, the source ztunnel sends traffic through an authenticated, encrypted tunnel to the destination ztunnel. The application can still call `http://payments`; the proxy-to-proxy connection is what the mesh protects in this example. [Istio ambient data plane](https://istio.io/latest/docs/ambient/architecture/data-plane/)

## Separate identity from permission

**mTLS** encrypts the connection and gives both ends a way to authenticate their peer. **Authorization** decides which of those identities can call the service. If Checkout and Inventory both have valid mesh identities, either can authenticate. A policy on Payments determines whether Inventory can actually connect.

In Istio, you can use `PeerAuthentication` to require mTLS on incoming connections. Apply this example in a test namespace after mapping its callers and confirming their enrollment.

```yaml
apiVersion: security.istio.io/v1
kind: PeerAuthentication
metadata:
  name: require-mtls
  namespace: shop
spec:
  mtls:
    mode: STRICT
```

Run a positive test from an enrolled client and a negative test from a reachable non-mesh client. Confirm the rule is responsible for the rejection by comparing with the pre-policy baseline. [Istio PeerAuthentication reference](https://istio.io/latest/docs/reference/config/security/peer_authentication/)

## Add HTTP policy where it pays off

Use a waypoint when you need to make decisions based on an HTTP method, path, header, or route. A waypoint can also give you HTTP request rates, error rates, and duration metrics for the traffic it sees.

Suppose you want to send 5% of requests to Payments v2. A route with weighted backends gives you a small initial rollout. Compare errors and latency across the two versions and keep the prior weights ready to restore. If an HTTP rule protects sensitive operations, test direct Pod-IP traffic and traffic from ingress or outside the mesh. The waypoint enrollment label expresses routing intent, and Istio documents cases where traffic can still go directly to the backend. [Istio waypoint configuration](https://istio.io/latest/docs/ambient/usage/waypoint/)

## Roll out one service relationship first

1. **Pick a caller and a destination.** Record their service accounts, ports, existing policies, and any jobs or probes that depend on them.
2. **Measure a baseline.** Capture success rate, tail latency, and proxy resource usage before and after enrollment under comparable load.
3. **Test the policy.** Verify an approved caller succeeds, an authenticated but unauthorized caller fails, and plaintext fails wherever strict mTLS applies.
4. **Practice the rollback.** Restore the prior route or policy and verify the same requests again before expanding the rollout.

## Key takeaways

Start with an outcome you can test, such as “Payments accepts connections from Checkout’s service account.” Enable Layer 7 features when you have a concrete HTTP-specific need. If you can prove both allowed and denied behavior under load and reverse the change safely, you have a baseline for expanding to the next service.
