# Troubleshooting Kubernetes Ingress and Planning a Gateway API Migration

- **Audience** — Platform Engineers, SREs, DevOps Engineers, Kubernetes Administrators, Application Architects
- **Kubernetes Target Version** — v1.24+ (API: `networking.k8s.io/v1`)
- **Suggested Confluence location** — Infrastructure Architecture / Kubernetes Platform / Traffic Management

## Executive summary

Kubernetes Ingress is the foundational Layer 7 (HTTP/HTTPS) edge traffic routing mechanism for modern container platforms. While Kubernetes Services (`ClusterIP`, `NodePort`, `LoadBalancer`) operate predominantly at Layer 4 (TCP/UDP), Ingress decouples external DNS hostnames, URI routing rules, TLS certificates, and traffic shaping policies from internal workload topology.

## 1. Executive Overview

### The Ingress Problem Statement

In a vanilla Kubernetes cluster, containerized Pods are ephemeral, dynamically scheduled across heterogeneous compute nodes, and assigned dynamic private IP addresses that are non-routable from the public internet or external corporate networks.

Historically, exposing workloads externally involved three legacy approaches:

1. **Direct HostPorts:** Binding container ports directly to node physical interfaces (introduces port collision, security risks, and breaks scheduling elasticity).
2. **NodePort Services:** Allocating a high-range port (`30000-32767`) on every cluster node (demands external port-translation infrastructure, exposes node IPs, and lacks Layer 7 path routing).
3. **LoadBalancer Services:** Provisioning a dedicated cloud provider Network Load Balancer (NLB/ELB/ALB) for *every* individual service.

At enterprise scale (100+ microservices), creating a separate cloud load balancer for each service incurs prohibitive cloud infrastructure expenses, exhausts cloud provider IP/balancer quotas, creates DNS sprawl, and prevents unified TLS certificate management, global rate limiting, and centralized authentication.

![The Ingress Problem Statement (flow diagram). Shows External Traffic Space; External Client (Web); External Client (Mobile); Authoritative DNS (*.example.com).](assets/kubernetes-ingress-guide/diagram-01.png)

*Figure 1. The Ingress Problem Statement (flow diagram).*

### Core Problems Solved by Kubernetes Ingress

- **Single Edge IP / Load Balancer Consolidation:** Routes hundreds of services through a single external load balancer and public IP address.
- **Layer 7 Context-Aware Routing:** Inspects HTTP `Host` headers and URI path patterns to dispatch requests to distinct upstream applications.
- **Unified TLS Termination:** Offloads cryptographic overhead (RSA/ECDSA decryption) at the cluster edge, managing certificates centrally via Kubernetes Secrets.
- **Decoupled API Routing Policies:** Allows development teams to declare application routing rules independently without touching network firewalls or cloud load balancers.

## 2. Prerequisites & Networking Fundamentals

Understanding Kubernetes Ingress requires mastery of foundational networking layers and reverse proxy mechanics.

| LAYER | NAME | PROTOCOLS / ARTIFACTS | INGRESS ROLE |
| --- | --- | --- | --- |
| Layer 7 | Application Layer | HTTP/1.1, HTTP/2, gRPC, WebSocket, TLS SNI | Ingress Engine Scope |
| Layer 4 | Transport Layer | TCP, UDP (Ports, SYN/ACK, Sequence No.) | Cloud LB / NodePort |
| Layer 3 | Network Layer | IP (Packets, Routing, CIDR, Subnets) | CNI (Calico/Cilium) |

### Core Definitions

- **IP Address & Port:** An IP address identifies a network interface host on a network (Layer 3). A port (0–65535) identifies an isolated operating system process or socket listener (Layer 4).
- **TCP (Transmission Control Protocol):** Connection-oriented protocol providing reliable, ordered, error-checked byte stream delivery via three-way handshakes (`SYN`, `SYN-ACK`, `ACK`).
- **HTTP / HTTPS:** Layer 7 application protocols. Plain HTTP runs in cleartext. HTTPS wraps HTTP inside an encrypted Transport Layer Security (TLS) tunnel.
- **DNS & Hostnames:** Domain Name System maps human-readable Fully Qualified Domain Names (`api.example.com`) to IP addresses (`203.0.113.50`). The client sends the requested domain inside the HTTP `Host` header and the TLS `Server Name Indication` (SNI) extension.
- **TLS Certificates & Keys:** Public X.509 certificate contains the server's public key and domain identity (Subject Alternative Names), signed by a trusted Certificate Authority (CA). The private key decrypts session key exchanges.

### Forward Proxy vs. Reverse Proxy

- **Forward Proxy:** Sits in front of a group of **clients**. Regulates and intercepts outbound requests to the internet (e.g., corporate egress firewalls, content filtering, caching).
- **Reverse Proxy:** Sits in front of a group of **servers**. Receives inbound requests from external clients and routes them internally to destination services (e.g., Ingress Controller, NGINX, HAProxy, Envoy).

### Layer 4 vs. Layer 7 Load Balancing

![Layer 4 vs. Layer 7 Load Balancing (flow diagram). Shows Layer 4 Load Balancing (Transport: TCP/UDP); Client Connection; Layer 4 Load Balancer; Backend Server 1.](assets/kubernetes-ingress-guide/diagram-02.png)

*Figure 2. Layer 4 vs. Layer 7 Load Balancing (flow diagram).*

## 3. Kubernetes Networking Fundamentals

Every pod in a Kubernetes cluster receives a unique IP address from the cluster's Pod CIDR range via the Container Network Interface (CNI) plugin (e.g., Cilium, Calico, AWS VPC CNI).

### Why Pod IPs Are Not Suitable External Endpoints

1. **Ephemeral Lifecycle:** Pods are replaced constantly during deployments, restarts, scaling events, and node drains. Their IPs are completely dynamic and non-deterministic.
2. **Non-Routable Addressing:** Pod IPs belong to an overlay network or VPC subnet not exposed directly to external internet routing tables.
3. **No Native Balancing:** Direct IP communication lacks built-in client-side health checks, automated failover, or path-based distribution.

### The Service Abstraction: ClusterIP, NodePort, and LoadBalancer

![The Service Abstraction ClusterIP NodePort and LoadBalancer (flow diagram). Shows External Client; Cluster Node (Host Network); NodePort (30000-32767); kube-proxy / eBPF Engine.](assets/kubernetes-ingress-guide/diagram-03.png)

*Figure 3. The Service Abstraction ClusterIP NodePort and LoadBalancer (flow diagram).*

| Service Type | Scope | Mechanism | Limitations | Primary Use Case |
| :--- | :--- | :--- | :--- | :--- |
| **ClusterIP** | Internal Only | Allocates a virtual cluster IP managed by `kube-proxy` via `iptables`/IPVS or eBPF. | Inaccessible from outside the cluster. | Inter-service microservice communication, database access, internal caches. |
| **NodePort** | External to Node IP | Opens a dedicated port on every cluster node across `30000-32767`. | Port exhaustion (max 2767 ports), security risk of exposing node IPs, no L7 routing. | Developer debugging, internal on-prem load balancers pointing to nodes. |
| **LoadBalancer** | External via Cloud | Provisions an external Cloud Provider Load Balancer (AWS NLB, GCP Cloud LB) routing to NodePorts. | Costly at scale (1 balancer per service), slow provisioning, no host/path multiplexing. | Edge entrypoint for the Ingress Controller itself, raw TCP/UDP stream exposure. |

### Endpoints and EndpointSlices

For a Service with a selector, Kubernetes manages EndpointSlices that track matching endpoints and expose readiness conditions. Some controllers consume EndpointSlices directly. Others use the Service IP or provider-specific targets.

## 4. What Is Kubernetes Ingress?

**Kubernetes Ingress** is an API resource (`networking.k8s.io/v1`) that defines a declarative set of routing rules, hostnames, URI paths, and TLS configurations for inbound connections targeting cluster services.

> [!IMPORTANT]
> **The Critical Dichotomy: Ingress Resource vs. Ingress Controller**
> - **The Ingress Resource:** A passive declarative schema stored in `etcd`. Creating an Ingress manifest without an Ingress Controller active in the cluster has **zero effect on networking**. No ports will open, no proxies will route, and no DNS will respond.
> - **The Ingress Controller:** An active, continuously running application daemon (typically deployed as a `Deployment` or `DaemonSet`) that monitors the Kubernetes API server for Ingress, Service, and EndpointSlice events, translates them into reverse proxy configurations (NGINX, Envoy, Traefik, HAProxy), and serves actual Layer 7 client traffic.

![What Is Kubernetes Ingress (flow diagram). Shows Kubernetes Control Plane (API & Storage); kube-apiserver; Platform / Dev Operations; Ingress Manifest (YAML).](assets/kubernetes-ingress-guide/diagram-04.png)

*Figure 4. What Is Kubernetes Ingress (flow diagram).*

## 5. Ingress Architecture & Request Lifecycle

A complete trace of a client request entering the infrastructure illustrates how Layer 4 transport, Layer 7 proxying, and internal Kubernetes routing interoperate.

![End-to-end request lifecycle sequence](assets/kubernetes-ingress-guide/illustration-01.png)

*Figure 5. End-to-end request lifecycle sequence.*

### Request Flow Sequence Diagram

![Request Flow Sequence Diagram (sequence)](assets/kubernetes-ingress-guide/diagram-05.png)

*Figure 6. Request Flow Sequence Diagram (sequence).*

> [!NOTE]
Confirm whether your controller targets endpoint IPs, the Service IP, or provider-managed targets. Use that data path to decide which health checks, network policies, and captures are relevant. [Traefik Ingress routing reference](https://doc.traefik.io/traefik/reference/routing-configuration/kubernetes/ingress/)

## 6. Ingress Components Deep Dive

![Ingress Components Deep Dive (flow diagram). Shows Ingress Resource (.yaml); spec.ingressClassName: 'external-nginx'; spec.rules (Hosts, Paths); spec.tls (SecretRef).](assets/kubernetes-ingress-guide/diagram-06.png)

*Figure 7. Ingress Components Deep Dive (flow diagram).*

### 1. The Ingress Resource

An API object defining:

- **`ingressClassName`**: Declares which controller should process this resource.
- **`rules`**: Hostnames and paths mapped to target services.
- **`tls`**: Server certificates and private keys used for decryption.

### 2. The Ingress Controller

A specialized software component responsible for:

- Monitoring the Kubernetes API via Informers and Watchers.
- Generating proxy configuration files dynamically (e.g., `nginx.conf` or Envoy discovery clusters via xDS).
- Executing health checks on upstream pod targets.
- Collecting Layer 7 metrics (RED: Rate, Errors, Duration).

### 3. The IngressClass Resource

Introduced in Kubernetes v1.18 to replace the deprecated `kubernetes.io/ingress.class` annotation. It establishes a multi-tenant cluster environment where multiple controllers (e.g., internal-only vs. internet-facing) coexist without configuration collisions.

```yaml
apiVersion: networking.k8s.io/v1
kind: IngressClass
metadata:
  name: public-nginx
  annotations:
    ingressclass.kubernetes.io/is-default-class: "true"
spec:
  controller: k8s.io/ingress-nginx
```

## 7. Ingress Routing Rules

Ingress supports two primary mechanisms for Layer 7 traffic routing: **Host-based routing** (Virtual Hosting) and **Path-based routing** (URI routing).

### Host-Based Routing (Virtual Hosting)

Routes requests based on the HTTP `Host` header sent by the client.

![Host-Based Routing (Virtual Hosting)](assets/kubernetes-ingress-guide/illustration-02.png)

*Figure 8. Host-Based Routing (Virtual Hosting).*

### Path-Based Routing (URI Context Routing)

Routes requests hitting the same domain to different backend microservices based on the URL prefix or exact string.

![Path-Based Routing (URI Context Routing)](assets/kubernetes-ingress-guide/illustration-03.png)

*Figure 9. Path-Based Routing (URI Context Routing).*

### Path Types: Prefix vs. Exact vs. ImplementationSpecific

The Kubernetes Ingress specification mandates explicit path matching behavior via `pathType`:

| `pathType` | Matching Behavior | Rules & Mechanics | Examples |
| :--- | :--- | :--- | :--- |
| **`Exact`** | Strict string match | Matches the URL path strictly, case-sensitively. A trailing slash is treated as a different path. | `/api` matches `/api`<br>Does **not** match `/api/` or `/api/v1`. |
| **`Prefix`** | Element-by-element prefix match | Matches the path split by the `/` delimiter. Each path element must match fully. | `/api` matches `/api`, `/api/`, and `/api/v1`.<br>Does **not** match `/apiv2`. |
| **`ImplementationSpecific`** | Controller-dependent | Syntax and regex interpretation depend on the Ingress Controller (e.g., NGINX PCRE regex matching). | Defined by annotations like `nginx.ingress.kubernetes.io/use-regex: "true"`. |

![Path Types Prefix vs. Exact vs. ImplementationSpecific (flow diagram). Shows Inbound Request: /api/v1/orders; Path Matching Logic; Exact: /api; Prefix: /api.](assets/kubernetes-ingress-guide/diagram-07.png)

*Figure 10. Path Types Prefix vs. Exact vs. ImplementationSpecific (flow diagram).*

## 8. Complete Kubernetes Ingress YAML Breakdown

This example uses `networking.k8s.io/v1`. Replace `public` with an installed IngressClass, then provide the referenced Services and TLS Secret in the same namespace.

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: enterprise-api-ingress
  namespace: production
  labels:
    app.kubernetes.io/name: enterprise-api
    app.kubernetes.io/part-of: platform-gateway
spec:
  ingressClassName: public
  tls:
    - hosts:
        - demo.example.com
      secretName: demo-example-tls-cert
  rules:
    - host: demo.example.com
      http:
        paths:
          - path: /api
            pathType: Prefix
            backend:
              service:
                name: demo-api-service
                port:
                  number: 8080
          - path: /
            pathType: Prefix
            backend:
              service:
                name: demo-frontend-service
                port:
                  name: http-web
```

### Line-by-Line Schema Breakdown

- `apiVersion: networking.k8s.io/v1`: Stable API version since Kubernetes v1.19. (Never use `extensions/v1beta1` or `networking.k8s.io/v1beta1` which are removed in Kubernetes 1.22+).
- `kind: Ingress`: Declares this object as an Ingress routing resource.
- `metadata.name`: The identifier for this Ingress object within the target namespace (`enterprise-api-ingress`).
- `metadata.namespace`: Enforces namespace isolation. **An Ingress resource can only route traffic to backend Services located in the same namespace.**
- `metadata.annotations`: Key-value configuration overrides passed directly to the controller proxy engine.
- `spec.ingressClassName: public` selects the example's public-facing class. Use the actual class name installed in your cluster.
- `spec.tls`: Array of TLS termination configurations.
  - `hosts`: List of SNI hostnames protected by this certificate.
  - `secretName`: References the Kubernetes Secret of type `kubernetes.io/tls` containing `tls.crt` and `tls.key`.
- `spec.rules`: Array of routing criteria.
  - `host`: The FQDN to match against the client's HTTP `Host` header.
  - `http.paths`: List of URL path mappings under this host.
  - `pathType: Prefix`: Standard element-wise URL prefix evaluation.
  - `backend.service.name`: The exact name of the Kubernetes `Service` to target.
  - `backend.service.port.number`: The numeric port exposed by the target Service.
  - `backend.service.port.name`: Alternatively, the named port (`http-web`) declared on the Service.

## 9. Ingress Controller Comparison

Choosing an Ingress Controller is an architectural decision dictated by throughput, latency, dynamic reconfiguration capabilities, protocol needs, and operational overhead.

![Ingress migration steps. Inventory the old controller, match replacement features, verify traffic in parallel, and cut over with rollback ready.](assets/kubernetes-ingress-guide/diagram-08.png)

*Figure 11. Controller migration from inventory through cutover.*

| Controller | Underpinning Engine | Reconfiguration Architecture | Best Use Cases | Lifecycle & Modern Status |
| :--- | :--- | :--- | :--- | :--- |
| **Ingress NGINX** (Kubernetes community) | NGINX and Lua | Existing deployments may still serve traffic. | Inventory and migrate existing installations. | Retired in March 2026. Maintenance and security updates ended. |
| **Traefik** | Go native | 100% dynamic in-memory configuration updates without process reloads. | Microservices, Docker-centric shops, automated Let's Encrypt TLS issuance out-of-the-box. | Actively developed, commercial enterprise support available from Traefik Labs. |
| **Envoy Gateway** | Envoy Proxy | Dynamic configuration through xDS. | Gateway API deployments. | Verify route and policy support for the release you adopt. |
| **Kong Ingress Controller** | OpenResty (NGINX + Lua) | Dynamic database/in-memory configuration updates via Admin API. | API Gateway requirements: OAuth2, API key validation, consumer rate limiting, developer portals. | Mature, robust plugin marketplace, supported by Kong Inc. |
| **HAProxy Ingress** | HAProxy | Dynamic runtime socket updates with zero packet drops. | High-volume connection concurrency, low CPU overhead, massive TLS connection termination. | High-performance enterprise edge, actively maintained. |

Treat examples using `nginx.ingress.kubernetes.io/*` in this guide as migration references for the retired community controller. Inventory host and path matching, redirects, rewrites, request limits, access controls, and metrics before choosing replacements. [Kubernetes retirement guidance](https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/) · [Gateway API migration guide](https://gateway-api.sigs.k8s.io/guides/migrating-from-ingress/)

## 10. Hands-On Implementation Lab

This lab provides an executable, end-to-end tutorial using `kind` (Kubernetes in Docker). It deploys two sample microservices (`frontend` and `backend-api`) and exposes them through a single Ingress Controller with host and path routing.

### Step 1. Provision a disposable cluster

Install Docker, `kind`, `kubectl`, and Helm. The lab uses a local port-forward, so it needs no cloud load balancer.

```bash
kind create cluster --name ingress-lab
kubectl config current-context

kubectl cluster-info
kubectl get nodes -o wide
kubectl get pods -A
```

### Step 2: Deploy Sample Applications (Frontend & Backend API)

Create `applications.yaml` containing two distinct deployments and services:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: frontend-deployment
  namespace: default
  labels:
    app: frontend
spec:
  replicas: 2
  selector:
    matchLabels:
      app: frontend
  template:
    metadata:
      labels:
        app: frontend
    spec:
      containers:
        - name: web
          image: hashicorp/http-echo:0.2.3
          args:
            - "-text=FRONTEND APPLICATION :: VERSION 1.0.0"
            - "-listen=:80"
          ports:
            - containerPort: 80
---
apiVersion: v1
kind: Service
metadata:
  name: frontend-service
  namespace: default
spec:
  type: ClusterIP
  selector:
    app: frontend
  ports:
    - name: http
      port: 80
      targetPort: 80
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: backend-api-deployment
  namespace: default
  labels:
    app: backend-api
spec:
  replicas: 2
  selector:
    matchLabels:
      app: backend-api
  template:
    metadata:
      labels:
        app: backend-api
    spec:
      containers:
        - name: api
          image: hashicorp/http-echo:0.2.3
          args:
            - "-text=BACKEND API SERVICE :: JSON PAYLOAD OK"
            - "-listen=:8080"
          ports:
            - containerPort: 8080
---
apiVersion: v1
kind: Service
metadata:
  name: backend-api-service
  namespace: default
spec:
  type: ClusterIP
  selector:
    app: backend-api
  ports:
    - name: http
      port: 8080
      targetPort: 8080
```

Apply the applications:

```bash
kubectl apply -f applications.yaml
kubectl wait --namespace default --for=condition=ready pod --selector=app=frontend --timeout=90s
kubectl wait --namespace default --for=condition=ready pod --selector=app=backend-api --timeout=90s
```

### Step 3: Install the Ingress Controller

Install the official Traefik Helm chart with a ClusterIP Service for the local lab. Use a chart version compatible with your lab Kubernetes version. [Traefik Kubernetes setup](https://doc.traefik.io/traefik/setup/kubernetes/)

```bash
helm repo add traefik https://traefik.github.io/charts
helm repo update
helm upgrade --install traefik traefik/traefik \
  --namespace traefik --create-namespace \
  --set service.type=ClusterIP \
  --set ingressClass.enabled=true \
  --set ingressClass.name=traefik \
  --set providers.kubernetesIngress.enabled=true \
  --wait --timeout 3m
```

Verify controller resources:

```bash
kubectl get pods,svc -n traefik
kubectl get ingressclass
```

### Step 4: Create the Ingress Resource

Create `lab-ingress.yaml`. If the previous step shows a different Traefik class name, use that name in `spec.ingressClassName`.

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: lab-unified-ingress
  namespace: default
spec:
  ingressClassName: traefik
  rules:
    - host: lab.local
      http:
        paths:
          - path: /api
            pathType: Prefix
            backend:
              service:
                name: backend-api-service
                port:
                  number: 8080
          - path: /
            pathType: Prefix
            backend:
              service:
                name: frontend-service
                port:
                  number: 80
```

Apply the manifest:

```bash
kubectl apply -f lab-ingress.yaml
```

### Step 5: Test Traffic Routing

Run the port-forward in a separate terminal and leave it open while testing. Traefik forwards the original URI in this example.

```bash
kubectl -n traefik port-forward svc/traefik 8080:80
```

```bash
# 1. Test Root Path -> Routes to Frontend Application
curl -i -H "Host: lab.local" http://localhost:8080/

# Expected output:
# HTTP/1.1 200 OK
# FRONTEND APPLICATION :: VERSION 1.0.0

# 2. Test /api Path -> Routes to Backend API Service
curl -i -H "Host: lab.local" http://localhost:8080/api/

# Expected output:
# HTTP/1.1 200 OK
# BACKEND API SERVICE :: JSON PAYLOAD OK

# 3. Test Unknown Hostname -> Returns Default Backend 404
curl -i -H "Host: unknown.com" http://localhost:8080/

# Expected output:
# HTTP/1.1 404 Not Found
```

### Step 6: Verify Kubernetes Internal Plumbing

```bash
# Inspect the Ingress rules. The port-forward tests do not require an external address.
kubectl get ingress -A
kubectl describe ingress lab-unified-ingress

# Inspect EndpointSlices to confirm Pod IP bindings
kubectl get endpointslices -l kubernetes.io/service-name=frontend-service
kubectl get endpointslices -l kubernetes.io/service-name=backend-api-service
```

### Step 7: Clean Up

Tear down the lab resources:

```bash
kubectl delete -f lab-ingress.yaml
kubectl delete -f applications.yaml
kind delete cluster --name ingress-lab
```

## 11. TLS, HTTPS & Certificate Management

Production Ingress infrastructure must enforce strict cryptographic standards for all external traffic.

![TLS HTTPS & Certificate Management (flow diagram). Shows External Untrusted Network; Web / API Client; Ingress Gateway Tier (TLS Termination); Ingress Controller (Envoy / NGINX).](assets/kubernetes-ingress-guide/diagram-09.png)

*Figure 12. TLS HTTPS & Certificate Management (flow diagram).*

### Secret Representation for TLS

Kubernetes stores TLS certificates as Secrets of type `kubernetes.io/tls`:

```bash
kubectl create secret tls production-wildcard-tls \
  --cert=path/to/fullchain.pem \
  --key=path/to/privkey.pem \
  --namespace=production
```

### Automated Certificate Lifecycle with cert-manager

Manual certificate management is an operational failure mode. The industry standard is **`cert-manager`**, which introduces custom resources (`Issuer`, `ClusterIssuer`, `Certificate`) to automate issuance and renewal from Let's Encrypt or corporate Vault PKI.

![Automated Certificate Lifecycle with cert-manager (flow diagram). Shows Ingress with Annotation\n'cert-manager.io/cluster-issuer'; cert-manager Controller; Let's Encrypt / Vault CA; K8s Secret (tls.crt / tls.key).](assets/kubernetes-ingress-guide/diagram-10.png)

*Figure 13. Automated Certificate Lifecycle with cert-manager (flow diagram).*

```yaml
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-production
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: sre-team@company.com
    privateKeySecretRef:
      name: letsencrypt-prod-account-key
    solvers:
      - http01:
          ingress:
            class: nginx
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: secure-store-ingress
  namespace: production
  annotations:
    cert-manager.io/cluster-issuer: "letsencrypt-production"
    nginx.ingress.kubernetes.io/ssl-redirect: "true"
spec:
  ingressClassName: nginx
  tls:
    - hosts:
        - store.company.com
      secretName: store-tls-auto-cert
  rules:
    - host: store.company.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: store-frontend-svc
                port:
                  number: 80
```

## 12. Advanced Traffic Management

Enterprise workloads require capabilities beyond basic routing, such as canary deployments, rate limiting, and session affinity.

| CAPABILITY | PRIMARY USE CASE | NATIVE K8S SPEC? | CONTROLLER MECHANISM |
| --- | --- | --- | --- |
| Canary Releases | Safe progressive rollouts (10% v2) | No | Annotations / CRDs |
| Sticky Sessions | Stateful legacy UI applications | No | Cookie / Hash injection |
| Rate Limiting | DDoS & brute-force mitigation | No | Leaky Bucket / Redis |
| WebSockets | Real-time duplex channels | Partial (L4) | Upgrade Header Pass |
| Path Rewriting | Strip prefixes (/api/v1 -> /) | No | Regex substitution |

### 1. Canary Releases (Progressive Traffic Splitting)

Allows a platform team to route a tiny percentage of live production traffic to a newly released version of a service without altering DNS or client code.

![Canary Releases (Progressive Traffic Splitting) (flow diagram). Shows Incoming Traffic: 100%; Ingress Controller; Service: api-v1-service (Stable); Service: api-v2-service (Canary).](assets/kubernetes-ingress-guide/diagram-11.png)

*Figure 14. Canary Releases (Progressive Traffic Splitting) (flow diagram).*

```yaml
# Stable Production Ingress
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: api-stable
  namespace: production
spec:
  ingressClassName: nginx
  rules:
    - host: api.company.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: api-v1-service
                port:
                  number: 8080
---
# Canary Deployment Ingress (10% of traffic)
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: api-canary
  namespace: production
  annotations:
    nginx.ingress.kubernetes.io/canary: "true"
    nginx.ingress.kubernetes.io/canary-weight: "10"
spec:
  ingressClassName: nginx
  rules:
    - host: api.company.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: api-v2-service
                port:
                  number: 8080
```

### 2. Sticky Sessions (Session Affinity)

Directs requests from the same user to the same upstream Pod replica using an encrypted cookie.

```yaml
metadata:
  annotations:
    nginx.ingress.kubernetes.io/affinity: "cookie"
    nginx.ingress.kubernetes.io/session-cookie-name: "INGRESS_AFFINITY_ID"
    nginx.ingress.kubernetes.io/session-cookie-expires: "172800"
    nginx.ingress.kubernetes.io/session-cookie-max-age: "172800"
```

### 3. Rate Limiting

Protects upstream services against cascading failure and resource exhaustion:

```yaml
metadata:
  annotations:
    # Allow a maximum of 50 requests per minute from a single client IP
    nginx.ingress.kubernetes.io/limit-rps: "50"
    # Allow bursts of up to 100 requests before rejecting with HTTP 429
    nginx.ingress.kubernetes.io/limit-burst-multiplier: "2"
```

## 13. Ingress Security Best Practices

The Ingress Controller is the internet-facing perimeter of your cluster. Compromise at this layer allows attackers to pivot directly into the internal network.

![Ingress Security Best Practices (flow diagram). Shows Perimeter Edge Defense; Cloud WAF / DDoS Mitigation (Cloudflare / AWS Shield); Client IP Filtering / Geo-Blocking; Ingress Controller Hardening.](assets/kubernetes-ingress-guide/diagram-12.png)

*Figure 15. Ingress Security Best Practices (flow diagram).*

### Production Security Hardening Checklist

- [ ] **Enforce TLS 1.2+ Only:** Disable insecure SSLv3, TLS 1.0, and TLS 1.1. Restrict ciphers to modern AEAD suites (e.g., `ECDHE-ECDSA-AES128-GCM-SHA256`).
- [ ] **Disable Insecure Annotation Snippets:** Prevent CVE-2021-25742 / CVE-2022-4886 (Arbitrary configuration injection in `ingress-nginx`). Ensure `--annotation-value-word-blocklist` and `--enable-annotation-validation` are enabled on the controller daemon.
- [ ] **Restrict Controller RBAC:** Never grant the Ingress Controller's ServiceAccount cluster-admin permissions. Restrict access strictly to read secrets, configmaps, services, endpoints, and ingressclasses.
- [ ] **Strict Client Request Body Limits:** Default to 1MB or 10MB (`nginx.ingress.kubernetes.io/proxy-body-size: "10m"`). Uncapped body limits expose the proxy to out-of-memory (OOM) denial-of-service attacks.
- [ ] **Implement Pod NetworkPolicies:** Apply Kubernetes `NetworkPolicy` objects ensuring the Ingress Controller can **only** reach authorized microservice ports, and blocking arbitrary lateral movement across namespaces.

## 14. Observability & Monitoring

High-performance SRE operations require comprehensive instrumentation based on the **RED Method** (Rate, Errors, Duration).

![Observability & Monitoring (flow diagram). Shows Ingress Controller Pods; Prometheus Server; Grafana SRE Dashboard; Alertmanager (PagerDuty).](assets/kubernetes-ingress-guide/diagram-13.png)

*Figure 16. Observability & Monitoring (flow diagram).*

### Critical SRE Prometheus Metrics (PromQL)

#### 1. Inbound Request Rate (Requests Per Second)
```promql
sum(rate(nginx_ingress_controller_requests[2m])) by (ingress, status)
```

#### 2. HTTP 5xx Error Rate Ratio (SLI Metric)
```promql
sum(rate(nginx_ingress_controller_requests{status=~"5.*"}[2m]))
/ 
sum(rate(nginx_ingress_controller_requests[2m])) * 100
```

#### 3. P99 Request Latency (Duration)
```promql
histogram_quantile(0.99, sum(rate(nginx_ingress_controller_request_duration_seconds_bucket[5m])) by (le, ingress))
```

#### 4. Active Connections & Keepalive Pools
```promql
sum(nginx_ingress_controller_nginx_process_connections) by (state)
```

### Production Structured Access Log Format

Configure the controller to output raw structured JSON to stdout for ingestion into Elasticsearch/OpenSearch/Loki:

```json
{
  "timestamp": "2026-11-20T08:55:02.124Z",
  "client_ip": "203.0.113.195",
  "x_forwarded_for": "203.0.113.195, 10.0.1.5",
  "host": "api.company.com",
  "request_method": "POST",
  "uri": "/v1/transactions",
  "status": 200,
  "request_length": 1420,
  "bytes_sent": 842,
  "request_time": 0.042,
  "upstream_response_time": 0.038,
  "upstream_addr": "10.244.2.18:8080",
  "ssl_protocol": "TLSv1.3",
  "ssl_cipher": "TLS_AES_256_GCM_SHA384"
}
```

## 15. Troubleshooting & Incident Response Runbook

When an edge incident occurs, SREs must systematically isolate whether the failure resides in DNS, Cloud Load Balancer, Ingress Controller, Service definition, or Backend Pods.

![Troubleshooting & Incident Response Runbook (flow diagram). Shows Incident Alert Triggered; Execute: curl -kv https://host.com/path; Diagnose: DNS, Cloud LB, Security Groups, Node Firewalls; Diagnose: Host/Path Mismatch, IngressClass Missing.](assets/kubernetes-ingress-guide/diagram-14.png)

*Figure 17. Troubleshooting & Incident Response Runbook (flow diagram).*

### Troubleshooting Matrix

| Symptom | Root Cause | Diagnosis Command | Immediate Remediation |
| :--- | :--- | :--- | :--- |
| **HTTP 404 Not Found** | Request does not match any configured `host` or `path` rule, or wrong `ingressClassName`. | `kubectl describe ingress <name>`<br>`kubectl logs -n <controller-ns> <pod>` | Verify `spec.rules.host` matches client `Host:` header; check path prefix slashes; verify `spec.ingressClassName`. |
| **HTTP 502 Bad Gateway** | Controller reached worker node or Pod IP, but connection was refused (port closed, app crashed). | `kubectl get endpointslices`<br>`kubectl logs <pod-name>` | Verify `service.port.number` matches target container port; ensure backend process is listening on `0.0.0.0`, not `127.0.0.1`. |
| **HTTP 503 Service Unavailable** | Controller found **zero** healthy endpoints behind the Service. | `kubectl describe svc <svc-name>`<br>`kubectl get pods -l app=<selector>` | Fix failing Pod readiness probes (`readinessProbe`); verify Service `spec.selector` matches Pod `metadata.labels`. |
| **Connection Timeout** | Network packet dropped before reaching Ingress Controller. | `traceroute <ip>`<br>`kubectl get svc -n <controller-ns>` | Check Cloud Load Balancer target group health; review AWS Security Groups / VPC Route Tables. |
| **SSL Handshake Failure** | Client rejected server certificate or SNI mismatch. | `openssl s_client -connect <host>:443 -servername <host>` | Verify Kubernetes TLS secret validity (`cert-manager` status); confirm certificate SAN matches domain. |

## 16. Performance & Reliability

Running Ingress at enterprise scale (50,000+ requests/sec) requires tuning Linux kernel parameters, proxy connection pooling, and autoscaling.

![Performance & Reliability (flow diagram). Shows High Availability Deployment; PodDisruptionBudget (minAvailable: 2); HorizontalPodAutoscaler (CPU / Conns / RPS); TopologySpreadConstraints (Spread across Availability Zones).](assets/kubernetes-ingress-guide/diagram-15.png)

*Figure 18. Performance & Reliability (flow diagram).*

### 1. High Availability Configuration
```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: ingress-controller-pdb
  namespace: ingress-nginx
spec:
  minAvailable: 2
  selector:
    matchLabels:
      app.kubernetes.io/component: controller
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: ingress-controller-hpa
  namespace: ingress-nginx
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: ingress-nginx-controller
  minReplicas: 3
  maxReplicas: 20
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 60
```

### 2. Zero-Downtime Rolling Deployments

When an Ingress Controller pod terminates, external load balancers and kube-proxy take several seconds to deregister the pod IP. Without a `preStop` hook, in-flight connections drop immediately:

```yaml
lifecycle:
  preStop:
    exec:
      # Sleep allows upstream load balancers to register unhealthiness before process stops
      command: ["/bin/sh", "-c", "sleep 15; /usr/local/nginx/sbin/nginx -s quit"]
```

## 17. Production Reference Architecture

The diagram below details an enterprise-grade multi-AZ production topology with clear separation between the **Data Plane** (traffic processing) and the **Control Plane** (configuration lifecycle).

![Production Reference Architecture (flow diagram). Shows Edge Internet Traffic; Public Client Request; Cloudflare / Fastly CDN & WAF; Amazon Route53 (Latency-based DNS).](assets/kubernetes-ingress-guide/diagram-16.png)

*Figure 19. Production Reference Architecture (flow diagram).*

## 18. Kubernetes Ingress vs. Gateway API

The **Gateway API** (`gateway.networking.k8s.io`) is the next-generation Kubernetes standard, designed to address fundamental structural limitations of the legacy Ingress API.

| DIMENSION | TRADITIONAL INGRESS API | MODERN GATEWAY API |
| --- | --- | --- |
| API Group | `networking.k8s.io/v1` | `gateway.networking.k8s.io/v1` |
| Personas / Ownership | Single monolithic file (All-in-one) | Separated: Infra, Ops, App Developer |
| Protocols Supported | HTTP and HTTPS routing | Depends on the route kind and the controller’s support |
| Advanced Routing | Custom non-standard annotations | Core spec (Canary, Headers, Redirects) |
| Portability | Standard host and path rules, with controller-specific annotations | Core conformance for supported routes, with optional features and extensions |
| Multi-Namespace | Backends must reside in same namespace | Cross-namespace routing via ReferenceGrant |

### Migration and rollback

1. Inventory the IngressClasses, routes, TLS Secrets, and controller annotations. Record the current error rate and latency by hostname.
2. Deploy the replacement with a distinct class and test address. Check host and path precedence, TLS certificate selection, redirects, client IP handling, and any access or rate limits.
3. Shift a small share of traffic where the load balancer or DNS setup supports it. Compare 4xx and 5xx rates, upstream timeouts, and certificate errors before expanding.
4. Keep the previous routes and cutover configuration available for rollback during the migration window. After the replacement is stable, verify that traffic no longer reaches the old endpoint and remove the retired controller.

### The Three Personas of Gateway API

![The Three Personas of Gateway API (flow diagram). Shows Infrastructure Provider; GatewayClass (e.g., envoy-gateway); Cluster Platform Operator; Gateway (Edge IP, Ports 80/443, TLS Secrets).](assets/kubernetes-ingress-guide/diagram-17.png)

*Figure 20. The Three Personas of Gateway API (flow diagram).*

### Side-by-Side YAML Comparison

#### Traditional Ingress Manifest
```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: store-ingress
spec:
  ingressClassName: nginx
  rules:
    - host: store.company.com
      http:
        paths:
          - path: /products
            pathType: Prefix
            backend:
              service:
                name: product-service
                port:
                  number: 8080
```

#### Equivalent Gateway API Declarations
```yaml
# Step 1: Managed by Platform SRE (Cluster Edge Gateway)
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: prod-edge-gateway
  namespace: platform-ingress
spec:
  gatewayClassName: eg
  listeners:
    - name: https
      protocol: HTTPS
      port: 443
      hostname: "store.company.com"
      tls:
        certificateRefs:
          - name: store-company-tls
---
# Step 2: Managed by Application Team (Routing Rule)
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: product-route
  namespace: team-store
spec:
  parentRefs:
    - name: prod-edge-gateway
      namespace: platform-ingress
  hostnames:
    - "store.company.com"
  rules:
    - matches:
        - path:
            type: PathPrefix
            value: /products
      backendRefs:
        - name: product-service
          port: 8080
```

## 19. Common Mistakes & Anti-Patterns

| Anti-Pattern | Operational Consequence | Architectural Mitigation |
| :--- | :--- | :--- |
| **Missing Ingress Controller** | Ingress manifests deploy cleanly with `kubectl`, but no external address is assigned and no ports open. | Ensure an Ingress Controller deployment is active and bound via `IngressClass`. |
| **Cross-Namespace Service Routing** | Ingress attempts to point to a service in another namespace (`backend.service.name: svc.other-ns`), resulting in silent routing failures. | Kubernetes Ingress spec restricts backends to the **same namespace**. Use Gateway API with `ReferenceGrant` for cross-namespace routing. |
| **Port Misalignment** | Ingress specifies `service.port.number: 80`, but the Service exposes `8080`, leading to immediate `502 Bad Gateway` errors. | Match Ingress `backend.service.port` to the `port` declared on the `Service` definition (not container's `targetPort`). |
| **Overuse of Fragile Annotations** | Cluttering Ingress with dozens of vendor-specific regex or Lua injection annotations causes breaks during controller upgrades. | Standardize routing logic or transition to Gateway API for native, portable routing specifications. |
| **Single Replica Controller in Production** | Node drain or controller crash causes an outage for the entire cluster's ingress traffic. | Always run at least 3 replicas of the Ingress Controller with Pod Disruption Budgets (`minAvailable: 2`) and zone anti-affinity. |
| **Unbounded Request Body Sizes** | Missing `proxy-body-size` annotation allows large client uploads to trigger OOM kills on controller pods. | Explicitly enforce global and per-ingress request body size ceilings (e.g., 5MB - 10MB). |

## 20. SRE Production Readiness Checklist

Before deploying any Ingress or Ingress Controller into production, verify every criterion below:

### 1. Networking & Traffic Routing

- [ ] DNS `A` or `CNAME` records point to the Cloud Load Balancer with appropriate TTL (≤ 300s).
- [ ] `spec.ingressClassName` is explicitly declared; no reliance on deprecated annotations.
- [ ] All target backend Services exist in the same namespace as the Ingress resource.
- [ ] Endpoints are verified healthy: `kubectl get endpointslices -l kubernetes.io/service-name=<svc>`.

### 2. TLS & Cryptographic Security

- [ ] TLS certificate is valid, not expired, and contains exact matching SAN hostnames.
- [ ] Automated renewal is configured via `cert-manager` with alert notifications on renewal failure.
- [ ] HTTP-to-HTTPS redirect (`ssl-redirect: "true"`) is strictly enforced at the edge.
- [ ] HSTS (HTTP Strict Transport Security) header is injected (`max-age=31536000; includeSubDomains`).

### 3. High Availability & Resilience

- [ ] Ingress Controller runs at least **3 replicas** distributed across separate Availability Zones.
- [ ] `PodDisruptionBudget` is configured with `minAvailable: 2` or `maxUnavailable: 1`.
- [ ] Horizontal Pod Autoscaler (HPA) is configured based on CPU and request latency metrics.
- [ ] `preStop` sleep hook is configured to eliminate packet drops during rolling updates.

### 4. Observability & Alerting

- [ ] Prometheus metrics are scraped from controller endpoint (port 10254 or equivalent).
- [ ] Real-time Grafana dashboard tracking **RED metrics** (Rate, Errors, Duration) is active.
- [ ] PagerDuty alerts configured for 5xx error rate spikes (> 1% for 3 minutes) and elevated P99 latency.
- [ ] JSON-formatted access logging is routed to centralized SIEM / log analytics.

### 5. Perimeter Security

- [ ] Cloud WAF / DDoS shield is placed in front of the external load balancer.
- [ ] Maximum request body size is explicitly constrained (`proxy-body-size`).
- [ ] Rate limiting is enforced on sensitive endpoints (e.g., `/login`, `/auth`, `/checkout`).
- [ ] NetworkPolicy restricts controller egress strictly to backend workload pods.
