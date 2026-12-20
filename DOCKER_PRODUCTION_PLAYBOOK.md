# Docker in Production with Smaller Images, Resource Limits, and Container Security

- **Audience** — Platform Engineers, SREs, Systems Engineers, DevOps Architects, Software Engineers
- **Target Engine** — Docker Engine v25+ / containerd v1.7+ / BuildKit v0.12+ (OCI Compliant)
- **Suggested Confluence location** — Infrastructure Architecture / Platform Engineering / Container Systems

## Executive summary

Docker revolutionized modern computing by packaging applications and their runtime dependencies into lightweight, immutable, and portable Open Container Initiative (OCI) images. Unlike traditional hardware virtualization (Hypervisors/VMs), containers are not virtual machines; they are standard Linux processes isolated via native kernel primitives (**Namespaces** and **cgroups**) and layered over a Copy-on-Write (CoW) **Overlay2** union filesystem.

## 1. Executive Overview

### The "Works on My Machine" Dilemma

Before containers, software delivery was plagued by runtime drift:

1. **Dependency Hell:** Developer laptops ran Python 3.11 with OpenSSL 3.0, staging ran Python 3.9 on Debian, and production ran Python 3.8 on RHEL with conflicting shared object (`.so`) libraries.
2. **Virtual Machine Hypervisor Overhead:** Virtual machines (VMware, KVM) require running a full guest operating system, virtualized hardware BIOS, virtual memory tables, and duplicate kernels. A simple 15MB Go binary required a 2GB virtual machine image and took 60 seconds to boot.
3. **Environment Contamination:** Installing dependencies globally on host servers caused library collisions between co-located applications.

![The Works on My Machine Dilemma (flow diagram). Shows Traditional Virtual Machine (Hypervisor Overhead); App A; Guest OS (Full Kernel + 2GB RAM); App B.](assets/docker-enterprise-guide/diagram-01.png)

*Figure 1. The Works on My Machine Dilemma (flow diagram).*

### Core Problems Solved by Docker

- **Immutable Packaging:** Bundles application code, system binaries, runtime libraries, and configurations into a single cryptographic hash.
- **Sub-Second Process Startup:** Containers share the host kernel, booting in milliseconds with zero guest OS overhead.
- **Standardized OCI Format:** A container image built on macOS (x86/ARM) runs identically on AWS Graviton, Kubernetes, or bare-metal Linux.

## 2. Linux Kernel Primitives: What Is a Container?

> [!IMPORTANT]
> **The SRE Reality:** There is no such physical object as a "container" inside the Linux kernel. A container is simply a standard Linux process wrapped in **Namespaces** (for isolation) and throttled by **Control Groups (cgroups)** (for resource caps).

![Linux Kernel Primitives What Is a Container (flow diagram). Shows Linux Kernel Isolation Boundaries; Linux Namespaces (What the Process CAN SEE); PID Namespace (Process Isolation: Container sees itself as PID 1); NET Namespace (Dedicated Virtual Interfaces, Routing Tables, IP).](assets/docker-enterprise-guide/diagram-02.png)

*Figure 2. Linux Kernel Primitives What Is a Container (flow diagram).*

## 3. Docker Engine Architecture Deep Dive

The Docker Engine is not a monolithic program. It is split into modular components adhering to OCI standards:

![Docker Engine Architecture Deep Dive (flow diagram). Shows 1. Docker CLI Client (docker run / docker build); 2. dockerd (Docker Daemon)\n(Image management, volumes, networks, API routing); Container Runtime Stack; 3. containerd Daemon (CNCF Graduate)\n(Supervises container lifecycle, pulls images).](assets/docker-enterprise-guide/diagram-03.png)

*Figure 3. Docker Engine Architecture Deep Dive (flow diagram).*

### The Role of `containerd-shim`

Why doesn't `dockerd` manage container processes directly?

- If `dockerd` crashes or undergoes an upgrade, **running containers do not terminate!**
- The lightweight `containerd-shim` remains running as the parent process, holding standard input/output streams open until the daemon recovers.

## 4. Storage Drivers & Overlay2 Union Filesystem

Docker images are composed of immutable, read-only layers stacked on top of each other using the **Overlay2** union filesystem.

![Storage Drivers & Overlay2 Union Filesystem (flow diagram). Shows Overlay2 Layer Hierarchy on Disk; Top: Container Layer (Read-Write)\n(Deletes & modifications stored here via Copy-on-Write); Layer 3: Read-Only (COPY ./app /app); Layer 2: Read-Only (RUN npm install --production).](assets/docker-enterprise-guide/diagram-04.png)

*Figure 4. Storage Drivers & Overlay2 Union Filesystem (flow diagram).*

### Copy-on-Write (CoW) Mechanics

- When a container reads a file, it reads directly from the underlying read-only image layer.
- When a container modifies an existing file, Overlay2 copies the file **up** into the top writable container layer before applying changes.
- Multiple running containers instantiated from the same image **share identical read-only layers in memory**, dramatically reducing RAM consumption.

## 5. Multi-Stage Builds & Distroless Images

The single biggest operational anti-pattern in container engineering is shipping compilers, package managers, and development headers to production.

| BASE IMAGE | COMPRESSED SIZE | KNOWN CVEs (AVG) | SUITABILITY |
| --- | --- | --- | --- |
| `ubuntu:22.04` | ~78 MB | 15 - 30 | Heavy legacy tools; unsuitable for apps |
| `alpine:3.19` | ~7 MB | 0 - 2 | General lightweight applications |
| `gcr.io/distroless` | **~2 MB - 20 MB** | **0** | **Enterprise Gold Standard (No Shell!)** |
| `scratch` | **0 MB** | **0** | Statically compiled Go / Rust binaries |

### The Multi-Stage Paradigm

Split compilation from runtime execution:

```dockerfile
# STAGE 1: Compilation Environment (Heavy: Compiler, Git, SDK)
FROM golang:1.22-alpine AS builder
WORKDIR /build
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-w -s" -o /build/api-server .

# STAGE 2: Production Distroless Runtime (Ultra-Minimal: Zero Shell, Zero Package Manager)
FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /app
COPY --from=builder /build/api-server /app/api-server
USER nonroot:nonroot
EXPOSE 8080
ENTRYPOINT ["/app/api-server"]
```
*Result: Shrinks container image size from 850 MB to 18 MB, eliminates 100% of package-manager vulnerabilities, and removes bash/sh so attackers cannot spawn interactive shells.*

## 6. Container Networking & Embedded DNS

Docker provides four built-in network drivers:

| DRIVER | ISOLATION MECHANISM | PRIMARY USE CASE |
| --- | --- | --- |
| **bridge** (Default) | Virtual Linux bridge (`docker0` / user-defined) | Standard microservices communicating on one host |
| **host** | Bypasses network namespaces uses host network directly | Maximum throughput; ultra-low latency; binds ports directly to node interfaces |
| **none** | Disables all networking | Air-gapped batch jobs; security isolation |
| **overlay** | VXLAN tunnels across hosts | Docker Swarm multi-host clusters |

![Container Networking & Embedded DNS (flow diagram). Shows Host Network Stack (eth0: 192.168.1.50); User-Defined Bridge Network (172.20.0.0/16); Embedded DNS Resolver (127.0.0.11); vethA.](assets/docker-enterprise-guide/diagram-05.png)

*Figure 5. Container Networking & Embedded DNS (flow diagram).*

> [!TIP]
> **Production DNS Rule:** The default legacy `bridge` network does **not** support automatic container name DNS resolution. Always create a **User-Defined Bridge Network** (`docker network create custom-net`) to unlock the embedded DNS server (`127.0.0.11`).

## 7. Persistent Data & Volume Mechanics

Container filesystems are ephemeral. When a container is deleted, its top writable layer is wiped permanently.

| MECHANISM | HOST STORAGE LOCATION | PRIMARY USE CASE |
| --- | --- | --- |
| **Named Volume** | Managed by Docker engine | Production databases (PostgreSQL, Redis); |
| *(Recommended)* | `/var/lib/docker/volumes/` | automated lifecycle; independent of host OS layout |
| **Bind Mount** | Explicit arbitrary host path (e.g. `/home/user/data`) | Local developer source code mounting (`-v $PWD:/app`) Host system configuration injection |
| **tmpfs Mount** | Stored purely in host RAM (Never written to disk) | High-speed transient data; sensitive secrets that must never persist on SSDs |

## 8. Docker Compose for Microservices

Docker Compose defines and executes multi-container environments declaratively in YAML.

### Production `docker-compose.yml`
```yaml
version: '3.8'

services:
  web-api:
    build:
      context: .
      dockerfile: Dockerfile
    image: company/payment-api:v2.0
    ports:
      - "8080:8080"
    environment:
      - DATABASE_URL=postgres://app_user:secret@db:5432/payments
    depends_on:
      db:
        condition: service_healthy    # Waits for DB healthcheck, NOT just container startup!
    networks:
      - internal-net
    restart: unless-stopped

  db:
    image: postgres:16-alpine
    environment:
      - POSTGRES_DB=payments
      - POSTGRES_USER=app_user
      - POSTGRES_PASSWORD=secret
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U app_user -d payments"]
      interval: 5s
      timeout: 3s
      retries: 5
    networks:
      - internal-net
    restart: unless-stopped

networks:
  internal-net:
    driver: bridge

volumes:
  pgdata:
```

## 9. Complete Production Multi-Stage Dockerfile

Below is a production-hardened Node.js Dockerfile adhering to least privilege, dumb-init PID 1 reaping, layer caching, and health checks.

```dockerfile
# -----------------------------------------------------------------------------
# STAGE 1: Build Dependencies
# -----------------------------------------------------------------------------
FROM node:20-alpine AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --only=production && cp -R node_modules /prod_node_modules
RUN npm ci

# -----------------------------------------------------------------------------
# STAGE 2: Code Compilation
# -----------------------------------------------------------------------------
FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
RUN npm run build

# -----------------------------------------------------------------------------
# STAGE 3: Production Hardened Runtime
# -----------------------------------------------------------------------------
FROM node:20-alpine AS runner
WORKDIR /app

# 1. Install dumb-init for proper signal handling (SIGTERM) and zombie process reaping
RUN apk add --no-cache dumb-init

# 2. Run as non-root user (node user has UID 1000 in alpine)
USER node:node

# 3. Copy only necessary artifacts
COPY --chown=node:node --from=dependencies /prod_node_modules ./node_modules
COPY --chown=node:node --from=builder /app/dist ./dist
COPY --chown=node:node package.json ./

ENV NODE_ENV=production
EXPOSE 3000

# 4. Embedded Healthcheck
HEALTHCHECK --interval=15s --timeout=3s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/healthz || exit 1

ENTRYPOINT ["/usr/bin/dumb-init", "--"]
CMD ["node", "dist/server.js"]
```

## 10. Hands-On Implementation Lab

Test layer inspection, Copy-on-Write storage, and cgroup memory limits locally.

### Step 1: Inspect Layer Architecture
```bash
# Pull image and inspect physical layers
docker pull alpine:3.19
docker image inspect alpine:3.19 --format '{{json .RootFS.Layers}}'

# View history and layer sizes
docker history alpine:3.19
```

### Step 2: Test Copy-on-Write (CoW) Mechanics
```bash
# Launch container and create a file
docker run -d --name lab-cow alpine:3.19 sleep 1000
docker exec lab-cow touch /created_in_container.txt

# Inspect the exact files changed in the writable layer!
docker diff lab-cow
# Output: A /created_in_container.txt (A = Added)
```

### Step 3: Test Linux cgroup Memory Enforcement
```bash
# Launch container with a strict 30MB memory limit
docker run -m 30m --name oom-lab alpine:3.19 sh -c "python3 -c 'a = [1] * 10000000'"

# Inspect container exit status
docker inspect oom-lab --format '{{.State.OOMKilled}}'
# Returns: true (Kernel cgroup OOM killer terminated process!)
```

### Step 4: Cleanup
```bash
docker rm -f lab-cow oom-lab
```

## 11. Security Hardening & Rootless Containers

![Security Hardening & Rootless Containers (flow diagram). Shows Docker Production Security Posture; 1. USER nonroot (Never run container as root UID 0); 2. --cap-drop=ALL (Drop all Linux kernel capabilities); 3. --read-only (Immutable root filesystem mount).](assets/docker-enterprise-guide/diagram-06.png)

*Figure 6. Security Hardening & Rootless Containers (flow diagram).*

### Production Security Flags
```bash
docker run -d \
  --name secure-app \
  --user 10001:10001 \
  --cap-drop=ALL \
  --cap-add=NET_BIND_SERVICE \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=50m \
  --security-opt=no-new-privileges \
  my-app:v1.0
```

## 12. Supply Chain Security, SBOMs & Vulnerability Scanning

Before shipping any container image to production, scan it for CVE vulnerabilities and generate a **Software Bill of Materials (SBOM)**:

```bash
# 1. Scan image for critical security vulnerabilities using Trivy
trivy image --severity HIGH,CRITICAL --exit-code 1 my-registry.com/app:v1.0

# 2. Generate an SBOM in SPDX format using Docker Scout or Syft
syft my-registry.com/app:v1.0 -o spdx-json=sbom.json
```

## 13. Image Registries & Multi-Architecture Builds (Buildx)

With the rise of ARM64 processors (Apple Silicon, AWS Graviton), shipping x86-only images causes runtime emulation penalties.

### Building Multi-Arch Images via Docker Buildx
```bash
# Create and bootstrap a multi-architecture builder instance
docker buildx create --name enterprise-builder --use
docker buildx inspect --bootstrap

# Compile and publish simultaneous AMD64 and ARM64 images
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  -t my-registry.com/app:v1.0 \
  --push .
```

## 14. Logging Drivers & Daemon Telemetry

Default `json-file` logging writes endlessly to disk until servers run out of space.

### Enforce Global Log Rotation (`/etc/docker/daemon.json`)
```json
{
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "20m",
    "max-file": "5"
  },
  "metrics-addr": "0.0.0.0:9323",
  "experimental": true
}
```
*Guarantees container logs never consume more than 100 MB per container, and exposes internal Prometheus metrics on port 9323.*

## 15. Modern BuildKit & High-Speed Cache Mounts

Enable Docker **BuildKit** for concurrent layer execution and persistent package cache mounts:

```dockerfile
# syntax=docker/dockerfile:1.4
FROM golang:1.22-alpine AS builder
WORKDIR /app

# Cache Go module downloads across independent builds!
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    go build -o /app/server .
```
*Reduces repeat build times by 90% by sharing package caches between runs.*

## 16. Troubleshooting & Incident Response Runbook

![Troubleshooting & Incident Response Runbook (flow diagram). Shows Container Fails to Run; Exit Code 0 Immediately; Fix: Process ran in background; CMD must run in foreground; Exit Code 137 (128 + 9).](assets/docker-enterprise-guide/diagram-07.png)

*Figure 7. Troubleshooting & Incident Response Runbook (flow diagram).*

## 17. Resource Sizing & Memory Limits

```bash
# Production Container Resource Constraints
docker run -d \
  --name worker \
  --cpus="1.5" \
  --memory="512m" \
  --memory-reservation="256m" \
  --pids-limit=100 \
  my-worker:latest
```

- `--memory="512m"`: Hard memory limit. Exceeding this triggers the kernel OOM killer.
- `--pids-limit=100`: Blocks fork-bomb attacks from exhausting host OS process IDs.

## 18. Architectural Comparison: Docker vs. Podman

| ATTRIBUTE | DOCKER | PODMAN (Pod Manager) |
| --- | --- | --- |
| Architecture | Client-Server (Heavy daemon) | **Daemonless** (Direct fork/exec via runc) |
| Root Requirement | Daemon runs as root default | **Rootless by design** (Standard unprivileged user) |
| Systemd Integration | Complex | Native (`podman generate systemd`) |
| Kubernetes Pods | Single containers only | Native pod grouping (`podman pod create`) |
| Developer Ergonomics | Ubiquitous; single standard | Drop-in alias (`alias docker=podman`) |

## 19. Common Mistakes & Anti-Patterns

| Anti-Pattern | Operational Risk | Architectural Fix |
| :--- | :--- | :--- |
| **Running as Root User (UID 0)** | Container escape vulnerabilities compromise the physical host. | Always declare `USER nonroot` in the Dockerfile. |
| **Missing `.dockerignore`** | Uploads giant `.git` folders and local secrets into build contexts. | Maintain a strict `.dockerignore` file. |
| **Using `latest` Tags** | Non-deterministic builds; breaks reproducibility across environments. | Pin immutable semantic tags (`v2.4.1`) or git commit SHAs. |
| **Hardcoding Secrets in Images** | API keys permanently baked into image layers. | Pass secrets at runtime via environment variables or secret vaults. |

## 20. SRE Production Readiness Checklist

Before approving any container image or host for production deployment:

### 1. Image Hygiene & Optimization

- [ ] Dockerfile uses multi-stage builds; build tools and compilers are excluded from final stage.
- [ ] Base image is minimal (`distroless`, `alpine`, or `scratch`).
- [ ] `.dockerignore` is present, excluding `.git`, `node_modules`, and local secrets.
- [ ] Image vulnerability scan (`trivy`) passes with zero CRITICAL findings.

### 2. Security & Process Isolation

- [ ] Container runs as an explicit non-root user (`USER 10001`).
- [ ] Sensitive capabilities are dropped (`--cap-drop=ALL`).
- [ ] Dumb-init or Tini is configured as PID 1 to handle signal forwarding and zombie reaping.

### 3. Reliability & Host Safeguards

- [ ] Healthcheck (`HEALTHCHECK`) is defined and verified passing.
- [ ] Hard memory limits (`--memory`) and CPU quotas are enforced.
- [ ] Host `/etc/docker/daemon.json` configures automated log rotation (`max-size: 20m`).
