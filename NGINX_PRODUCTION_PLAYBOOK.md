# Operating NGINX as a Production Reverse Proxy with TLS, Rate Limits, and Caching

- **Audience** — Platform Engineers, SREs, Edge Architects, DevOps Engineers, Security Engineers
- **Target Engine** — NGINX Open Source v1.25+ / NGINX Plus (Linux epoll / kqueue)
- **Suggested Confluence location** — Infrastructure Architecture / Platform Engineering / Edge Routing & Proxies

## Executive summary

NGINX is the world's most ubiquitous, high-performance HTTP server, reverse proxy, and Layer 7 load balancer. Designed specifically to solve the **C10K problem** (handling 10,000+ concurrent connections on a single server), NGINX replaces traditional blocking thread-per-connection architectures with an asynchronous, non-blocking, event-driven master-worker model that operates near the theoretical limits of Linux networking.

## 1. Executive Overview

### The C10K Problem & The Fall of Apache MPM Prefork

In early internet architectures (e.g., Apache HTTPD with MPM Prefork), web servers assigned a **dedicated operating system thread or process to every single concurrent client connection**.

At enterprise scale (10,000+ simultaneous connections), this model collapses:

1. **Context-Switching Thrashing:** The Linux kernel spends 80% of its CPU time switching thread registers and memory maps rather than processing HTTP traffic.
2. **RAM Exhaustion:** Every thread allocates its own private call stack (typically 2MB to 8MB). 10,000 idle keepalive connections consume 80 Gigabytes of RAM just sitting idle.
3. **Slowloris Vulnerability:** Attackers open thousands of connections and send 1 byte every 10 seconds, exhausting all worker threads and causing total denial-of-service.

![The C10K Problem & The Fall of Apache MPM Prefork (flow diagram). Shows Legacy Thread-Per-Connection Model (Apache Prefork); Client 1 (Slow Mobile); Thread 1 (Blocked / 8MB RAM Stack); Client 2 (Idle Keepalive).](assets/nginx-enterprise-guide/diagram-01.png)

*Figure 1. The C10K Problem & The Fall of Apache MPM Prefork (flow diagram).*

## 2. Master-Worker & Event Loop Architecture

NGINX runs as a multi-process architecture with strict separation of concerns:

![Master-Worker & Event Loop Architecture (flow diagram). Shows Master Process (Runs as root: PID 101); Reads & Validates nginx.conf; Binds Privileged Ports (80, 443); Spawns & Supervises Worker Processes.](assets/nginx-enterprise-guide/diagram-02.png)

*Figure 2. Master-Worker & Event Loop Architecture (flow diagram).*

### 1. The Master Process

Runs as `root` to bind privileged low ports (`80`, `443`) and read sensitive SSL private keys from disk. It never processes live client requests.

### 2. The Worker Processes

Run as the unprivileged `nginx` user. Each worker is single-threaded and pinned to an individual physical CPU core via CPU affinity (`worker_cpu_affinity auto`).

### 3. The `epoll` Event Loop

Instead of blocking on slow clients, the worker registers thousands of file descriptors with the Linux kernel's `epoll` subsystem. The kernel notifies the worker **only when data is ready to be read or written**, allowing a single process to handle 50,000+ connections concurrently.

## 3. Configuration File Hierarchy & Contexts

An NGINX configuration file is structured into a strict tree of **Contexts** (blocks wrapped in curly braces `{}`):

| CONTEXT | SCOPE | DIRECTIVES ALLOWED |
| --- | --- | --- |
| **`main`** | Global server process | `user`, `worker_processes`, `error_log`, `pid` |
| **`events`** | Connection processing engine | `worker_connections`, `use epoll`, `multi_accept` |
| **`http`** | Web / HTTP Layer 7 engine | `include`, `gzip`, `ssl_ciphers`, `upstream` |
| **`server`** | Virtual Host (FQDN & Port) | `listen`, `server_name`, `ssl_certificate` |
| **`location`** | URI routing rule | `proxy_pass`, `try_files`, `root`, `limit_req` |
| **`upstream`** | Backend pool load balancer | `server`, `least_conn`, `keepalive` |

## 4. Location Matching Precedence Engine

When an HTTP request arrives, NGINX evaluates `location` blocks using a deterministic algorithm.

> [!WARNING]
> **Common Misconception:** Location blocks are **NOT** evaluated in top-to-bottom order! NGINX follows strict priority rules:

![Location Matching Precedence Engine (flow diagram). Shows Incoming URI: /api/v1/checkout; Execute Exact Block (Highest Priority); Execute Preferential Prefix Block (Stops Regex Search!); Execute Regex Block.](assets/nginx-enterprise-guide/diagram-03.png)

*Figure 3. Location Matching Precedence Engine (flow diagram).*

```
+-------------------------------------------------------------------------------------------------------+
|                                    LOCATION PRECEDENCE PRIORITY TABLE                                 |
+----------+-----------------------+------------------------------------+-------------------------------+
| PRIORITY | MODIFIER              | DESCRIPTION                        | EXAMPLE                       |
+----------+-----------------------+------------------------------------+-------------------------------+
| **1st**  | `=`                   | Strict exact string match          | `location = /healthz`         |
| **2nd**  | `^~`                  | Preferential prefix (blocks regex) | `location ^~ /static/`        |
| **3rd**  | `~` and `~*`          | Regex (`~` case-sensitive, `~*` not)| `location ~* \.(jpg|png)$`   |
| **4th**  | *(None)*              | Longest standard prefix match      | `location /api/`              |
+----------+-----------------------+------------------------------------+-------------------------------+
```

## 5. Reverse Proxying & Load Balancing

NGINX terminates client connections and establishes new upstream connections to backend application servers.

![Reverse Proxying & Load Balancing (flow diagram). Shows Untrusted Public Internet; Client HTTPS Request\n(Keepalive: HTTP/2); NGINX Reverse Proxy (Layer 7 Routing & SSL Termination); proxy_pass http://backend_cluster;\n- Terminates TLS\n- Re-writes Host Header\n- Maintains Persistent Upstream Keepalive Pool.](assets/nginx-enterprise-guide/diagram-04.png)

*Figure 4. Reverse Proxying & Load Balancing (flow diagram).*

### The Trailing Slash `proxy_pass` Pitfall

The presence or absence of a trailing slash in `proxy_pass` completely alters URI rewriting behavior:

```nginx
# CASE 1: With Trailing Slash (REPLACES matched URI segment)
location /api/ {
    proxy_pass http://backend:8080/;
}
# Request: /api/v1/users ---> Proxied to Upstream as: /v1/users

# CASE 2: Without Trailing Slash (APPENDS full original URI)
location /api/ {
    proxy_pass http://backend:8080;
}
# Request: /api/v1/users ---> Proxied to Upstream as: /api/v1/users
```

## 6. Header Mutation & WebSocket Upgrades

When proxying traffic, NGINX strips the client's original host and IP by default. You must explicitly pass them forward:

```nginx
# Standard Production Reverse Proxy Header Pass
proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;

# WebSocket Protocol Upgrade Configuration
proxy_http_version 1.1;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
```

## 7. Modern TLS 1.3 & Session Caching

Enforce modern cryptographic security while minimizing CPU overhead:

```nginx
# SSL/TLS Hardening
ssl_protocols TLSv1.2 TLSv1.3;
ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384;
ssl_prefer_server_ciphers off;

# Performance: SSL Session Caching & Resumption (Bypasses repeated TLS handshakes)
ssl_session_cache shared:SSL:20m;    # 20MB cache holds ~80,000 sessions
ssl_session_timeout 1d;
ssl_session_tickets off;             # Disabling tickets preserves Forward Secrecy

# OCSP Stapling (Speeds up client browser SSL verification)
ssl_stapling on;
ssl_stapling_verify on;
resolver 1.1.1.1 8.8.8.8 valid=300s;
```

## 8. Rate Limiting & Leaky Bucket Engine

NGINX implements rate limiting using the **Leaky Bucket Algorithm**:

![Rate Limiting & Leaky Bucket Engine (flow diagram). Shows Incoming Client Requests; Leaky Bucket Buffer (capacity: burst=10); Allowed to Application; HTTP 429 Too Many Requests.](assets/nginx-enterprise-guide/diagram-05.png)

*Figure 5. Rate Limiting & Leaky Bucket Engine (flow diagram).*

```nginx
# Define 10MB in-memory zone tracking client IPs at 10 requests/second
limit_req_zone $binary_remote_addr zone=api_limit:10m rate=10r/s;

server {
    location /api/ {
        # Allow bursts of up to 20 requests without delay; reject overflow with 429
        limit_req zone=api_limit burst=20 nodelay;
        limit_req_status 429;
        proxy_pass http://backend;
    }
}
```

## 9. Complete Production Hardened NGINX Manifest

Below is an enterprise-grade `/etc/nginx/nginx.conf` designed for high throughput, security, microcaching, and structured observability.

```nginx
user nginx;
worker_processes auto;
worker_cpu_affinity auto;
worker_rlimit_nofile 65535;
pid /var/run/nginx.pid;

events {
    worker_connections 8192;
    use epoll;
    multi_accept on;
}

http {
    include /etc/nginx/mime.types;
    default_type application/octet-stream;

    # 1. Performance: Linux Zero-Copy Networking
    sendfile on;
    tcp_nopush on;
    tcp_nodelay on;
    keepalive_timeout 65;
    types_hash_max_size 2048;
    server_tokens off; # Hides NGINX version string

    # 2. Structured JSON Logging for ELK / Loki / Datadog
    log_format json_analytics escape=json '{'
        '"time_local": "$time_iso8601",'
        '"client_ip": "$remote_addr",'
        '"remote_user": "$remote_user",'
        '"request": "$request",'
        '"status": $status,'
        '"body_bytes_sent": $body_bytes_sent,'
        '"request_time": $request_time,'
        '"upstream_response_time": "$upstream_response_time",'
        '"upstream_addr": "$upstream_addr",'
        '"http_referrer": "$http_referer",'
        '"http_user_agent": "$http_user_agent"'
    '}';

    access_log /var/log/nginx/access_json.log json_analytics buffer=32k flush=5s;
    error_log /var/log/nginx/error.log warn;

    # 3. Gzip Compression
    gzip on;
    gzip_vary on;
    gzip_proxied any;
    gzip_comp_level 5;
    gzip_types text/plain text/css application/json application/javascript text/xml application/xml;

    # 4. Upstream Pool with Persistent Keepalive Sockets
    upstream backend_pool {
        least_conn;
        server 10.0.10.11:8080 max_fails=3 fail_timeout=10s;
        server 10.0.10.12:8080 max_fails=3 fail_timeout=10s;
        keepalive 64; # Reuses persistent TCP connections to backends!
    }

    # 5. Security Headers Map
    map $scheme $hsts_header {
        https   "max-age=31536000; includeSubDomains; preload";
    }

    server {
        listen 80;
        listen [::]:80;
        server_name api.company.com;
        return 301 https://$host$request_uri;
    }

    server {
        listen 443 ssl http2;
        listen [::]:443 ssl http2;
        server_name api.company.com;

        ssl_certificate /etc/nginx/ssl/live/api.company.com/fullchain.pem;
        ssl_certificate_key /etc/nginx/ssl/live/api.company.com/privkey.pem;
        ssl_protocols TLSv1.2 TLSv1.3;
        ssl_ciphers HIGH:!aNULL:!MD5;

        # Enterprise Security Headers
        add_header Strict-Transport-Security $hsts_header always;
        add_header X-Frame-Options "DENY" always;
        add_header X-Content-Type-Options "nosniff" always;
        add_header X-XSS-Protection "1; mode=block" always;

        location / {
            proxy_pass http://backend_pool;
            proxy_http_version 1.1;
            proxy_set_header Connection ""; # Required for upstream keepalives!
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $scheme;

            proxy_connect_timeout 5s;
            proxy_read_timeout 30s;
            proxy_send_timeout 30s;
        }

        # Internal Health Check Endpoint
        location = /healthz {
            access_log off;
            default_type text/plain;
            return 200 "OK\n";
        }
    }
}
```

## 10. Hands-On Implementation Lab

Test NGINX reverse proxying, load balancing, and rate limiting locally using Docker Compose.

### Step 1: Docker Compose Lab (`docker-compose.yml`)
```yaml
version: '3.8'

services:
  nginx-edge:
    image: nginx:1.25-alpine
    ports:
      - "8080:80"
    volumes:
      - ./nginx.conf:/etc/nginx/nginx.conf:ro
    depends_on:
      - app-01
      - app-02

  app-01:
    image: hashicorp/http-echo:0.2.3
    command: ["-text=BACKEND REPLICA 01"]

  app-02:
    image: hashicorp/http-echo:0.2.3
    command: ["-text=BACKEND REPLICA 02"]
```

### Step 2: Lab Configuration (`nginx.conf`)
```nginx
events { worker_connections 1024; }

http {
    upstream echo_servers {
        server app-01:5678;
        server app-02:5678;
    }

    limit_req_zone $binary_remote_addr zone=test_limit:10m rate=2r/s;

    server {
        listen 80;

        location / {
            limit_req zone=test_limit burst=3 nodelay;
            limit_req_status 429;
            proxy_pass http://echo_servers;
        }
    }
}
```

### Step 3: Launch and Test Traffic Distribution & Rate Limiting
```bash
# 1. Start the stack
docker compose up -d

# 2. Test round-robin load balancing
curl http://localhost:8080/ # Returns: BACKEND REPLICA 01
curl http://localhost:8080/ # Returns: BACKEND REPLICA 02

# 3. Test Rate Limiting overflow (Spam 10 requests)
for i in {1..10}; do curl -s -o /dev/null -w "%{http_code}\n" http://localhost:8080/; done
# Output shows 200 OK followed by HTTP 429 Too Many Requests!
```

### Step 4: Cleanup
```bash
docker compose down
```

## 11. Edge Caching & Microcaching

Save 90%+ of backend compute resources by caching API responses for just 1–5 seconds (**Microcaching**):

```nginx
proxy_cache_path /var/cache/nginx levels=1:2 keys_zone=api_cache:10m max_size=1g inactive=60m use_temp_path=off;

server {
    location /api/catalog {
        proxy_cache api_cache;
        proxy_cache_valid 200 302 5s;       # Microcache for 5 seconds
        proxy_cache_use_stale error timeout updating http_500 http_502;
        proxy_cache_lock on;                # Thundering herd protection!
        add_header X-Cache-Status $upstream_cache_status;

        proxy_pass http://backend_pool;
    }
}
```

## 12. Security Headers & Host Hardening

Protect against clickjacking, MIME sniffing, and cross-site scripting:

```nginx
# Hide NGINX identity
server_tokens off;

# Prevent clickjacking attacks inside iframes
add_header X-Frame-Options "DENY" always;

# Prevent browser from guessing MIME types
add_header X-Content-Type-Options "nosniff" always;

# Content Security Policy (CSP) baseline
add_header Content-Security-Policy "default-src 'self' https: data: 'unsafe-inline'" always;
```

## 13. High-Throughput Performance Tuning

| DIRECTIVE | RECOMMENDED VALUE | PERFORMANCE IMPACT |
| --- | --- | --- |
| `sendfile` | `on` | Zero-copy DMA transfer from disk direct to socket buffer. |
| `tcp_nopush` | `on` | Sends HTTP response headers and body in a single full packet. |
| `tcp_nodelay` | `on` | Disables Nagle's algorithm for low-latency small packets. |
| `worker_rlimit_nofile` | `65535` | Increases file descriptor limits for worker processes. |
| `keepalive` | `64` (in upstream) | Reuses persistent TCP sockets to backends (No 3-way handshake) |

## 14. Observability, JSON Logs & Metrics

### Upstream Response Time vs. Request Time

- `$request_time`: Total time from the moment the first client byte was read until the last byte was acknowledged. (Includes client network latency).
- `$upstream_response_time`: Exact time spent waiting for the backend application server to respond.

```bash
# SRE Pro-Tip: Find the slowest backend responses in the last 1,000 requests
tail -n 1000 /var/log/nginx/access_json.log | jq -r '[.upstream_response_time, .request] | @tsv' | sort -rn | head -n 10
```

## 15. Troubleshooting & Incident Response Runbook

![Troubleshooting & Incident Response Runbook (flow diagram). Shows HTTP Error Returned to Client; Backend connection refused\nFix: Backend crashed or not listening on port; Backend took too long\nFix: Check database locks, increase proxy_read_timeout; Upload body exceeded cap\nFix: Increase client_max_body_size (default: 1M).](assets/nginx-enterprise-guide/diagram-06.png)

*Figure 6. Troubleshooting & Incident Response Runbook (flow diagram).*

## 16. Dynamic DNS Resolution in Upstreams

When proxying to cloud load balancers (AWS ALBs) or Kubernetes services where IPs change dynamically, standard NGINX caches the DNS IP **at startup**, causing `502 Bad Gateway` errors when the cloud balancer rotates IPs!

### The SRE Solution: Dynamic DNS Resolution via Variables
```nginx
server {
    resolver 10.0.0.2 valid=10s; # Query internal VPC DNS every 10 seconds

    location / {
        # Using a variable forces NGINX to re-resolve DNS dynamically!
        set $upstream_endpoint "http://internal-alb.us-east-1.elb.amazonaws.com";
        proxy_pass $upstream_endpoint;
    }
}
```

## 17. NGINX as an API Gateway

Validate authentication tokens before traffic ever touches backend microservices:

```nginx
location /api/orders/ {
    # Forward request to internal auth service first
    auth_request /internal/auth/validate;
    
    proxy_pass http://orders_service;
}

location = /internal/auth/validate {
    internal;
    proxy_pass http://auth_service/validate_jwt;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
}
```

## 18. Architectural Comparison: NGINX vs. HAProxy vs. Envoy

| ATTRIBUTE | NGINX | HAPROXY | ENVOY PROXY |
| --- | --- | --- | --- |
| Best Use Case | Static Web + Reverse Proxy | Raw TCP / L4/L7 Concurrency | Service Mesh & K8s |
| Memory Efficiency | **Extremely High** | **Extremely High** | Moderate |
| Dynamic Config | Reload (`SIGHUP`) or Plus | Runtime Socket / Dynamic | **xDS gRPC APIs** |
| Ecosystem & Docs | **Largest on Earth** | Mature | CNCF Standard |
| HTTP/3 & QUIC | Supported (Modern v1.25+) | Supported | Fully Native |

## 19. Common Mistakes & Anti-Patterns

| Anti-Pattern | Operational Risk | Architectural Fix |
| :--- | :--- | :--- |
| **`if` is Evil inside Location** | Triggers silent memory corruption or unexpected 404s. | Use `map` blocks or separate location directives. |
| **Missing Upstream Keepalives** | Opens a brand-new TCP handshake for every single request. | Define `keepalive 64;` in `upstream` and `proxy_http_version 1.1`. |
| **Unbounded Upload Limits** | Large client requests crash backends or trigger 413s. | Explicitly configure `client_max_body_size 10M;`. |
| **Static DNS Caching on Cloud ALBs** | Requests fail with 502 when cloud load balancer IPs rotate. | Use `resolver` and pass upstreams via variables. |

## 20. SRE Production Readiness Checklist

Before signing off on any production NGINX edge deployment:

### 1. Concurrency & Performance

- [ ] `worker_processes auto;` and `worker_cpu_affinity auto;` are configured.
- [ ] `worker_connections` set to ≥ 4096 and `worker_rlimit_nofile` set to ≥ 65535.
- [ ] `sendfile`, `tcp_nopush`, and `tcp_nodelay` are enabled.
- [ ] Upstream blocks configure persistent `keepalive` sockets.

### 2. Cryptographic Security & Hardening

- [ ] `server_tokens off;` hides NGINX version string.
- [ ] TLS 1.0 and 1.1 are disabled; TLS 1.2 and 1.3 enforced.
- [ ] HSTS, X-Frame-Options, and X-Content-Type-Options headers are active.
- [ ] Rate limiting zones (`limit_req_zone`) protect sensitive API endpoints.

### 3. Observability & Logging

- [ ] Access logs format structured JSON including `$request_time` and `$upstream_response_time`.
- [ ] Log rotation (`logrotate`) is active with compression enabled.
- [ ] Healthcheck endpoint (`/healthz`) is defined with access logging disabled.
