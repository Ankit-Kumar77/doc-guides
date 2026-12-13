# Kubernetes Ingress in Practice: From HTTP Request to Pod

*Understand how Ingress resources and controllers route traffic, terminate TLS, and reduce the need for per-service load balancers.*

![Kubernetes Ingress — From request to backend. Client request → Ingress controller → Service and Pods.](assets/kubernetes-ingress-medium-article/cover.png)

Imagine walking into a massive 50-story corporate skyscraper.

You don’t build a dedicated private elevator and exterior steel staircase for every single office inside the building. That would cost millions, look ridiculous, and become an operational nightmare.

Instead, the building has **one main revolving door**, a **security front desk**, and an **elevator dispatch board** that reads your badge and sends you to Floor 14, Room B.

In Kubernetes, **Ingress is that revolving door and dispatch desk.**

Yet, for many developers and DevOps engineers, Ingress remains one of the most misunderstood concepts in cloud networking. Why do we need it if we already have Services? Why does applying an Ingress YAML sometimes do absolutely nothing? And what is the real packet path when someone visits your domain?

Let’s demystify Kubernetes Ingress once and for all—no fluff, just clean mental models, real architecture, and practical takeaways.

## The cost of exposing services individually

When your containerized application spins up inside Kubernetes, it gets a private Pod IP. But Pods are ephemeral—they restart, crash, and autoscale. Their IPs change constantly.

Kubernetes solves internal routing with **Services** (`ClusterIP`), giving you a stable virtual IP. But how do you get external traffic from the public internet into those internal Services?

Historically, we had two main choices:

1. **`NodePort`:** Opens a high port (e.g., `31452`) on every single node in your cluster.
   * *The catch:* You have to expose your node IP addresses directly, manage non-standard ports, and configure your own external routing.
2. **`LoadBalancer`:** Tells your cloud provider (AWS, GCP, Azure) to provision a dedicated cloud load balancer (like an AWS NLB).
   * *The catch:* If you have 25 microservices, you provision 25 cloud load balancers. At ~$20–$30/month per balancer plus data processing fees, your cloud bill explodes before you’ve even shipped to production.

![Without ingress: the expensive sprawl](assets/kubernetes-ingress-medium-article/illustration-01.png)

*Figure 1. Without ingress: the expensive sprawl.*

We need a single, unified entry point that inspects the request at **Layer 7 (HTTP/HTTPS)** and directs it to the right place.

That’s where **Ingress** enters the picture.

## Ingress resources and controllers

Here is the single biggest trap beginners fall into:

> **Creating an Ingress YAML file does NOT route any traffic by itself.**

Think of it like this:

* **The Ingress Resource** is a **Menu**. It lists what dishes are available and their prices (hosts, paths, target services).
* **The Ingress Controller** is the **Chef and Kitchen Staff**. Without them, the menu is just a piece of paper sitting on an empty table.

![Ingress resources and controllers](assets/kubernetes-ingress-medium-article/illustration-02.png)

*Figure 2. Ingress resources and controllers.*

The **Ingress Resource** is simply a Kubernetes API object (`networking.k8s.io/v1`) stored in `etcd`.

The **Ingress Controller** is a real application (usually Envoy, NGINX, or Traefik) running inside your cluster. It constantly watches the Kubernetes API for new Ingress rules, translates them into reverse-proxy configurations, and routes live client packets.

## From browser to backend Pod

What actually happens when a user navigates to `https://api.myapp.com/v1/users`?

![From browser to backend Pod](assets/kubernetes-ingress-medium-article/illustration-03.png)

*Figure 3. From browser to backend Pod.*

### The SRE Secret: Bypassing `kube-proxy`

Here is an architectural nuance that surprises many senior engineers:

When traffic hits the Ingress Controller, **it does not proxy through the virtual `ClusterIP` address or rely on `kube-proxy` iptables**.

Instead, modern Ingress Controllers watch Kubernetes **`EndpointSlices`** directly. The controller maintains an in-memory pool of healthy, live Pod IPs and establishes a direct socket connection to the target container. This eliminates double-NAT latency and gives you faster, more reliable connections.

## Anatomy of an Ingress manifest

Here is what a modern, clean Ingress manifest looks like in Kubernetes v1.24+:

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: platform-gateway
  namespace: production
  annotations:
    # Tell the controller to redirect all HTTP to HTTPS
    nginx.ingress.kubernetes.io/ssl-redirect: "true"
    # Prevent giant uploads from exhausting proxy memory
    nginx.ingress.kubernetes.io/proxy-body-size: "10m"
spec:
  # Explicitly bind to your installed controller class
  ingressClassName: nginx
  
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

1. **`ingressClassName: nginx`:** In older versions, people used annotations like `kubernetes.io/ingress.class`. Today, `IngressClass` is a first-class object that cleanly supports multiple controllers (e.g., internal vs. public-facing) in the same cluster.
2. **`pathType: Prefix`:** Strict element-wise prefix matching. `/api` matches `/api/v1` and `/api/health`, but safely ignores `/apiv2`.
3. **`spec.tls`:** Decrypts SSL at the edge using a standard Kubernetes Secret (`kubernetes.io/tls`). You can easily automate this with **`cert-manager`** and Let’s Encrypt so your certificates renew automatically 30 days before expiration.

## Choosing an Ingress controller

There is no single "best" controller—it depends on your stack:

| Controller | Engine Under the Hood | Why People Love It | Best Fit |
| :--- | :--- | :--- | :--- |
| **ingress-nginx** | NGINX + Lua | The classic. Millions of tutorials, rock solid for standard web traffic. | General-purpose web apps & learning |
| **Traefik** | Pure Go | Zero reload delays, native Let’s Encrypt, auto-discovery. | Microservices & container-native teams |
| **Envoy Gateway** | Envoy (C++) | Blazing fast, dynamic xDS configuration, gRPC & HTTP/3 native. | High-scale platforms & modern Gateway API |
| **Kong** | OpenResty | Powerful plugin marketplace (auth, rate-limiting, transformations). | API Gateways & developer platforms |

## Common Ingress pitfalls

### 1. The Mysterious 404

* **Cause:** The `host` header in your request doesn't match the `rules.host` in your manifest, or you missed a leading slash in your path.
* **Fix:** Run `curl -v -H "Host: api.myapp.com" http://<LB-IP>/api` to check if your rule triggers.

### 2. The 502 Bad Gateway

* **Cause:** The Ingress Controller tried to forward traffic, but the Pod refused the connection.
* **Fix:** Check your Service `port` vs. your container’s `containerPort`. Make sure your application binds to `0.0.0.0`, not `127.0.0.1`!

### 3. The 503 Service Unavailable

* **Cause:** The Service selector doesn't match any running Pods, or your Pods are failing readiness probes.
* **Fix:** Run `kubectl get endpointslices -l kubernetes.io/service-name=<svc-name>`. If the endpoint list is empty, inspect your labels and readiness probes.

### 4. Cross-Namespace Routing Failures

* **Cause:** Trying to point an Ingress in namespace `prod` to a Service in namespace `shared`.
* **Fix:** Traditional Ingress strictly forbids cross-namespace routing for security reasons. Everything must live in the same namespace (or upgrade to Gateway API).

## When to consider Gateway API

If you’ve been following recent Kubernetes releases, you’ve likely seen buzz around the **Gateway API**.

Does it replace Ingress?

Eventually, yes. The Gateway API was born because Ingress grew too simple for complex enterprise needs—leading to an unruly mess of custom vendor annotations.

Gateway API splits configuration across three distinct personas:

* **Cloud Platform Engineers** manage the `GatewayClass`.
* **Cluster Ops / SREs** configure the `Gateway` (listeners, ports, IP bindings).
* **Application Developers** own their own `HTTPRoute` or `GRPCRoute` in their respective namespaces.

If you are building a greenfield platform today, exploring Gateway API is well worth it. But for hundreds of thousands of production clusters worldwide, **Ingress remains the battle-tested standard**.

## Key takeaways

- **Consolidate:** One external Load Balancer + Ingress Controller beats paying for dozens of individual Cloud LBs.
- **Remember the Pair:** Ingress Resource = declaration; Ingress Controller = actual proxy engine.
- **Direct to Pods:** Modern controllers bypass `kube-proxy` to route directly to Pod IPs via EndpointSlices.
- **Automate Security:** Pair Ingress with `cert-manager` for set-and-forget TLS encryption.

*What Ingress Controller are you using in your production clusters? Drop your thoughts or questions in the comments below!*
