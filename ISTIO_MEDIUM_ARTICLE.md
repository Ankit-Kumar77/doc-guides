# Istio in Practice: From Routing Rules to Envoy Sidecars

*Follow a Kubernetes request through Istio, send a share of traffic to a canary, and verify what the proxy actually loaded.*

![Istio cover showing the configuration path from Kubernetes through istiod to Envoy.](assets/istio-medium-article/cover.png)

You deploy a second version of Reviews and want to send it 10% of the requests from Product Page. Kubernetes keeps the Pods running and gives Reviews a stable Service. Istio lets you express the split and check whether the client proxy received it before traffic grows.

## Follow the request

In Istio sidecar mode, Envoy runs alongside each enrolled application. For a typical HTTP call, the caller’s proxy selects the upstream destination and the receiving sidecar forwards the request to the app. `istiod` converts Kubernetes and Istio configuration into proxy configuration and distributes it. The application request travels through the data plane. [Istio architecture](https://istio.io/latest/docs/ops/deployment/architecture/)

![Product Page calls its local Envoy, which routes the request to a Reviews subset. The destination Envoy forwards the call to Reviews.](assets/istio-medium-article/diagram-01.png)

*Figure 1. The request crosses the caller and destination proxies.*

## Read the route and the destination together

A `VirtualService` describes how requests to a host should route. A `DestinationRule` defines named subsets of that Service using workload labels and can configure upstream connection policies. The names in the `VirtualService` must match subsets declared for the same host. `v1` and `v3` in this example identify Bookinfo’s Reviews versions. [VirtualService reference](https://istio.io/latest/docs/reference/config/networking/virtual-service/) · [DestinationRule reference](https://istio.io/latest/docs/reference/config/networking/destination-rule/)

Assume the `bookinfo` namespace already has the Reviews Service, a `DestinationRule` for that host with `v1` and `v3` subsets, and healthy endpoints for both versions.

```yaml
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

The weights are distribution targets over many matching requests. They are independent of how many Pods run each version. Before increasing the weight, compare error rate and tail latency by version and check the sample size. Keep the previous manifest so you can restore it quickly. [Istio traffic shifting](https://istio.io/latest/docs/tasks/traffic-management/traffic-shifting/)

## Verify what the caller proxy loaded

Start with `istioctl analyze` to catch common configuration problems and `istioctl proxy-status` to see whether the caller proxy is connected and in sync. Then inspect the route and endpoint views for the Product Page sidecar.

```bash
istioctl analyze -n bookinfo
istioctl proxy-status
istioctl proxy-config routes deployment/productpage-v1 -n bookinfo
istioctl proxy-config endpoints deployment/productpage-v1 -n bookinfo
```

If the weighted route is present and the canary cluster has no ready endpoints, check the Reviews Service selector, the subset labels, and the Pods’ readiness. If the route is missing, check the route host, scope, and proxy sync state. [Debugging Envoy and Istiod](https://istio.io/latest/docs/ops/diagnostic-tools/proxy-cmd/)

## Treat upgrades and authorization as separate changes

When changing versions of Istio itself, use the supported revision-based upgrade process to move a pilot workload onto the new control plane and verify its new sidecar. For transport enforcement, use `PeerAuthentication` to require mTLS and `AuthorizationPolicy` to control who may call a service. Test permitted and denied traffic before expanding policy. [Istio canary upgrades](https://istio.io/latest/docs/setup/upgrade/canary/) · [Istio security concepts](https://istio.io/latest/docs/concepts/security/)

## Key takeaways

Read the route, subset labels, and caller proxy configuration together. Shift traffic in observable increments and validate each increment against version-specific metrics. If the canary fails its checks, restore the previous route and confirm the proxy and live traffic reflect it.
