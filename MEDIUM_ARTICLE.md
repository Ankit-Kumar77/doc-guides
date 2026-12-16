# Kubernetes Ingress in Practice: From HTTP Request to Pod

*Understand how Ingress resources and controllers route traffic, terminate TLS, and reduce the need for per-service load balancers.*

![Kubernetes Ingress — From request to backend. Client request → Ingress controller → Service and Pods.](assets/kubernetes-ingress-medium-article/cover.png)

You want `app.example.com/` to reach your frontend and `app.example.com/api` to reach your backend. Kubernetes Services give those applications stable destinations inside the cluster. An Ingress rule describes how requests at the edge should reach each Service, and an Ingress controller applies the rule.

## The cost of exposing services individually

When your containerized application spins up inside Kubernetes, it gets a private Pod IP. But Pods are ephemeral—they restart, crash, and autoscale. Their IPs change constantly.

Kubernetes solves internal routing with **Services** (`ClusterIP`), giving you a stable virtual IP. But how do you get external traffic from the public internet into those internal Services?

Historically, we had two main choices:

1. **`NodePort`:** Opens a high port (e.g., `31452`) on every single node in your cluster.
   * *The catch:* You have to expose your node IP addresses directly, manage non-standard ports, and configure your own external routing.
2. **`LoadBalancer`:** Tells your cloud provider (AWS, GCP, Azure) to provision a dedicated cloud load balancer (like an AWS NLB).
   * Exposing many Services this way can add infrastructure and operating costs. Check your provider’s pricing and how its load-balancer integration handles each Service.

![Without ingress: the expensive sprawl](assets/kubernetes-ingress-medium-article/illustration-01.png)

*Figure 1. Without ingress: the expensive sprawl.*

We need a single, unified entry point that inspects the request at **Layer 7 (HTTP/HTTPS)** and directs it to the right place.

That’s where **Ingress** enters the picture.

## Ingress resources and controllers

The **Ingress resource** declares host and path rules. The **Ingress controller** watches resources it is configured to handle and implements those rules using its proxy or load balancer. A matching `IngressClass` tells Kubernetes which controller should handle the object. [Kubernetes Ingress documentation](https://kubernetes.io/docs/concepts/services-networking/ingress/)

![Ingress resources and controllers](assets/kubernetes-ingress-medium-article/illustration-02.png)

*Figure 2. Ingress resources and controllers.*

The **Ingress Resource** is simply a Kubernetes API object (`networking.k8s.io/v1`) stored in `etcd`.

The **Ingress Controller** is a real application (usually Envoy, NGINX, or Traefik) running inside your cluster. It constantly watches the Kubernetes API for new Ingress rules, translates them into reverse-proxy configurations, and routes live client packets.

## From browser to backend Pod

What actually happens when a user navigates to `https://api.myapp.com/v1/users`?

![From browser to backend Pod](assets/kubernetes-ingress-medium-article/illustration-03.png)

*Figure 3. From browser to backend Pod.*

### How the proxy reaches the backend

The rule references a Service and its port. Some controllers send traffic to backend endpoints directly, while others use the Service IP or a provider-specific target. Check your controller’s data path before debugging `kube-proxy`, Pod connectivity, or health checks. [Traefik Kubernetes Ingress provider](https://doc.traefik.io/traefik/reference/routing-configuration/kubernetes/ingress/)

## Anatomy of an Ingress manifest

This example assumes an installed controller with an IngressClass named `public`, two Services in the `production` namespace, and a TLS Secret for the host. Substitute the class, hostname, and Service names used in your cluster.

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: platform-gateway
  namespace: production
spec:
  ingressClassName: public
  
  # Centralized TLS Termination
  tls:
    - hosts:
        - api.myapp.com
      secretName: myapp-production-tls

  # Smart Layer 7 Routing Rules
  rules:
    - host: api.myapp.com
      http:
        paths:
          # 1. API traffic goes to the backend service
          - path: /api
            pathType: Prefix
            backend:
              service:
                name: backend-api-svc
                port:
                  number: 8080

          # 2. Everything else routes to the web frontend
          - path: /
            pathType: Prefix
            backend:
              service:
                name: frontend-ui-svc
                port:
                  number: 80
```

### Key Elements to Notice:

1. **`ingressClassName`** selects the installed class. Check the names with `kubectl get ingressclass`.
2. **`pathType: Prefix`:** Strict element-wise prefix matching. `/api` matches `/api/v1` and `/api/health`, but safely ignores `/apiv2`.
3. **`spec.tls`** names the Secret used for TLS at the edge. Configure HTTP-to-HTTPS redirects separately according to the controller’s documentation.

## Choosing an Ingress controller

For an existing Ingress deployment, evaluate a maintained controller against your required TLS behavior, routing, and annotations. Traefik is one option that supports the Ingress API. Envoy Gateway is an option when choosing Gateway API. [Traefik Ingress provider](https://doc.traefik.io/traefik/reference/install-configuration/providers/kubernetes/kubernetes-ingress/) · [Envoy Gateway quickstart](https://gateway.envoyproxy.io/docs/tasks/quickstart/)

The Kubernetes community retired its `ingress-nginx` controller in March 2026. Existing deployments can keep serving traffic, but the project no longer issues fixes or security updates. Inventory any controller-specific annotations and test their replacements before moving traffic. [Kubernetes retirement announcement](https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/)

## Common Ingress pitfalls

### 1. The Mysterious 404

* **Cause:** The `host` header in your request doesn't match the `rules.host` in your manifest, or you missed a leading slash in your path.
* **Fix:** Run `curl -v -H "Host: api.myapp.com" http://<LB-IP>/api` to check if your rule triggers.

### 2. The 502 Bad Gateway

* **Cause:** The Ingress Controller tried to forward traffic, but the Pod refused the connection.
* **Fix:** Check the Ingress backend’s Service `port`, the Service `targetPort`, and the port and protocol the application actually listens on.

### 3. The 503 Service Unavailable

* **Cause:** The Service selector doesn't match any running Pods, or your Pods are failing readiness probes.
* **Fix:** Run `kubectl get endpointslices -l kubernetes.io/service-name=<svc-name>`. If the endpoint list is empty, inspect your labels and readiness probes.

### 4. Cross-Namespace Routing Failures

* **Cause:** Trying to point an Ingress in namespace `prod` to a Service in namespace `shared`.
* **Fix:** Traditional Ingress strictly forbids cross-namespace routing for security reasons. Everything must live in the same namespace (or upgrade to Gateway API).

## When to consider Gateway API

The Ingress API is stable and frozen. Consider Gateway API when you need weighted routes, clearer separation between gateway and route ownership, or cross-namespace backends. Check the features supported by your chosen implementation. [Kubernetes Ingress documentation](https://kubernetes.io/docs/concepts/services-networking/ingress/) · [Gateway API conformance](https://gateway-api.sigs.k8s.io/concepts/conformance/)

Gateway API splits configuration across three distinct personas:

* **Cloud Platform Engineers** manage the `GatewayClass`.
* **Cluster Ops / SREs** configure the `Gateway` (listeners, ports, IP bindings).
* **Application Developers** own their own `HTTPRoute` or `GRPCRoute` in their respective namespaces.

## Key takeaways

- **Consolidate:** One external Load Balancer + Ingress Controller beats paying for dozens of individual Cloud LBs.
- **Remember the Pair:** Ingress Resource = declaration; Ingress Controller = actual proxy engine.
- **Test the route:** Verify the host and path, then check the Service port, ready endpoints, and upstream protocol.
- **Check controller support:** Confirm the class, policy behavior, and certificate renewal strategy before deploying.

*What Ingress Controller are you using in your production clusters? Drop your thoughts or questions in the comments below!*
