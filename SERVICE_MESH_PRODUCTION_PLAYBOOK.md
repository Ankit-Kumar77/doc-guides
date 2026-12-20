# Rolling Out a Service Mesh with Workload Identity, mTLS, and Rollback

- **Audience** — Platform engineers, SREs, Kubernetes administrators, and service owners
- **Target engine** — Kubernetes with Istio ambient mode. Verify the Istio, Kubernetes, CNI, and Gateway API version combination before deployment.
- **Suggested Confluence location** — Infrastructure Architecture / Platform Engineering / Service Networking

## Executive summary

A service mesh can give internal service calls authenticated workload identity, transport encryption, authorization, and consistent telemetry. This guide uses Istio ambient mode for the reference architecture and lab. Start with an internal dependency whose traffic and ownership you understand. Expand enrollment when positive and negative policy checks pass and the service meets its latency and availability targets.

## 1. Scope and adoption criteria

Inventory callers, destinations, protocols, service accounts, gateways, scheduled jobs, and external dependencies. Prioritize services with a concrete requirement such as authenticated calls between namespaces, enforceable service-level access rules, or consistent request metrics.

Choose a pilot with active owners and a reversible change. Capture availability, p95 and p99 latency, retry rate, and per-node CPU before introducing proxies. Agree on the threshold that triggers a rollback.

## 2. Core architecture and components

| Component | Role | Operational dependency |
| --- | --- | --- |
| Kubernetes API and Services | Store configuration and describe service membership | API server access, DNS, EndpointSlices |
| `istiod` | Distributes mesh configuration and participates in workload identity issuance | Control-plane health, trust configuration, capacity |
| Istio CNI | Sets up traffic redirection for enrolled Pods | Compatible Kubernetes CNI and node configuration |
| ztunnel | Handles ambient Layer 4 traffic, mTLS, and identity-based transport policy | DaemonSet coverage and healthy certificate issuance |
| Waypoint | Applies Layer 7 routing, policy, and telemetry to traffic sent through it | Gateway API CRDs, waypoint readiness, attachment and enrollment |

![The Kubernetes API supplies policy and service state to istiod. Istiod distributes configuration to ztunnel and waypoint proxies.](assets/service-mesh-enterprise-guide/diagram-01.png)

*Figure 1. Control-plane configuration reaches the ambient data plane.*

## 3. Request lifecycle and trust boundaries

An enrolled client addresses a Service through Kubernetes DNS. Traffic redirection sends the connection through its node ztunnel. For an enrolled destination on the Layer 4 path, the source ztunnel establishes an authenticated HBONE tunnel to the destination ztunnel. The latter applies its applicable transport policy and forwards accepted traffic to the workload.

When a matching destination waypoint is selected, the source ztunnel sends the request there for Layer 7 handling. The waypoint then forwards along the ambient path to the destination ztunnel. Treat ingress, egress, and cross-cluster traffic as distinct paths in the test matrix. [Istio ambient data plane](https://istio.io/latest/docs/ambient/architecture/data-plane/)

![An enrolled client uses its node ztunnel. On the Layer 7 path, a destination waypoint sits between the source and destination ztunnels.](assets/service-mesh-enterprise-guide/diagram-02.png)

*Figure 2. Ambient Layer 4 and waypoint request paths.*

## 4. Deployment models and selection

| Model | Best fit | Operational consideration |
| --- | --- | --- |
| Istio sidecar | Existing Istio sidecar estates and workloads that need proxy features evaluated per workload | Plan injection and Pod replacement. Budget proxy resources per Pod. |
| Istio ambient | Kubernetes teams adopting Layer 4 identity broadly with Layer 7 proxying where needed | Operate node ztunnels. Validate waypoint path coverage for each HTTP policy. |
| Linkerd | Kubernetes teams evaluating a sidecar-based mesh with automatic mTLS and workload authorization | Validate required routing, protocol, and multi-cluster capabilities against the chosen release. |

Check current feature support against your application inventory and run the same tests for each candidate. [Istio deployment models](https://istio.io/latest/docs/ops/deployment/deployment-models/) · [Linkerd automatic mTLS](https://linkerd.io/docs/features/automatic-mtls/) · [Linkerd authorization](https://linkerd.io/docs/features/server-policy/)

## 5. Workload identity and certificate lifecycle

Give distinct services distinct Kubernetes service accounts. Review the mesh trust domain and issuer ownership, monitor certificate issuance and renewal failures, and record who can rotate the issuer or trust anchors. A successful connection establishes peer identity on that path. Application authentication and end-user authorization remain service responsibilities.

## 6. Transport authentication and authorization

Use `PeerAuthentication` to define whether incoming connections require mTLS. Use `AuthorizationPolicy` to decide which identities can reach a destination. Scope pilot policies to known workloads and test both success and rejection. Kubernetes NetworkPolicy can enforce network segmentation alongside mesh policy when the installed CNI supports it.

If a waypoint must enforce an HTTP rule, attach the Layer 7 policy with `targetRefs` to the supported Service or Gateway resource. Restrict direct access at the destination so traffic that skips the waypoint cannot bypass the rule. Validate ingress, probes, and service callers with distinct tests. [Istio Layer 4 security policy](https://istio.io/latest/docs/ambient/usage/l4-policy/) · [Istio waypoint configuration](https://istio.io/latest/docs/ambient/usage/waypoint/)

## 7. Traffic management

For ambient HTTP routing, install compatible Gateway API CRDs and configure a waypoint. Attach an `HTTPRoute` to the destination Service where supported and route to separately named version Services. Check `Accepted` and `ResolvedRefs` status and validate traffic distribution against request counts. Route weights are proportions sampled across requests. Keep rollback weights in version control. [Istio ambient routing](https://istio.io/latest/docs/ambient/architecture/data-plane/) · [Gateway API traffic splitting](https://gateway-api.sigs.k8s.io/guides/traffic-splitting/)

## 8. Reliability and load management

Set request deadlines that fit the end-to-end time budget. Coordinate application and proxy retries to avoid multiplying attempts across layers. Retry only operations that are safe to repeat, or where the service enforces an idempotency key. Exercise partial saturation, backend failure, and recovery before enabling retries for a critical dependency.

## 9. Hands-on implementation lab

Use a disposable Kubernetes cluster, a compatible Istio release, and `istioctl` from the same release. Run from the extracted Istio distribution so the `samples` paths resolve. This lab exercises Layer 4 policy and needs no waypoint. [Istio ambient installation](https://istio.io/latest/docs/ambient/install/istioctl/)

### Install and enroll workloads

```bash
kubectl config current-context
istioctl install --set profile=ambient
kubectl -n istio-system rollout status daemonset/ztunnel --timeout=180s

kubectl create namespace mesh-lab
kubectl create namespace mesh-other
kubectl create namespace mesh-plain
kubectl label namespace mesh-lab mesh-other istio.io/dataplane-mode=ambient

kubectl -n mesh-lab apply -f samples/httpbin/httpbin.yaml
for namespace in mesh-lab mesh-other mesh-plain; do
  kubectl -n "$namespace" apply -f samples/curl/curl.yaml
  kubectl -n "$namespace" rollout status deployment/curl --timeout=120s
done
kubectl -n mesh-lab rollout status deployment/httpbin --timeout=120s
istioctl ztunnel-config workloads -n istio-system
```

Confirm `mesh-lab` and `mesh-other` workloads are enrolled and that all three clients can reach the server before policy enforcement. If the plaintext baseline fails, inspect NetworkPolicy, DNS, and cluster defaults before attributing failures to the mesh.

```bash
for namespace in mesh-lab mesh-other mesh-plain; do
  kubectl -n "$namespace" exec deploy/curl -- \
    curl --fail --silent --show-error --max-time 5 \
    http://httpbin.mesh-lab.svc.cluster.local:8000/status/200
done
```

### Apply and test policy

Save the two resources below as `mesh-lab-policy.yaml`. The example assumes the default Istio trust domain `cluster.local`. Use the actual mesh trust domain if customized. Applying the `ALLOW` policy scopes access to the `mesh-lab/curl` service account for the selected destination.

```yaml
apiVersion: security.istio.io/v1
kind: PeerAuthentication
metadata:
  name: require-mtls
  namespace: mesh-lab
spec:
  selector:
    matchLabels:
      app: httpbin
  mtls:
    mode: STRICT
---
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata:
  name: allow-lab-curl
  namespace: mesh-lab
spec:
  selector:
    matchLabels:
      app: httpbin
  action: ALLOW
  rules:
    - from:
        - source:
            principals:
              - cluster.local/ns/mesh-lab/sa/curl
```

```bash
kubectl apply -f mesh-lab-policy.yaml
```

Rerun the client loop after policy propagates. `mesh-lab` should succeed. `mesh-other` should fail despite enrollment, and `mesh-plain` should fail on the plaintext path. A Layer 4 rejection can surface as a failed connection rather than an HTTP status. Inspect the destination ztunnel logs and compare with the pre-policy results. [Istio authorization reference](https://istio.io/latest/docs/reference/config/security/authorization-policy/)

### Clean up the lab

Delete only the three namespaces created above on the disposable cluster. Keep CNI and ztunnel running until enrolled workloads are removed. If the cluster itself will be retained, use the supported uninstall sequence for the installed release.

```bash
kubectl delete namespace mesh-lab mesh-other mesh-plain
```

## 10. Production rollout and rollback

![A production rollout moves from baseline measurement through enrollment and policy checks to expansion. A failed check leads to rollback and retesting.](assets/service-mesh-enterprise-guide/diagram-03.png)

*Figure 3. Rollout gates and rollback decision.*

| Stage | Advance when | Rollback action |
| --- | --- | --- |
| Establish baseline | Owners agree on normal traffic, SLOs, and failure thresholds | Pause enrollment |
| Enroll pilot | Proxy coverage is healthy and critical callers still pass | Restore prior enrollment after reviewing active mesh policies |
| Enforce policy | Allowed identities succeed and denied clients fail as expected | Revert the policy change and repeat probes |
| Shift traffic | Canary satisfies SLOs at representative load | Restore prior route weights and verify destination metrics |

Review policy dependencies before removing a waypoint or unenrolling a workload. Before uninstalling ambient components, remove ambient enrollment while the CNI and ztunnel are still running. [Istio ambient install and uninstall](https://istio.io/latest/docs/ambient/install/istioctl/)

## 11. Observability and SLOs

Collect TCP connection and bytes metrics from ztunnel. Collect HTTP request rate, error rate, and duration from proxies that handle HTTP and from application instrumentation. Break down latency by route and version where cardinality budgets allow. Track certificate and proxy health separately so an apparently healthy application does not hide an identity or configuration problem.

## 12. Troubleshooting runbook

| Symptom | First checks |
| --- | --- |
| All callers fail | Confirm Service ports and endpoints, Pod readiness, and healthy ztunnel coverage on both nodes |
| One caller fails after mTLS enforcement | Check caller enrollment, destination policy scope, and certificate or trust errors |
| An enrolled caller is unexpectedly denied | Compare its actual service account and trust domain with the `ALLOW` policy. Check any applicable `DENY` policies. |
| HTTP rule appears ineffective | Check waypoint readiness, traffic attachment, route status, request protocol, and direct or ingress traffic paths |
| Tail latency rises after the rollout | Compare pre- and post-change latency at similar load, then look at proxy CPU, queueing, retries, and upstream timing |

```bash
istioctl analyze -A
istioctl ztunnel-config workloads -n istio-system
kubectl -n istio-system get pods -o wide
kubectl -n mesh-lab get service httpbin
kubectl -n mesh-lab get endpointslice \
  -l kubernetes.io/service-name=httpbin
```

## 13. Scale, upgrades, and failure domains

Benchmark with production-like connection churn and payloads. Account for shared node-level proxy load and separate waypoint capacity. Test node drains, availability-zone outages, certificate renewal, and waypoint overload. Validate Kubernetes, Istio, and Gateway API compatibility before upgrading. Follow the upgrade order for the installed release and rehearse rollbacks in a nonproduction environment. [Istio supported releases](https://istio.io/latest/docs/releases/supported-releases/)

## 14. Ownership and governance

Platform owners manage mesh controllers, trust, cluster-level policy, and upgrade cadence. Service teams own dependency maps, app-level access rules, and service SLOs. Use version-controlled policy, scoped RBAC, and review for changes that affect traffic across namespaces. Document who can execute and verify an emergency rollback.

## 15. Common mistakes

- Treating successful mTLS as evidence that only approved callers can connect.
- Enrolling services without checking scheduled jobs, health checks, ingress, and legacy clients.
- Assuming waypoint enrollment alone guarantees that every relevant request hits a Layer 7 policy.
- Measuring only average latency or enabling retries at several layers without a shared deadline.

## 16. Production readiness checklist

- [ ] Critical dependencies, identities, protocols, probes, and ingress paths are documented.
- [ ] Allowed and denied cases are tested, including non-mesh and direct traffic where relevant.
- [ ] Availability and p99 latency meet the agreed thresholds at representative load.
- [ ] Proxy capacity, certificate health, and configuration errors are monitored.
- [ ] Routing and policy changes are versioned, reviewed, and reversible.
- [ ] The owning teams have rehearsed rollback and know how to verify recovery.
