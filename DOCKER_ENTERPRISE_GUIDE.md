# Docker — Container Architecture, Linux Kernel Primitives, Multi-Stage Builds, Security Hardening & Enterprise Operations

> **Document Metadata**
> - **Author:** Principal Site Reliability Engineer (SRE) & Systems Infrastructure Architect
> - **Target Audience:** Platform Engineers, SREs, Systems Engineers, DevOps Architects, Software Engineers
> - **Status:** Approved / Enterprise Production Standard
> - **Target Engine:** Docker Engine v25+ / containerd v1.7+ / BuildKit v0.12+ (OCI Compliant)
> - **Confluence Space:** Infrastructure Architecture / Platform Engineering / Container Systems

---

## Executive Summary & Document Map

Docker revolutionized modern computing by packaging applications and their runtime dependencies into lightweight, immutable, and portable Open Container Initiative (OCI) images. Unlike traditional hardware virtualization (Hypervisors/VMs), containers are not virtual machines; they are standard Linux processes isolated via native kernel primitives (**Namespaces** and **cgroups**) and layered over a Copy-on-Write (CoW) **Overlay2** union filesystem.

```
       +---------------------------------------------------------------------------------+
       |                                   DOCUMENT MAP                                  |
       +---------------------------------------------------------------------------------+
       | 1. Executive Overview & Problem        | 11. Security Hardening & Rootless Mode |
       | 2. Linux Kernel Primitives (Namespaces)| 12. Supply Chain Security & Trivy      |
       | 3. Docker Engine Internals (containerd)| 13. Image Registries & Multi-Arch (x86)|
       | 4. Storage Drivers & Overlay2 Union FS | 14. Logging Drivers & Daemon Telemetry |
       | 5. Multi-Stage Builds & Distroless     | 15. Docker BuildKit & Cache Mounts     |
       | 6. Container Networking & Embedded DNS | 16. Troubleshooting & Incident Runbook |
       | 7. Persistent Data & Volume Mechanics  | 17. Resource Sizing & Memory Limits    |
       | 8. Docker Compose for Microservices    | 18. Comparison: Docker vs. Podman      |
       | 9. Complete Production Dockerfile YAML | 19. Common Mistakes & Anti-Patterns    |
       | 10. Hands-On Implementation Lab        | 20. SRE Production Readiness Checklist |
       +---------------------------------------------------------------------------------+
```

---

# 1. Executive Overview

### The "Works on My Machine" Dilemma
Before containers, software delivery was plagued by runtime drift:
1. **Dependency Hell:** Developer laptops ran Python 3.11 with OpenSSL 3.0, staging ran Python 3.9 on Debian, and production ran Python 3.8 on RHEL with conflicting shared object (`.so`) libraries.
2. **Virtual Machine Hypervisor Overhead:** Virtual machines (VMware, KVM) require running a full guest operating system, virtualized hardware BIOS, virtual memory tables, and duplicate kernels. A simple 15MB Go binary required a 2GB virtual machine image and took 60 seconds to boot.
3. **Environment Contamination:** Installing dependencies globally on host servers caused library collisions between co-located applications.

```mermaid
flowchart TD
    subgraph VirtualMachines ["Traditional Virtual Machine (Hypervisor Overhead)"]
        AppA["App A"] --> GuestA["Guest OS (Full Kernel + 2GB RAM)"]
        AppB["App B"] --> GuestB["Guest OS (Full Kernel + 2GB RAM)"]
        GuestA & GuestB --> Hypervisor["Hypervisor (Type 1 / Type 2)"]
        Hypervisor --> HostKernelVM["Host OS & Hardware"]
    end

    subgraph Containers ["Docker Container Architecture (Shared Host Kernel)"]
        ContA["Container A (App A + Libs)"]
        ContB["Container B (App B + Libs)"]
        ContA & ContB --> DockerEngine["Container Runtime (containerd / runc)"]
        DockerEngine --> Kernel["Shared Host Linux Kernel (Namespaces + cgroups v2)"]
        Kernel --> Hardware["Physical Hardware (Bare Metal / Cloud VM)"]
    end

    classDef vm fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef cont fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class VirtualMachines vm;
    class Containers cont;
```

### Core Problems Solved by Docker
- **Immutable Packaging:** Bundles application code, system binaries, runtime libraries, and configurations into a single cryptographic hash.
- **Sub-Second Process Startup:** Containers share the host kernel, booting in milliseconds with zero guest OS overhead.
- **Standardized OCI Format:** A container image built on macOS (x86/ARM) runs identically on AWS Graviton, Kubernetes, or bare-metal Linux.

---

# 2. Linux Kernel Primitives: What Is a Container?

> [!IMPORTANT]
> **The SRE Reality:** There is no such physical object as a "container" inside the Linux kernel. A container is simply a standard Linux process wrapped in **Namespaces** (for isolation) and throttled by **Control Groups (cgroups)** (for resource caps).

```mermaid
flowchart TD
    subgraph KernelPrimitives ["Linux Kernel Isolation Boundaries"]
        subgraph Namespaces ["Linux Namespaces (What the Process CAN SEE)"]
            PID["PID Namespace (Process Isolation: Container sees itself as PID 1)"]
            NET["NET Namespace (Dedicated Virtual Interfaces, Routing Tables, IP)"]
            MNT["MNT Namespace (Isolated Root Filesystem Mounts)"]
            IPC["IPC Namespace (Isolated Inter-Process Communication & Shared Memory)"]
            UTS["UTS Namespace (Isolated Hostname and Domain Name)"]
            USER["USER Namespace (Maps Container Root UID 0 to Host Non-Root UID 10001)"]
        end

        subgraph CGroups ["Control Groups / cgroups v2 (What the Process CAN USE)"]
            CPU["CPU Controller (Enforces CFS quotas and thread throttles)"]
            MEM["Memory Controller (Enforces hard limits & triggers OOM killer)"]
            IO["IO Controller (Throttles read/write IOPS per block device)"]
            PIDS["PIDs Controller (Prevents fork-bomb denial-of-service)"]
        end
    end

    Process["Containerized Process: 'node server.js'"] --> Namespaces
    Process --> CGroups

    classDef ns fill:#1a237e,stroke:#3949ab,stroke-width:2px,color:#fff;
    classDef cg fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    class Namespaces ns;
    class CGroups cg;
```

---

# 3. Docker Engine Architecture Deep Dive

The Docker Engine is not a monolithic program. It is split into modular components adhering to OCI standards:

```mermaid
flowchart TD
    Client["1. Docker CLI Client (docker run / docker build)"] -->|REST API over /var/run/docker.sock| Daemon["2. dockerd (Docker Daemon)\n(Image management, volumes, networks, API routing)"]
    
    subgraph RuntimeStack ["Container Runtime Stack"]
        Daemon -->|gRPC Unix Socket| Containerd["3. containerd Daemon (CNCF Graduate)\n(Supervises container lifecycle, pulls images)"]
        Containerd -->|Spawns per Container| Shim["4. containerd-shim\n(Keeps container IO/pipes open without dockerd daemon)"]
        Shim -->|OCI CLI Specification| Runc["5. runc (OCI Reference Runtime)\n(Configures cgroups/namespaces, calls Linux clone(), exits)"]
        Runc --> ContainerProcess["6. Running Container Process (PID 12948)"]
    end

    classDef cli fill:#1565c0,stroke:#1e88e5,stroke-width:2px,color:#fff;
    classDef daemon fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    class Client cli;
    class Daemon,RuntimeStack daemon;
```

### The Role of `containerd-shim`
Why doesn't `dockerd` manage container processes directly?
- If `dockerd` crashes or undergoes an upgrade, **running containers do not terminate!**
- The lightweight `containerd-shim` remains running as the parent process, holding standard input/output streams open until the daemon recovers.

---

# 4. Storage Drivers & Overlay2 Union Filesystem

Docker images are composed of immutable, read-only layers stacked on top of each other using the **Overlay2** union filesystem.

```mermaid
flowchart TD
    subgraph StorageLayers ["Overlay2 Layer Hierarchy on Disk"]
        Writable["Top: Container Layer (Read-Write)\n(Deletes & modifications stored here via Copy-on-Write)"]
        Layer3["Layer 3: Read-Only (COPY ./app /app)"]
        Layer2["Layer 2: Read-Only (RUN npm install --production)"]
        Layer1["Base Layer: Read-Only (FROM node:20-alpine)"]
    end

    UnifiedView["Unified Merged View seen by Container Process (/bin, /app, /etc)"]

    Writable --> UnifiedView
    Layer3 --> UnifiedView
    Layer2 --> UnifiedView
    Layer1 --> UnifiedView

    classDef write fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef ro fill:#263238,stroke:#455a64,stroke-width:2px,color:#fff;
    class Writable write;
    class Layer3,Layer2,Layer1 ro;
```

### Copy-on-Write (CoW) Mechanics
- When a container reads a file, it reads directly from the underlying read-only image layer.
- When a container modifies an existing file, Overlay2 copies the file **up** into the top writable container layer before applying changes.
- Multiple running containers instantiated from the same image **share identical read-only layers in memory**, dramatically reducing RAM consumption.

---

# 5. Multi-Stage Builds & Distroless Images

The single biggest operational anti-pattern in container engineering is shipping compilers, package managers, and development headers to production.

```
+-------------------------------------------------------------------------------------------------------+
|                                    BASE IMAGE SIZE & CVE COMPARISON                                   |
+---------------------+-------------------+-------------------+-----------------------------------------+
| BASE IMAGE          | COMPRESSED SIZE   | KNOWN CVEs (AVG)  | SUITABILITY                             |
+---------------------+-------------------+-------------------+-----------------------------------------+
| `ubuntu:22.04`      | ~78 MB            | 15 - 30           | Heavy legacy tools; unsuitable for apps |
| `alpine:3.19`       | ~7 MB             | 0 - 2             | General lightweight applications        |
| `gcr.io/distroless` | **~2 MB - 20 MB** | **0**             | **Enterprise Gold Standard (No Shell!)**|
| `scratch`           | **0 MB**          | **0**             | Statically compiled Go / Rust binaries  |
+---------------------+-------------------+-------------------+-----------------------------------------+
```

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

---

# 6. Container Networking & Embedded DNS

Docker provides four built-in network drivers:

```
+-------------------------------------------------------------------------------------------------------+
|                                    DOCKER NETWORK DRIVER MATRIX                                       |
+---------------------+-----------------------------+---------------------------------------------------+
| DRIVER              | ISOLATION MECHANISM         | PRIMARY USE CASE                                  |
+---------------------+-----------------------------+---------------------------------------------------+
| **bridge** (Default)| Virtual Linux bridge        | Standard microservices communicating on one host  |
|                     | (`docker0` / user-defined)  |                                                   |
| **host**            | Bypasses network namespaces | Maximum throughput; ultra-low latency; binds ports|
|                     | uses host network directly  | directly to node interfaces                       |
| **none**            | Disables all networking     | Air-gapped batch jobs; security isolation         |
| **overlay**         | VXLAN tunnels across hosts  | Docker Swarm multi-host clusters                  |
+---------------------+-----------------------------+---------------------------------------------------+
```

```mermaid
flowchart TD
    subgraph HostNode ["Host Network Stack (eth0: 192.168.1.50)"]
        subgraph UserBridge ["User-Defined Bridge Network (172.20.0.0/16)"]
            DNS["Embedded DNS Resolver (127.0.0.11)"]
            veth1["vethA"] <--> Cont1["Container: 'web' (172.20.0.2)"]
            veth2["vethB"] <--> Cont2["Container: 'db' (172.20.0.3)"]
        end
        IPTables["Linux iptables / NAT Engine\n(Port Forwarding -p 8080:80)"]
    end

    ExternalClient["External Client"] -->|TCP Port 8080| IPTables
    IPTables --> Cont1
    Cont1 -.->|Queries 'db' via 127.0.0.11| DNS
    DNS -.->|Resolves 172.20.0.3| Cont1
    Cont1 -->|Internal Traffic| Cont2

    classDef net fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class HostNode,UserBridge,ExternalClient net;
```

> [!TIP]
> **Production DNS Rule:** The default legacy `bridge` network does **not** support automatic container name DNS resolution. Always create a **User-Defined Bridge Network** (`docker network create custom-net`) to unlock the embedded DNS server (`127.0.0.11`).

---

# 7. Persistent Data & Volume Mechanics

Container filesystems are ephemeral. When a container is deleted, its top writable layer is wiped permanently.

```
+-------------------------------------------------------------------------------------------------------+
|                                  DOCKER STORAGE MECHANISM COMPARISON                                  |
+---------------------+-----------------------------+---------------------------------------------------+
| MECHANISM           | HOST STORAGE LOCATION       | PRIMARY USE CASE                                  |
+---------------------+-----------------------------+---------------------------------------------------+
| **Named Volume**    | Managed by Docker engine    | Production databases (PostgreSQL, Redis);         |
| *(Recommended)*     | `/var/lib/docker/volumes/`  | automated lifecycle; independent of host OS layout|
| **Bind Mount**      | Explicit arbitrary host path| Local developer source code mounting (`-v $PWD:/app`)|
|                     | (e.g. `/home/user/data`)    | Host system configuration injection               |
| **tmpfs Mount**     | Stored purely in host RAM   | High-speed transient data; sensitive secrets that|
|                     | (Never written to disk)     | must never persist on SSDs                        |
+---------------------+-----------------------------+---------------------------------------------------+
```

---

# 8. Docker Compose for Microservices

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

---

# 9. Complete Production Multi-Stage Dockerfile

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

---

# 10. Hands-On Implementation Lab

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

---

# 11. Security Hardening & Rootless Containers

```mermaid
flowchart TD
    subgraph HardeningPerimeter ["Docker Production Security Posture"]
        NonRoot["1. USER nonroot (Never run container as root UID 0)"]
        DropCaps["2. --cap-drop=ALL (Drop all Linux kernel capabilities)"]
        ReadOnly["3. --read-only (Immutable root filesystem mount)"]
        NoPriv["4. --security-opt=no-new-privileges (Blocks setuid escalation)"]
    end

    HardeningPerimeter --> HostIsolation["Isolated Kernel Execution Boundary"]

    classDef sec fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    class HardeningPerimeter sec;
```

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

---

# 12. Supply Chain Security, SBOMs & Vulnerability Scanning

Before shipping any container image to production, scan it for CVE vulnerabilities and generate a **Software Bill of Materials (SBOM)**:

```bash
# 1. Scan image for critical security vulnerabilities using Trivy
trivy image --severity HIGH,CRITICAL --exit-code 1 my-registry.com/app:v1.0

# 2. Generate an SBOM in SPDX format using Docker Scout or Syft
syft my-registry.com/app:v1.0 -o spdx-json=sbom.json
```

---

# 13. Image Registries & Multi-Architecture Builds (Buildx)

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

---

# 14. Logging Drivers & Daemon Telemetry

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

---

# 15. Modern BuildKit & High-Speed Cache Mounts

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

---

# 16. Troubleshooting & Incident Response Runbook

```mermaid
flowchart TD
    Incident["Container Fails to Run"] --> State{Failure State?}

    Type1["Exit Code 0 Immediately"] --> CheckCMD["Fix: Process ran in background; CMD must run in foreground"]
    Type2["Exit Code 137 (128 + 9)"] --> CheckOOM["Fix: OOMKilled! Increase container memory limit"]
    Type3["Port Conflict Error"] --> CheckPort["Fix: Host port already bound (netstat -tuln | grep <port>)"]
    Type4["No Space Left on Device"] --> CheckPrune["Fix: Run 'docker system prune -a --volumes'"]

    State --> Type1
    State --> Type2
    State --> Type3
    State --> Type4

    classDef root fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef diag fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class Incident root;
    class CheckCMD,CheckOOM,CheckPort,CheckPrune diag;
```

---

# 17. Resource Sizing & Memory Limits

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

---

# 18. Architectural Comparison: Docker vs. Podman

```
+-------------------------------------------------------------------------------------------------------+
|                                    CONTAINER ENGINE COMPARISON                                        |
+---------------------+-----------------------------+---------------------------------------------------+
| ATTRIBUTE           | DOCKER                      | PODMAN (Pod Manager)                              |
+---------------------+-----------------------------+---------------------------------------------------+
| Architecture        | Client-Server (Heavy daemon)| **Daemonless** (Direct fork/exec via runc)        |
| Root Requirement    | Daemon runs as root default | **Rootless by design** (Standard unprivileged user)|
| Systemd Integration | Complex                     | Native (`podman generate systemd`)                |
| Kubernetes Pods     | Single containers only      | Native pod grouping (`podman pod create`)         |
| Developer Ergonomics| Ubiquitous; single standard | Drop-in alias (`alias docker=podman`)             |
+---------------------+-----------------------------+---------------------------------------------------+
```

---

# 19. Common Mistakes & Anti-Patterns

| Anti-Pattern | Operational Risk | Architectural Fix |
| :--- | :--- | :--- |
| **Running as Root User (UID 0)** | Container escape vulnerabilities compromise the physical host. | Always declare `USER nonroot` in the Dockerfile. |
| **Missing `.dockerignore`** | Uploads giant `.git` folders and local secrets into build contexts. | Maintain a strict `.dockerignore` file. |
| **Using `latest` Tags** | Non-deterministic builds; breaks reproducibility across environments. | Pin immutable semantic tags (`v2.4.1`) or git commit SHAs. |
| **Hardcoding Secrets in Images** | API keys permanently baked into image layers. | Pass secrets at runtime via environment variables or secret vaults. |

---

# 20. SRE Production Readiness Checklist

Before approving any container image or host for production deployment:

```
+----------------------------------------------------------------------------------------------------+
|                               SRE DOCKER PRODUCTION READINESS GATE                                 |
+----------------------------------------------------------------------------------------------------+
```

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
