# Operating Istio in Production with Envoy Diagnostics and Revision Upgrades

- **Audience** — Platform engineers, SREs, Kubernetes administrators, and application owners
- **Target engine** — Kubernetes with supported Istio sidecar mode and matching `istioctl`
- **Suggested Confluence location** — Infrastructure Architecture / Platform Engineering / Service Networking

## Executive summary

This guide covers Istio sidecar architecture, Kubernetes enrollment, request routing, policy, diagnostics, and production upgrades. The lab uses Bookinfo to shift Reviews traffic and verify configuration from the Product Page sidecar. Agree on service-level rollback thresholds before moving production traffic.

## 1. Architecture and ownership

`istiod` derives proxy configuration from service discovery and policy. Envoy sidecars enforce the configuration in application traffic paths. Gateways serve traffic across network boundaries and have their own configuration and scaling requirements. Scope policy ownership by namespace, and assign a platform owner for control-plane health and shared gateways. [Istio deployment architecture](https://istio.io/latest/docs/ops/deployment/architecture/)

![Kubernetes and Istio configuration feed istiod, which distributes configuration to Envoy data-plane proxies.](assets/istio-enterprise-guide/diagram-01.png)

*Figure 1. Configuration flows from the Kubernetes API to the proxies.*

## 2. Sidecar enrollment and capacity

Enable injection before creating lab workloads. For an existing Deployment, changing its namespace label does not add sidecars to current Pods. Roll the workload according to its disruption budget and verify the replacement Pods contain `istio-proxy`. Ensure the intended injection label or revision tag is selected before the rollout. [Sidecar injection](https://istio.io/latest/docs/setup/additional-setup/sidecar-injection/)

Budget proxy CPU and memory alongside application capacity. Test representative connection counts, request throughput, and timeout behavior before deploying to peak traffic workloads.

## 3. Request routing and policy objects

| Resource | Purpose | What to verify |
| --- | --- | --- |
| `VirtualService` | Match and route requests to destinations | Host, route order, destination and weights |
| `DestinationRule` | Define subsets and upstream traffic policy | Workload labels, policy scope, port and TLS mode |
| `PeerAuthentication` | Configure incoming mTLS requirements | Caller and destination enrollment, namespace or workload scope |
| `AuthorizationPolicy` | Control access to destination workloads | Intended identities and observed allow and deny outcomes |
| `Telemetry` | Configure supported metrics, logging, and tracing | Provider settings, sampling, privacy, and cardinality |

![The VirtualService selects v1 or v3. The DestinationRule defines which labels belong to each subset.](assets/istio-enterprise-guide/diagram-02.png)

*Figure 2. Traffic weights select named subsets, whose membership comes from workload labels.*

## 4. Hands-on Bookinfo lab

Use a disposable supported Kubernetes cluster. Install a supported Istio release with the matching `istioctl`, and run from the extracted release so `samples/` exists. The lab uses the `minimal` profile and internal traffic. It needs no ingress gateway. [Supported releases](https://istio.io/latest/docs/releases/supported-releases/) · [Installation profiles](https://istio.io/latest/docs/setup/additional-setup/config-profiles/)

### Install Istio and deploy the samples

```bash
kubectl config current-context
istioctl install --set profile=minimal
kubectl create namespace bookinfo
kubectl label namespace bookinfo istio-injection=enabled
kubectl -n bookinfo apply -f samples/bookinfo/platform/kube/bookinfo.yaml
kubectl -n bookinfo apply -f samples/curl/curl.yaml
kubectl -n bookinfo rollout status deployment/productpage-v1 --timeout=180s
kubectl -n bookinfo rollout status deployment/reviews-v1 --timeout=180s
kubectl -n bookinfo rollout status deployment/reviews-v3 --timeout=180s
kubectl -n bookinfo rollout status deployment/curl --timeout=180s
kubectl -n bookinfo get pods
```

Verify sidecar injection and test Product Page from the curl Deployment before applying routing. [Bookinfo sample](https://istio.io/latest/docs/examples/bookinfo/)

```bash
kubectl -n bookinfo exec deploy/curl -c curl -- \
  curl --fail --silent --show-error --max-time 10 \
  http://productpage:9080/productpage
```

### Define and apply the 90/10 split

Save these resources as `reviews-routing.yaml`. If the cluster uses a custom DNS domain, update the fully qualified host in both resources.

```yaml
apiVersion: networking.istio.io/v1
kind: DestinationRule
metadata:
  name: reviews
  namespace: bookinfo
spec:
  host: reviews.bookinfo.svc.cluster.local
  subsets:
    - name: v1
      labels:
        version: v1
    - name: v3
      labels:
        version: v3
---
apiVersion: networking.istio.io/v1
kind: VirtualService
metadata:
  name: reviews
  namespace: bookinfo
spec:
  hosts:
    - reviews.bookinfo.svc.cluster.local
  http:
    - route:
        - destination:
            host: reviews.bookinfo.svc.cluster.local
            subset: v1
          weight: 90
        - destination:
            host: reviews.bookinfo.svc.cluster.local
            subset: v3
          weight: 10
```

```bash
kubectl apply -f reviews-routing.yaml
istioctl analyze -n bookinfo
istioctl proxy-status
istioctl proxy-config routes deployment/productpage-v1 -n bookinfo
istioctl proxy-config endpoints deployment/productpage-v1 -n bookinfo
```

Repeat the Product Page request. Reviews v1 has no stars and v3 displays red stars. A small request sample can demonstrate that both paths are reachable. Use version-tagged request metrics and representative load to assess the distribution. [Istio traffic shifting](https://istio.io/latest/docs/tasks/traffic-management/traffic-shifting/)

### Roll back and clean up

Change the `v1` and `v3` weights to `100` and `0`, then reapply the manifest. Confirm the caller proxy receives the new route and repeat the same traffic check. Delete the `bookinfo` namespace when finished on the disposable cluster.

## 5. Authentication and authorization

Use a distinct Kubernetes service account per workload identity, monitor certificate issuance, and document trust ownership and rotation. Apply strict mTLS to a scoped pilot after identifying all callers and probes. Follow it with authorization rules when callers need different permissions. Test authorized, authenticated-but-denied, and plaintext clients on the intended paths. [PeerAuthentication](https://istio.io/latest/docs/reference/config/security/peer_authentication/) · [AuthorizationPolicy](https://istio.io/latest/docs/reference/config/security/authorization-policy/)

## 6. Traffic management and resilience

Set timeout and retry policy against the end-to-end deadline. Coordinate retries with clients and gateways and restrict them to operations safe to repeat. Track request errors, retry attempts, and tail latency as you change weights. For an external route, test listener TLS, host matching, and gateway configuration separately from the internal Service route.

## 7. Observability and troubleshooting

| Symptom | First checks |
| --- | --- |
| Caller absent from proxy status | Check injection, proxy readiness, revision assignment, and connectivity to `istiod` |
| Expected route missing | Inspect the caller’s routes, matching host, config scope, and any competing route |
| Canary receives no requests | Confirm subset labels, ready endpoints, and version-specific counters |
| Requests fail after security policy | Verify peer identity and scope. Compare approved and denied paths and distinguish transport rejection from HTTP denial. |
| Tail latency rises after a shift | Compare versions at similar load, then check proxy saturation, upstream timing, and retry amplification |

Use Envoy route and endpoint inspection alongside application logs and SLOs. Configure trace propagation in the application so downstream spans can be correlated. Review access-log data exposure and limit metrics cardinality. [Proxy diagnostics](https://istio.io/latest/docs/ops/diagnostic-tools/proxy-cmd/) · [Istio observability](https://istio.io/latest/docs/concepts/observability/)

## 8. Revision upgrades and rollback

![An Istio upgrade runs a candidate revision alongside the current one, moves a pilot workload, verifies policy and service signals, then expands or rolls back.](assets/istio-enterprise-guide/diagram-03.png)

*Figure 3. Revision-based upgrade with a pilot and rollback gate.*

1. Confirm the upgrade path, Kubernetes compatibility, and mixed-version constraints for the two releases.
2. Install the candidate control plane revision beside the existing one. Verify revision health and use matching diagnostic tooling.
3. Move a pilot namespace or workload group to the candidate revision using the documented injection labels or revision tags, then roll its Pods.
4. Verify sidecar revision, proxy sync, representative traffic, authorization, and SLOs. If the pilot fails, restore the previous revision assignment, roll the pilot again, and recheck service behavior.
5. Expand in stages. Retire the old revision after confirming there are no dependent sidecars or gateways and the rollback window has expired. [Istio canary upgrades](https://istio.io/latest/docs/setup/upgrade/canary/)

## 9. Production readiness checklist

- [ ] Supported Kubernetes and Istio versions and upgrade path verified.
- [ ] Control plane, gateways, and sidecars have resource and availability targets.
- [ ] Route weights, subset membership, and caller proxy state verified under load.
- [ ] Required security paths tested for allowed and denied traffic.
- [ ] Service owners can identify and restore the previous route and revision.
- [ ] Data-plane telemetry and control-plane health have alert owners.
