# Kubernetes Ingress — Architecture, Traffic Routing, Implementation & Production Operations

> **Document Metadata**
> - **Author:** Principal SRE & Kubernetes Networking Infrastructure Architecture Team
> - **Target Audience:** Platform Engineers, SREs, DevOps Engineers, Kubernetes Administrators, Application Architects
> - **Status:** Approved / Production Standard
> - **Kubernetes Target Version:** v1.24+ (API: `networking.k8s.io/v1`)
> - **Confluence Space:** Infrastructure Architecture / Kubernetes Platform / Traffic Management

---

## Executive Summary & Document Map

Kubernetes Ingress is the foundational Layer 7 (HTTP/HTTPS) edge traffic routing mechanism for modern container platforms. While Kubernetes Services (`ClusterIP`, `NodePort`, `LoadBalancer`) operate predominantly at Layer 4 (TCP/UDP), Ingress decouples external DNS hostnames, URI routing rules, TLS certificates, and traffic shaping policies from internal workload topology.

```
       +---------------------------------------------------------------------------------+
       |                                   DOCUMENT MAP                                  |
       +---------------------------------------------------------------------------------+
       | 1. Executive Overview                  | 11. TLS, HTTPS & Cert Management       |
       | 2. Prerequisites & Networking          | 12. Advanced Traffic Management        |
       | 3. Kubernetes Networking Fundamentals  | 13. Ingress Security Best Practices    |
       | 4. What Is Kubernetes Ingress?         | 14. Observability & Monitoring         |
       | 5. Architecture & Request Lifecycle    | 15. Troubleshooting & Incident Runbook |
       | 6. Ingress Components Deep Dive        | 16. Performance & Reliability          |
       | 7. Ingress Routing Rules               | 17. Production Reference Architecture  |
       | 8. Complete Ingress YAML Breakdown     | 18. Kubernetes Ingress vs Gateway API  |
       | 9. Ingress Controller Comparison       | 19. Common Mistakes & Anti-Patterns    |
       | 10. Hands-On Implementation Lab        | 20. SRE Production Checklist           |
       +---------------------------------------------------------------------------------+
```

---

# 1. Executive Overview

### The Ingress Problem Statement
In a vanilla Kubernetes cluster, containerized Pods are ephemeral, dynamically scheduled across heterogeneous compute nodes, and assigned dynamic private IP addresses that are non-routable from the public internet or external corporate networks.

Historically, exposing workloads externally involved three legacy approaches:
1. **Direct HostPorts:** Binding container ports directly to node physical interfaces (introduces port collision, security risks, and breaks scheduling elasticity).
2. **NodePort Services:** Allocating a high-range port (`30000-32767`) on every cluster node (demands external port-translation infrastructure, exposes node IPs, and lacks Layer 7 path routing).
3. **LoadBalancer Services:** Provisioning a dedicated cloud provider Network Load Balancer (NLB/ELB/ALB) for *every* individual service.

At enterprise scale (100+ microservices), creating a separate cloud load balancer for each service incurs prohibitive cloud infrastructure expenses, exhausts cloud provider IP/balancer quotas, creates DNS sprawl, and prevents unified TLS certificate management, global rate limiting, and centralized authentication.

```mermaid
flowchart TD
    subgraph External ["External Traffic Space"]
        Client1["External Client (Web)"]
        Client2["External Client (Mobile)"]
        DNS["Authoritative DNS (*.example.com)"]
    end

    subgraph Edge ["Cluster Edge (Single Entrypoint)"]
        CloudLB["Layer 4 Cloud Load Balancer (Single Public IP: 203.0.113.10)"]
    end

    subgraph K8s ["Kubernetes Cluster Boundary"]
        subgraph IngressLayer ["Ingress Controller (Envoy / NGINX / Traefik)"]
            IC_Pod1["Controller Pod Replica 1"]
            IC_Pod2["Controller Pod Replica 2"]
        end

        subgraph RoutingRules ["Layer 7 Routing Engine"]
            H1["Host: store.example.com"]
            H2["Host: api.example.com"]
            P1["Path: /checkout"]
            P2["Path: /catalog"]
        end

        subgraph Backends ["Cluster Internal Services & Pods"]
            Svc_Checkout["Service: checkout-svc"]
            Svc_Catalog["Service: catalog-svc"]
            Svc_API["Service: core-api-svc"]
            
            Pod_Checkout["Pods: checkout-*"]
            Pod_Catalog["Pods: catalog-*"]
            Pod_API["Pods: api-*"]
        end
    end

    Client1 -->|HTTPS 443| CloudLB
    Client2 -->|HTTPS 443| CloudLB
    CloudLB -->|TCP Pass-through / NodePort| IC_Pod1 & IC_Pod2
    IC_Pod1 & IC_Pod2 --> H1 & H2
    H1 --> P1 & P2
    P1 --> Svc_Checkout --> Pod_Checkout
    P2 --> Svc_Catalog --> Pod_Catalog
    H2 --> Svc_API --> Pod_API

    classDef k8s fill:#1a237e,stroke:#3949ab,stroke-width:2px,color:#fff;
    classDef edge fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    classDef pod fill:#004d40,stroke:#00897b,stroke-width:2px,color:#fff;
    class CloudLB edge;
    class IC_Pod1,IC_Pod2 k8s;
    class Pod_Checkout,Pod_Catalog,Pod_API pod;
```

### Core Problems Solved by Kubernetes Ingress
- **Single Edge IP / Load Balancer Consolidation:** Routes hundreds of services through a single external load balancer and public IP address.
- **Layer 7 Context-Aware Routing:** Inspects HTTP `Host` headers and URI path patterns to dispatch requests to distinct upstream applications.
- **Unified TLS Termination:** Offloads cryptographic overhead (RSA/ECDSA decryption) at the cluster edge, managing certificates centrally via Kubernetes Secrets.
- **Decoupled API Routing Policies:** Allows development teams to declare application routing rules independently without touching network firewalls or cloud load balancers.

---

# 2. Prerequisites & Networking Fundamentals

Understanding Kubernetes Ingress requires mastery of foundational networking layers and reverse proxy mechanics.

```
+----------------------------------------------------------------------------------------------------+
|                                    OSI / TCP-IP NETWORKING STACK                                   |
+---------+--------------------+-------------------------------------------+-------------------------+
| LAYER   | NAME               | PROTOCOLS / ARTIFACTS                     | INGRESS ROLE            |
+---------+--------------------+-------------------------------------------+-------------------------+
| Layer 7 | Application Layer  | HTTP/1.1, HTTP/2, gRPC, WebSocket, TLS SNI| Ingress Engine Scope    |
| Layer 4 | Transport Layer    | TCP, UDP (Ports, SYN/ACK, Sequence No.)   | Cloud LB / NodePort     |
| Layer 3 | Network Layer      | IP (Packets, Routing, CIDR, Subnets)      | CNI (Calico/Cilium)     |
+---------+--------------------+-------------------------------------------+-------------------------+
```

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

```mermaid
flowchart TD
    subgraph L4_Traffic ["Layer 4 Load Balancing (Transport: TCP/UDP)"]
        L4_Client["Client Connection"] -->|IP:Port Match Only| L4_LB["Layer 4 Load Balancer"]
        L4_LB -->|Packet Forwarding / NAT| L4_Node1["Backend Server 1"]
        L4_LB -->|Packet Forwarding / NAT| L4_Node2["Backend Server 2"]
        note1["Inspects: Src/Dst IP, Src/Dst TCP Port\nBlind to: Host headers, URIs, Cookies, Headers, Payloads\nZero TLS decryption at LB"]
    end

    subgraph L7_Traffic ["Layer 7 Load Balancing (Application: HTTP/HTTPS)"]
        L7_Client["Client HTTP Request"] -->|Terminates TCP & TLS| L7_LB["Layer 7 Reverse Proxy (Ingress)"]
        L7_LB -->|"Host: app.com/api"| L7_API["API Microservice"]
        L7_LB -->|"Host: app.com/static"| L7_Static["Static Assets S3/Nginx"]
        L7_LB -->|"Header: auth=canary"| L7_Canary["Canary V2 Pods"]
        note2["Inspects: Full HTTP message, URL path, Host, Headers\nTerminates & decrypts TLS\nCan modify headers, rewrite paths, enforce auth"]
    end

    classDef l4 fill:#263238,stroke:#455a64,stroke-width:2px,color:#fff;
    classDef l7 fill:#1a237e,stroke:#283593,stroke-width:2px,color:#fff;
    class L4_Traffic l4;
    class L7_Traffic l7;
```

---

# 3. Kubernetes Networking Fundamentals

Every pod in a Kubernetes cluster receives a unique IP address from the cluster's Pod CIDR range via the Container Network Interface (CNI) plugin (e.g., Cilium, Calico, AWS VPC CNI).

### Why Pod IPs Are Not Suitable External Endpoints
1. **Ephemeral Lifecycle:** Pods are replaced constantly during deployments, restarts, scaling events, and node drains. Their IPs are completely dynamic and non-deterministic.
2. **Non-Routable Addressing:** Pod IPs belong to an overlay network or VPC subnet not exposed directly to external internet routing tables.
3. **No Native Balancing:** Direct IP communication lacks built-in client-side health checks, automated failover, or path-based distribution.

### The Service Abstraction: ClusterIP, NodePort, and LoadBalancer

```mermaid
flowchart LR
    Client(["External Client"])
    
    subgraph Node ["Cluster Node (Host Network)"]
        NP["NodePort (30000-32767)"]
        KP["kube-proxy / eBPF Engine"]
    end

    subgraph ClusterInternal ["Kubernetes Virtual Overlay"]
        CIP["Service ClusterIP (Virtual IP)"]
        ES["EndpointSlice (Live Pod IPs)"]
    end

    subgraph Pods ["Workload Tier"]
        P1["Pod 1: 10.244.1.15:8080"]
        P2["Pod 2: 10.244.2.22:8080"]
    end

    Client -->|Public Internet| NP
    NP --> KP
    CIP --> KP
    KP -.->|Reads Targets| ES
    KP -->|DNAT / Direct Routing| P1
    KP -->|DNAT / Direct Routing| P2

    classDef node fill:#37474f,stroke:#78909c,stroke-width:2px,color:#fff;
    classDef cluster fill:#0d47a1,stroke:#1976d2,stroke-width:2px,color:#fff;
    classDef pod fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    class Node node;
    class ClusterInternal cluster;
    class Pods pod;
```

| Service Type | Scope | Mechanism | Limitations | Primary Use Case |
| :--- | :--- | :--- | :--- | :--- |
| **ClusterIP** | Internal Only | Allocates a virtual cluster IP managed by `kube-proxy` via `iptables`/IPVS or eBPF. | Inaccessible from outside the cluster. | Inter-service microservice communication, database access, internal caches. |
| **NodePort** | External to Node IP | Opens a dedicated port on every cluster node across `30000-32767`. | Port exhaustion (max 2767 ports), security risk of exposing node IPs, no L7 routing. | Developer debugging, internal on-prem load balancers pointing to nodes. |
| **LoadBalancer** | External via Cloud | Provisions an external Cloud Provider Load Balancer (AWS NLB, GCP Cloud LB) routing to NodePorts. | Costly at scale (1 balancer per service), slow provisioning, no host/path multiplexing. | Edge entrypoint for the Ingress Controller itself, raw TCP/UDP stream exposure. |

### Endpoints and EndpointSlices
When a Kubernetes Service is created with a `.spec.selector`, the EndpointSlice controller automatically generates `EndpointSlice` objects. These objects track the healthy Pod IP addresses matching the selector labels and their port readiness. The Ingress Controller uses EndpointSlices directly to route traffic to active Pods.

---

# 4. What Is Kubernetes Ingress?

**Kubernetes Ingress** is an API resource (`networking.k8s.io/v1`) that defines a declarative set of routing rules, hostnames, URI paths, and TLS configurations for inbound connections targeting cluster services.

> [!IMPORTANT]
> **The Critical Dichotomy: Ingress Resource vs. Ingress Controller**
> - **The Ingress Resource:** A passive declarative schema stored in `etcd`. Creating an Ingress manifest without an Ingress Controller active in the cluster has **zero effect on networking**. No ports will open, no proxies will route, and no DNS will respond.
> - **The Ingress Controller:** An active, continuously running application daemon (typically deployed as a `Deployment` or `DaemonSet`) that monitors the Kubernetes API server for Ingress, Service, and EndpointSlice events, translates them into reverse proxy configurations (NGINX, Envoy, Traefik, HAProxy), and serves actual Layer 7 client traffic.

```mermaid
flowchart TD
    subgraph ControlPlane ["Kubernetes Control Plane (API & Storage)"]
        API["kube-apiserver"]
        ETCD[("etcd Storage")]
        API <--> ETCD
    end

    subgraph DeveloperSpace ["Platform / Dev Operations"]
        Manifest["Ingress Manifest (YAML)"]
        kubectl["kubectl apply -f ingress.yaml"]
        Manifest --> kubectl --> API
    end

    subgraph IngressController ["Ingress Controller Infrastructure (e.g., ingress-nginx)"]
        Watcher["K8s API Watcher / Reconciler Loop"]
        ConfigGen["Config Generator & Template Engine"]
        ProxyEngine["Proxy Core Engine (Worker Threads / Event Loop)"]
        
        Watcher -->|Streams Ingress/Endpoint updates| ConfigGen
        ConfigGen -->|Dynamically updates / Hot-reloads| ProxyEngine
    end

    API -.->|Watch Stream| Watcher
    
    subgraph DataPlane ["Live Traffic Data Plane"]
        ClientTraffic["Client HTTP/HTTPS Traffic"] -->|Port 80/443| ProxyEngine
        ProxyEngine -->|Direct Pod IP Forwarding| Pod1["Target Pod A (10.244.1.5)"]
        ProxyEngine -->|Direct Pod IP Forwarding| Pod2["Target Pod B (10.244.2.8)"]
    end

    classDef cp fill:#212121,stroke:#616161,stroke-width:2px,color:#fff;
    classDef dev fill:#2e7d32,stroke:#4caf50,stroke-width:2px,color:#fff;
    classDef ic fill:#1565c0,stroke:#42a5f5,stroke-width:2px,color:#fff;
    classDef data fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    class ControlPlane cp;
    class DeveloperSpace dev;
    class IngressController ic;
    class DataPlane data;
```

---

# 5. Ingress Architecture & Request Lifecycle

A complete trace of a client request entering the infrastructure illustrates how Layer 4 transport, Layer 7 proxying, and internal Kubernetes routing interoperate.

```
+------------------------------------------------------------------------------------------------------------------------+
|                                           END-TO-END REQUEST LIFECYCLE SEQUENCE                                        |
+------------------------------------------------------------------------------------------------------------------------+
 [Client Browser]
        |
        | 1. Resolves DNS: A/AAAA lookup for "api.production.company.com"
        v
 [External DNS Nameserver] -> Returns Public IP of Cloud Load Balancer (203.0.113.88)
        |
        | 2. Initiates TCP 3-Way Handshake + TLS ClientHello (SNI: "api.production.company.com")
        v
 [Cloud L4 Network Load Balancer (NLB)]
        |
        | 3. TCP Pass-Through / DNAT to Worker Node NodePort (e.g., 10.0.1.15:31443)
        v
 [Worker Node Network Interface (eth0)]
        |
        | 4. Kernel routing / kube-proxy / Cilium eBPF redirects to Ingress Controller Pod
        v
 [Ingress Controller Pod (Reverse Proxy: Envoy / NGINX)]
        |
        | 5. Completes TLS Handshake (Decrypts payload using Secret certificate)
        | 6. Inspects HTTP Request: Host="api.production.company.com", Path="/v1/orders"
        | 7. Matches Ingress Resource routing rule -> Identifies Service: "orders-svc", Port: 8080
        | 8. Queries in-memory Endpoint table -> Resolves target Pod IP: 10.244.3.44:8080
        | 9. Applies Middleware: Rate limiting, Security headers, Path rewrite
        | 10. Establishes upstream HTTP connection directly to Pod IP
        v
 [Application Pod Container]
        |
        | 11. Handles request logic, generates HTTP 200 JSON payload
        v
 [Ingress Controller] -> Gzips payload, records access log, emits Prometheus latency metrics
        |
        v
 [Client Browser] -> Renders HTTP 200 response
```

### Request Flow Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    actor Client as External Client
    participant DNS as Route53 / Cloudflare DNS
    participant NLB as Cloud L4 Load Balancer
    participant IC as Ingress Controller (Data Plane)
    participant K8sAPI as kube-apiserver
    participant Svc as K8s Service / EndpointSlice
    participant Pod as Application Pod

    Note over IC,K8sAPI: Control Plane (Continuous Reconciliation)
    IC->>K8sAPI: Watch Ingress, Service, EndpointSlice events
    K8sAPI-->>IC: Update in-memory routing tables (Pod IPs: 10.244.2.14, 10.244.3.22)

    Note over Client,Pod: Data Plane (Live Request Path)
    Client->>DNS: Resolve "store.company.com"
    DNS-->>Client: Returns NLB Anycast IP (203.0.113.5)
    Client->>NLB: TCP SYN + TLS Handshake (SNI: store.company.com)
    NLB->>IC: TCP Forward to Controller Pod
    Note over IC: TLS Termination (Cert from K8s Secret)<br/>Match Host & Path (/cart)<br/>Select healthy Pod IP from EndpointSlice
    IC->>Pod: HTTP/1.1 or gRPC forward to 10.244.2.14:8080 (Bypasses kube-proxy)
    Pod-->>IC: HTTP 200 OK + Response Body
    IC-->>Client: HTTPS 200 OK (Encrypted)
```

> [!NOTE]
> **Performance Architecture Note:** Production Ingress Controllers (NGINX, Envoy, Traefik) **bypass `kube-proxy` cluster IP routing entirely**. Rather than proxying traffic to the virtual `ClusterIP` and suffering double NAT, the controller reads the `EndpointSlice` directly from the API server and load balances directly to the container's private Pod IP.

---

# 6. Ingress Components Deep Dive

```mermaid
flowchart LR
    subgraph IC_Resource ["Ingress Resource (.yaml)"]
        ClassRef["spec.ingressClassName: 'external-nginx'"]
        Rules["spec.rules (Hosts, Paths)"]
        TLSConf["spec.tls (SecretRef)"]
    end

    subgraph IC_Class ["IngressClass Object"]
        ClassName["Name: external-nginx"]
        ControllerID["spec.controller: k8s.io/ingress-nginx"]
        Params["spec.parameters (Optional CRD Ref)"]
    end

    subgraph IC_Daemon ["Ingress Controller Instance"]
        ControllerProc["Controller Manager (Reconciler)"]
        ProxyWorkers["Reverse Proxy Core"]
    end

    ClassRef -->|Binds by string name| ClassName
    ClassName -->|Matches identity| ControllerProc
    ControllerProc -->|Compiles rules to runtime config| ProxyWorkers
    TLSConf -.->|Fetches SSL Secret| ProxyWorkers

    classDef res fill:#1e3c72,stroke:#2a5298,stroke-width:2px,color:#fff;
    classDef cls fill:#2b580c,stroke:#639a67,stroke-width:2px,color:#fff;
    classDef ctl fill:#4a148c,stroke:#7b1fa2,stroke-width:2px,color:#fff;
    class IC_Resource res;
    class IC_Class cls;
    class IC_Daemon ctl;
```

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

---

# 7. Ingress Routing Rules

Ingress supports two primary mechanisms for Layer 7 traffic routing: **Host-based routing** (Virtual Hosting) and **Path-based routing** (URI routing).

### Host-Based Routing (Virtual Hosting)
Routes requests based on the HTTP `Host` header sent by the client.

```
client.example.com ---------\
                             +---> [ Ingress Controller ] ---> app-frontend-svc:80
admin.example.com ----------/                                 app-admin-svc:80
```

### Path-Based Routing (URI Context Routing)
Routes requests hitting the same domain to different backend microservices based on the URL prefix or exact string.

```
api.example.com/orders -----> [ Ingress Controller ] ---> orders-microservice:8080
api.example.com/users ------> [ Ingress Controller ] ---> users-microservice:8080
api.example.com/ ------------> [ Ingress Controller ] ---> root-web-svc:80
```

### Path Types: Prefix vs. Exact vs. ImplementationSpecific

The Kubernetes Ingress specification mandates explicit path matching behavior via `pathType`:

| `pathType` | Matching Behavior | Rules & Mechanics | Examples |
| :--- | :--- | :--- | :--- |
| **`Exact`** | Strict string match | Matches the URL path strictly, case-sensitively. A trailing slash is treated as a different path. | `/api` matches `/api`<br>Does **not** match `/api/` or `/api/v1`. |
| **`Prefix`** | Element-by-element prefix match | Matches the path split by the `/` delimiter. Each path element must match fully. | `/api` matches `/api`, `/api/`, and `/api/v1`.<br>Does **not** match `/apiv2`. |
| **`ImplementationSpecific`** | Controller-dependent | Syntax and regex interpretation depend on the Ingress Controller (e.g., NGINX PCRE regex matching). | Defined by annotations like `nginx.ingress.kubernetes.io/use-regex: "true"`. |

```mermaid
flowchart TD
    Req["Inbound Request: /api/v1/orders"]
    
    subgraph RuleEvaluation ["Path Matching Logic"]
        RuleExact["Exact: /api"]
        RulePrefix["Prefix: /api"]
        RuleCatchAll["Prefix: /"]
    end

    Req --> RuleExact
    RuleExact -->|No Match| RulePrefix
    RulePrefix -->|Match: Splits on '/' and compares segments| TargetService["Routes to: backend-api-svc"]
    RuleCatchAll -.->|Lower Priority Fallback| DefaultService["Routes to: fallback-svc"]

    classDef eval fill:#263238,stroke:#546e7a,stroke-width:2px,color:#fff;
    classDef match fill:#1b5e20,stroke:#43a047,stroke-width:2px,color:#fff;
    class RuleEvaluation eval;
    class TargetService match;
```

---

# 8. Complete Kubernetes Ingress YAML Breakdown

Below is a fully functional, production-ready Ingress manifest utilizing the modern `networking.k8s.io/v1` specification.

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: enterprise-api-ingress
  namespace: production
  labels:
    app.kubernetes.io/name: enterprise-api
    app.kubernetes.io/part-of: platform-gateway
  annotations:
    nginx.ingress.kubernetes.io/backend-protocol: "HTTP"
    nginx.ingress.kubernetes.io/proxy-connect-timeout: "15"
    nginx.ingress.kubernetes.io/proxy-read-timeout: "60"
    nginx.ingress.kubernetes.io/ssl-redirect: "true"
spec:
  ingressClassName: public-nginx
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
- `spec.ingressClassName: public-nginx`: Explicitly binds this resource to an `IngressClass` object named `public-nginx`, preventing accidental parsing by internal controllers.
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

---

# 9. Ingress Controller Comparison

Choosing an Ingress Controller is an architectural decision dictated by throughput, latency, dynamic reconfiguration capabilities, protocol needs, and operational overhead.

```mermaid
quadrantChart
    title Ingress Controller Architectural Positioning
    x-axis Low Extensibility --> High Extensibility / Programmability
    y-axis Static Reload Architecture --> Dynamic xDS / Real-time Configuration
    quadrant-1 Cloud Native Service Meshes
    quadrant-2 Enterprise API Gateways
    quadrant-3 Traditional Web Proxies
    quadrant-4 Modern Dynamic Proxies
    ingress-nginx: [0.35, 0.25]
    HAProxy: [0.30, 0.45]
    Traefik: [0.70, 0.85]
    Kong: [0.85, 0.80]
    Envoy Gateway: [0.90, 0.95]
```

| Controller | Underpinning Engine | Reconfiguration Architecture | Best Use Cases | Lifecycle & Modern Status |
| :--- | :--- | :--- | :--- | :--- |
| **ingress-nginx** (Kubernetes Community) | NGINX Open Source + Lua | Traditional template rewrite with worker process reloads on certain changes (Lua used for dynamic backend updates). | Standard workloads, ubiquitous documentation, rapid local lab setup. | Stable, but feature-frozen. The community actively recommends Gateway API and Envoy-based controllers for new production platforms. |
| **Traefik** | Go native | 100% dynamic in-memory configuration updates without process reloads. | Microservices, Docker-centric shops, automated Let's Encrypt TLS issuance out-of-the-box. | Actively developed, commercial enterprise support available from Traefik Labs. |
| **Envoy Gateway / Contour / Emissary** | Envoy Proxy (C++) | Dynamic xDS gRPC control plane APIs. Zero reload drops, thread-local lockless table swaps. | Ultra-low latency, large-scale clusters (10k+ pods), gRPC/HTTP3, modern Gateway API adoption. | Industry-standard tier-1 foundation. Cloud Native Computing Foundation (CNCF) graduate. |
| **Kong Ingress Controller** | OpenResty (NGINX + Lua) | Dynamic database/in-memory configuration updates via Admin API. | API Gateway requirements: OAuth2, API key validation, consumer rate limiting, developer portals. | Mature, robust plugin marketplace, supported by Kong Inc. |
| **HAProxy Ingress** | HAProxy | Dynamic runtime socket updates with zero packet drops. | High-volume connection concurrency, low CPU overhead, massive TLS connection termination. | High-performance enterprise edge, actively maintained. |

---

# 10. Hands-On Implementation Lab

This lab provides an executable, end-to-end tutorial using `kind` (Kubernetes in Docker). It deploys two sample microservices (`frontend` and `backend-api`) and exposes them through a single Ingress Controller with host and path routing.

### Step 1: Provision Cluster with Ingress Port Mappings
Create a file named `kind-cluster.yaml`. This configuration maps container ports 80 and 443 from the host machine directly into the kind worker node.

```yaml
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
  - role: control-plane
    extraPortMappings:
      - containerPort: 80
        hostPort: 80
        protocol: TCP
      - containerPort: 443
        hostPort: 443
        protocol: TCP
```

Deploy the cluster and verify connectivity:

```bash
kind create cluster --config kind-cluster.yaml --name ingress-lab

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
Deploy the official Ingress-NGINX controller customized specifically for `kind`:

```bash
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml

# Wait for the Ingress-NGINX admission webhook and controller pods to be operational
kubectl wait --namespace ingress-nginx \
  --for=condition=ready pod \
  --selector=app.kubernetes.io/component=controller \
  --timeout=180s
```

Verify controller resources:

```bash
kubectl get pods -n ingress-nginx -o wide
kubectl get ingressclass
```

### Step 4: Create the Ingress Resource
Create `lab-ingress.yaml`:

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: lab-unified-ingress
  namespace: default
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target: /$2
spec:
  ingressClassName: nginx
  rules:
    - host: lab.local
      http:
        paths:
          - path: /api(/|$)(.*)
            pathType: ImplementationSpecific
            backend:
              service:
                name: backend-api-service
                port:
                  number: 8080
          - path: /()(.*)
            pathType: ImplementationSpecific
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
Use `curl` to simulate HTTP requests with host headers pointing to `localhost:80`:

```bash
# 1. Test Root Path -> Routes to Frontend Application
curl -i -H "Host: lab.local" http://localhost/

# Expected output:
# HTTP/1.1 200 OK
# FRONTEND APPLICATION :: VERSION 1.0.0

# 2. Test /api Path -> Routes to Backend API Service
curl -i -H "Host: lab.local" http://localhost/api/

# Expected output:
# HTTP/1.1 200 OK
# BACKEND API SERVICE :: JSON PAYLOAD OK

# 3. Test Unknown Hostname -> Returns Default Backend 404
curl -i -H "Host: unknown.com" http://localhost/

# Expected output:
# HTTP/1.1 404 Not Found
```

### Step 6: Verify Kubernetes Internal Plumbing

```bash
# Inspect the Ingress definition and address assignment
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

---

# 11. TLS, HTTPS & Certificate Management

Production Ingress infrastructure must enforce strict cryptographic standards for all external traffic.

```mermaid
flowchart TD
    subgraph ClientSpace ["External Untrusted Network"]
        ClientBrowser["Web / API Client"]
    end

    subgraph ClusterEdge ["Ingress Gateway Tier (TLS Termination)"]
        IngressProxy["Ingress Controller (Envoy / NGINX)"]
        CertSecret["K8s Secret: tls-prod-cert\n(tls.crt + tls.key)"]
    end

    subgraph InternalMesh ["Cluster Private Network (Plaintext or mTLS)"]
        BackendPod1["Upstream Pod 1"]
        BackendPod2["Upstream Pod 2"]
    end

    ClientBrowser -->|Encrypted TLS (HTTPS: 443)| IngressProxy
    CertSecret -.->|Loads private key| IngressProxy
    IngressProxy -->|Plaintext HTTP / Direct mTLS (Port 8080)| BackendPod1
    IngressProxy -->|Plaintext HTTP / Direct mTLS (Port 8080)| BackendPod2

    classDef client fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef edge fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    classDef pod fill:#1b5e20,stroke:#43a047,stroke-width:2px,color:#fff;
    class ClientBrowser client;
    class IngressProxy,CertSecret edge;
    class BackendPod1,BackendPod2 pod;
```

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

```mermaid
flowchart LR
    Ingress["Ingress with Annotation\n'cert-manager.io/cluster-issuer'"]
    CM["cert-manager Controller"]
    ACME["Let's Encrypt / Vault CA"]
    Secret["K8s Secret (tls.crt / tls.key)"]

    Ingress -->|Discovered by| CM
    CM -->|ACME HTTP-01 / DNS-01 Challenge| ACME
    ACME -->|Signs & issues certificate| CM
    CM -->|Creates & periodically renews| Secret
    Secret -.->|Loaded by| Ingress

    classDef k8s fill:#1a237e,stroke:#3949ab,stroke-width:2px,color:#fff;
    class Ingress,CM,Secret k8s;
```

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

---

# 12. Advanced Traffic Management

Enterprise workloads require capabilities beyond basic routing, such as canary deployments, rate limiting, and session affinity.

```
+-----------------------------------------------------------------------------------------------------------+
|                                  ADVANCED TRAFFIC PATTERNS MATRIX                                         |
+----------------------+-------------------------------------+--------------------+-------------------------+
| CAPABILITY           | PRIMARY USE CASE                    | NATIVE K8S SPEC?   | CONTROLLER MECHANISM    |
+----------------------+-------------------------------------+--------------------+-------------------------+
| Canary Releases      | Safe progressive rollouts (10% v2)  | No                 | Annotations / CRDs      |
| Sticky Sessions      | Stateful legacy UI applications     | No                 | Cookie / Hash injection |
| Rate Limiting        | DDoS & brute-force mitigation       | No                 | Leaky Bucket / Redis    |
| WebSockets           | Real-time duplex channels           | Partial (L4)       | Upgrade Header Pass     |
| Path Rewriting       | Strip prefixes (/api/v1 -> /)       | No                 | Regex substitution      |
+----------------------+-------------------------------------+--------------------+-------------------------+
```

### 1. Canary Releases (Progressive Traffic Splitting)
Allows a platform team to route a tiny percentage of live production traffic to a newly released version of a service without altering DNS or client code.

```mermaid
flowchart LR
    ClientTraffic["Incoming Traffic: 100%"] --> IC["Ingress Controller"]
    IC -->|90% Default Traffic| V1["Service: api-v1-service (Stable)"]
    IC -->|10% Canary Traffic| V2["Service: api-v2-service (Canary)"]

    classDef stable fill:#1b5e20,stroke:#43a047,stroke-width:2px,color:#fff;
    classDef canary fill:#e65100,stroke:#f57c00,stroke-width:2px,color:#fff;
    class V1 stable;
    class V2 canary;
```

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

---

# 13. Ingress Security Best Practices

The Ingress Controller is the internet-facing perimeter of your cluster. Compromise at this layer allows attackers to pivot directly into the internal network.

```mermaid
flowchart TD
    subgraph EdgeSecurity ["Perimeter Edge Defense"]
        WAF["Cloud WAF / DDoS Mitigation (Cloudflare / AWS Shield)"]
        IPAllow["Client IP Filtering / Geo-Blocking"]
    end

    subgraph IngressSecurity ["Ingress Controller Hardening"]
        TLSConfig["TLS 1.3 / Strict Cipher Suites"]
        RateLimit["Rate Limiting (RPS / Burst limits)"]
        BodyLimit["Max Body Size Limits (e.g., 10MB)"]
        SecHeaders["HSTS / CSP / X-Frame-Options Injection"]
    end

    subgraph ClusterSecurity ["Internal Pod Boundary"]
        RBAC["Least-Privilege Controller ServiceAccount"]
        NetPol["NetworkPolicy: Isolate Pod Egress/Ingress"]
        NonRoot["Run Controller as Non-Root User"]
    end

    WAF --> IPAllow --> TLSConfig --> RateLimit --> BodyLimit --> SecHeaders --> NetPol

    classDef edge fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef ic fill:#0d47a1,stroke:#1976d2,stroke-width:2px,color:#fff;
    classDef internal fill:#1b5e20,stroke:#388e3c,stroke-width:2px,color:#fff;
    class EdgeSecurity edge;
    class IngressSecurity ic;
    class ClusterSecurity internal;
```

### Production Security Hardening Checklist
- [ ] **Enforce TLS 1.2+ Only:** Disable insecure SSLv3, TLS 1.0, and TLS 1.1. Restrict ciphers to modern AEAD suites (e.g., `ECDHE-ECDSA-AES128-GCM-SHA256`).
- [ ] **Disable Insecure Annotation Snippets:** Prevent CVE-2021-25742 / CVE-2022-4886 (Arbitrary configuration injection in `ingress-nginx`). Ensure `--annotation-value-word-blocklist` and `--enable-annotation-validation` are enabled on the controller daemon.
- [ ] **Restrict Controller RBAC:** Never grant the Ingress Controller's ServiceAccount cluster-admin permissions. Restrict access strictly to read secrets, configmaps, services, endpoints, and ingressclasses.
- [ ] **Strict Client Request Body Limits:** Default to 1MB or 10MB (`nginx.ingress.kubernetes.io/proxy-body-size: "10m"`). Uncapped body limits expose the proxy to out-of-memory (OOM) denial-of-service attacks.
- [ ] **Implement Pod NetworkPolicies:** Apply Kubernetes `NetworkPolicy` objects ensuring the Ingress Controller can **only** reach authorized microservice ports, and blocking arbitrary lateral movement across namespaces.

---

# 14. Observability & Monitoring

High-performance SRE operations require comprehensive instrumentation based on the **RED Method** (Rate, Errors, Duration).

```mermaid
flowchart LR
    IC["Ingress Controller Pods"]
    Prom["Prometheus Server"]
    Grafana["Grafana SRE Dashboard"]
    Alerts["Alertmanager (PagerDuty)"]
    Loki["Loki / OpenSearch (Access Logs)"]

    IC -->|Emits /metrics (Port 10254)| Prom
    IC -->|Structured JSON to stdout| Loki
    Prom --> Grafana
    Prom -->|High 5xx Error Rate > 1%| Alerts

    classDef sres fill:#263238,stroke:#455a64,stroke-width:2px,color:#fff;
    class IC,Prom,Grafana,Alerts,Loki sres;
```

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

---

# 15. Troubleshooting & Incident Response Runbook

When an edge incident occurs, SREs must systematically isolate whether the failure resides in DNS, Cloud Load Balancer, Ingress Controller, Service definition, or Backend Pods.

```mermaid
flowchart TD
    Alert["Incident Alert Triggered"] --> Probe["Execute: curl -kv https://host.com/path"]
    
    Probe --> Status{HTTP Status Code?}
    
    Status -->|Connection Timed Out| NetErr["Diagnose: DNS, Cloud LB, Security Groups, Node Firewalls"]
    Status -->|404 Not Found| Err404["Diagnose: Host/Path Mismatch, IngressClass Missing"]
    Status -->|502 Bad Gateway| Err502["Diagnose: Upstream Pod Crashing, Port Mismatch, refused conn"]
    Status -->|503 Service Unavailable| Err503["Diagnose: Empty EndpointSlice, Pods Failing Readiness Probes"]
    Status -->|SSL Handshake Failed| ErrSSL["Diagnose: Secret missing, Expired Cert, Hostname mismatch"]

    classDef root fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef diag fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class Alert root;
    class NetErr,Err404,Err502,Err503,ErrSSL diag;
```

### Troubleshooting Matrix

| Symptom | Root Cause | Diagnosis Command | Immediate Remediation |
| :--- | :--- | :--- | :--- |
| **HTTP 404 Not Found** | Request does not match any configured `host` or `path` rule, or wrong `ingressClassName`. | `kubectl describe ingress <name>`<br>`kubectl logs -n <controller-ns> <pod>` | Verify `spec.rules.host` matches client `Host:` header; check path prefix slashes; verify `spec.ingressClassName`. |
| **HTTP 502 Bad Gateway** | Controller reached worker node or Pod IP, but connection was refused (port closed, app crashed). | `kubectl get endpointslices`<br>`kubectl logs <pod-name>` | Verify `service.port.number` matches target container port; ensure backend process is listening on `0.0.0.0`, not `127.0.0.1`. |
| **HTTP 503 Service Unavailable** | Controller found **zero** healthy endpoints behind the Service. | `kubectl describe svc <svc-name>`<br>`kubectl get pods -l app=<selector>` | Fix failing Pod readiness probes (`readinessProbe`); verify Service `spec.selector` matches Pod `metadata.labels`. |
| **Connection Timeout** | Network packet dropped before reaching Ingress Controller. | `traceroute <ip>`<br>`kubectl get svc -n <controller-ns>` | Check Cloud Load Balancer target group health; review AWS Security Groups / VPC Route Tables. |
| **SSL Handshake Failure** | Client rejected server certificate or SNI mismatch. | `openssl s_client -connect <host>:443 -servername <host>` | Verify Kubernetes TLS secret validity (`cert-manager` status); confirm certificate SAN matches domain. |

---

# 16. Performance & Reliability

Running Ingress at enterprise scale (50,000+ requests/sec) requires tuning Linux kernel parameters, proxy connection pooling, and autoscaling.

```mermaid
flowchart TD
    subgraph HA_Architecture ["High Availability Deployment"]
        PDB["PodDisruptionBudget (minAvailable: 2)"]
        HPA["HorizontalPodAutoscaler (CPU / Conns / RPS)"]
        AntiAffinity["TopologySpreadConstraints (Spread across Availability Zones)"]
        PreStop["Graceful Shutdown (preStop: sleep 10)"]
    end

    classDef ha fill:#1565c0,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class HA_Architecture ha;
```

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

---

# 17. Production Reference Architecture

The diagram below details an enterprise-grade multi-AZ production topology with clear separation between the **Data Plane** (traffic processing) and the **Control Plane** (configuration lifecycle).

```mermaid
flowchart TD
    subgraph InternetTier ["Edge Internet Traffic"]
        User["Public Client Request"] --> CF["Cloudflare / Fastly CDN & WAF"]
        CF --> Route53["Amazon Route53 (Latency-based DNS)"]
        Route53 --> AWS_NLB["AWS Network Load Balancer (Multi-AZ Anycast IP)"]
    end

    subgraph ClusterDataPlane ["Cluster Ingress Tier (Data Plane)"]
        AWS_NLB --> Node1["Worker Node 1 (AZ-a)"]
        AWS_NLB --> Node2["Worker Node 2 (AZ-b)"]
        AWS_NLB --> Node3["Worker Node 3 (AZ-c)"]

        subgraph IC_Pods ["Ingress Controller Daemon Replicas"]
            IC_1["Ingress Pod 1\n(Terminates TLS / L7 Routing)"]
            IC_2["Ingress Pod 2\n(Terminates TLS / L7 Routing)"]
            IC_3["Ingress Pod 3\n(Terminates TLS / L7 Routing)"]
        end

        Node1 --> IC_1
        Node2 --> IC_2
        Node3 --> IC_3
    end

    subgraph InternalWorkloads ["Internal Microservices Tier"]
        IC_1 & IC_2 & IC_3 --> Pod_App1["Catalog App Pods"]
        IC_1 & IC_2 & IC_3 --> Pod_App2["Billing App Pods"]
        IC_1 & IC_2 & IC_3 --> Pod_App3["Auth App Pods"]
    end

    subgraph ClusterControlPlane ["Cluster Control Plane & Platform Services"]
        K8s_API["kube-apiserver"]
        CertMgr["cert-manager (Automates Let's Encrypt / Vault)"]
        Prometheus["Prometheus / Grafana Monitoring"]

        CertMgr -->|Stores TLS Secrets| K8s_API
        K8s_API -.->|Dynamic Reconfiguration| IC_Pods
        Prometheus -.->|Scrapes Metrics| IC_Pods
    end

    classDef internet fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef edge fill:#0d47a1,stroke:#1976d2,stroke-width:2px,color:#fff;
    classDef work fill:#1b5e20,stroke:#388e3c,stroke-width:2px,color:#fff;
    classDef cp fill:#37474f,stroke:#78909c,stroke-width:2px,color:#fff;
    class InternetTier internet;
    class ClusterDataPlane edge;
    class InternalWorkloads work;
    class ClusterControlPlane cp;
```

---

# 18. Kubernetes Ingress vs. Gateway API

The **Gateway API** (`gateway.networking.k8s.io`) is the next-generation Kubernetes standard, designed to address fundamental structural limitations of the legacy Ingress API.

```
+-----------------------------------------------------------------------------------------------------------+
|                                    INGRESS API vs. GATEWAY API COMPARISON                                 |
+----------------------+---------------------------------------+--------------------------------------------+
| DIMENSION            | TRADITIONAL INGRESS API               | MODERN GATEWAY API                         |
+----------------------+---------------------------------------+--------------------------------------------+
| API Group            | `networking.k8s.io/v1`                | `gateway.networking.k8s.io/v1`             |
| Personas / Ownership | Single monolithic file (All-in-one)   | Separated: Infra, Ops, App Developer       |
| Protocols Supported  | HTTP, HTTPS (L7 only)                 | HTTP, HTTPS, gRPC, TCP, UDP, TLS           |
| Advanced Routing     | Custom non-standard annotations       | Core spec (Canary, Headers, Redirects)    |
| Portability          | Vendor lock-in via annotations        | 100% portable across controllers           |
| Multi-Namespace      | Backends must reside in same namespace| Cross-namespace routing via ReferenceGrant|
+----------------------+---------------------------------------+--------------------------------------------+
```

### The Three Personas of Gateway API

```mermaid
flowchart TD
    subgraph InfraRole ["Infrastructure Provider"]
        GC["GatewayClass (e.g., envoy-gateway)"]
    end

    subgraph ClusterOpsRole ["Cluster Platform Operator"]
        GW["Gateway (Edge IP, Ports 80/443, TLS Secrets)"]
    end

    subgraph AppDevRole ["Application Teams (Isolated Namespaces)"]
        R1["HTTPRoute (Team Catalog: /catalog)"]
        R2["HTTPRoute (Team Checkout: /checkout)"]
        R3["GRPCRoute (Team Streaming: /grpc.Service)"]
    end

    GC --> GW
    GW --> R1
    GW --> R2
    GW --> R3

    classDef infra fill:#37474f,stroke:#62727b,stroke-width:2px,color:#fff;
    classDef ops fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    classDef dev fill:#1b5e20,stroke:#43a047,stroke-width:2px,color:#fff;
    class InfraRole infra;
    class ClusterOpsRole ops;
    class AppDevRole dev;
```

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

---

# 19. Common Mistakes & Anti-Patterns

| Anti-Pattern | Operational Consequence | Architectural Mitigation |
| :--- | :--- | :--- |
| **Missing Ingress Controller** | Ingress manifests deploy cleanly with `kubectl`, but no external address is assigned and no ports open. | Ensure an Ingress Controller deployment is active and bound via `IngressClass`. |
| **Cross-Namespace Service Routing** | Ingress attempts to point to a service in another namespace (`backend.service.name: svc.other-ns`), resulting in silent routing failures. | Kubernetes Ingress spec restricts backends to the **same namespace**. Use Gateway API with `ReferenceGrant` for cross-namespace routing. |
| **Port Misalignment** | Ingress specifies `service.port.number: 80`, but the Service exposes `8080`, leading to immediate `502 Bad Gateway` errors. | Match Ingress `backend.service.port` to the `port` declared on the `Service` definition (not container's `targetPort`). |
| **Overuse of Fragile Annotations** | Cluttering Ingress with dozens of vendor-specific regex or Lua injection annotations causes breaks during controller upgrades. | Standardize routing logic or transition to Gateway API for native, portable routing specifications. |
| **Single Replica Controller in Production** | Node drain or controller crash causes an outage for the entire cluster's ingress traffic. | Always run at least 3 replicas of the Ingress Controller with Pod Disruption Budgets (`minAvailable: 2`) and zone anti-affinity. |
| **Unbounded Request Body Sizes** | Missing `proxy-body-size` annotation allows large client uploads to trigger OOM kills on controller pods. | Explicitly enforce global and per-ingress request body size ceilings (e.g., 5MB - 10MB). |

---

# 20. SRE Production Readiness Checklist

Before deploying any Ingress or Ingress Controller into production, verify every criterion below:

```
+----------------------------------------------------------------------------------------------------+
|                                SRE INGRESS PRODUCTION READINESS GATE                               |
+----------------------------------------------------------------------------------------------------+
```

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
