# How Docker Containers Work: From Linux Processes to Multi-Stage Builds

*Understand how namespaces, cgroups, and layered filesystems shape the way containers build and run.*

![Docker — From source to runtime. Build stage → Application artifact → Runtime image.](assets/docker-medium-article/cover.png)

A familiar deployment problem starts with this phrase:

> *"Well, it works on my machine!"*

And every sysadmin in history has replied:

> *"Then we'll ship your laptop to production!"*

That running joke was the catalyst for the container revolution.

Before Docker, software delivery was a minefield of missing `.so` libraries, mismatched Python versions, and 60-second virtual machine boot times.

Docker solved this by giving us a standardized, immutable packaging format.

Yet, despite using Docker every day, many engineers hold a fundamental misconception about what a container actually is. They treat containers like lightweight virtual machines, build bloated 1.5 GB images, and run production containers as root.

Here is the clean mental model you need to master Docker from the ground up.

## Process isolation with namespaces and cgroups

If you open the hood of a Virtual Machine, you find a complete, virtualized hardware architecture: virtual BIOS, virtual CPUs, virtual network cards, and a massive Guest Operating System kernel.

**A container has none of that.**

A container is simply a standard Linux process running directly on the host's physical kernel—isolated by two native Linux primitives:

![The Linux container illusion](assets/docker-medium-article/illustration-01.png)

*Figure 1. The Linux container illusion.*

When you type `docker run -d nginx`, the host kernel simply spawns an NGINX process, puts it in a sandbox where it can't see any other host processes, and throttles its RAM.

Because there is no guest kernel to boot, **containers launch in 20 milliseconds.**

## OverlayFS and copy-on-write

Why are Docker images so fast to pull and build?

Because Docker images are built like an **Onion**:

![OverlayFS and copy-on-write](assets/docker-medium-article/illustration-02.png)

*Figure 2. OverlayFS and copy-on-write.*

Every instruction in your `Dockerfile` (`RUN`, `COPY`, `ADD`) creates an **immutable read-only layer**.

When you spin up 10 containers from the same image:

* They **share identical read-only layers in memory**. They don't copy the image 10 times!
* Each container gets a thin, temporary **Writable Layer** on top.
* If a container modifies a file, Docker uses **Copy-on-Write (CoW)** to copy the file up to the top writable layer before editing it.

## Building smaller images in stages

The #1 mistake junior engineers make is shipping build tools (compilers, git, test runners) to production.

```dockerfile
# ❌ THE BLOATED ANTI-PATTERN (Image Size: ~1.2 GB)
FROM golang:1.22
WORKDIR /app
COPY . .
RUN go build -o server .
CMD ["/app/server"]
```
This image includes the entire Go compiler, package caches, Debian build tools, and 80+ known security CVEs!

### The Solution: Multi-Stage Builds

Separate the **Builder** environment from the **Runner** environment:

```dockerfile
# ✅ THE PRODUCTION STANDARD (Image Size: ~18 MB)
# Stage 1: Build the binary
FROM golang:1.22-alpine AS builder
WORKDIR /build
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -ldflags="-w -s" -o /build/server .

# Stage 2: Distroless production runtime
FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /app
COPY --from=builder /build/server /app/server
USER nonroot:nonroot
EXPOSE 8080
ENTRYPOINT ["/app/server"]
```

### Why Distroless Images Win:

1. **Zero Bloat:** Image size drops from **1.2 GB down to 18 MB**.
2. **Zero Shell:** There is no `bash` or `sh`. Even if an attacker exploits a remote code flaw, they cannot spawn an interactive shell.
3. **Zero Package Managers:** No `apt` or `apk` for attackers to download malware.

## Diagnosing exit code 137

Have you ever seen a container suddenly exit with status code **137**?

```
Exit Code: 137 = 128 + Signal 9 (SIGKILL)
```

This is the Linux kernel's **Out-Of-Memory (OOM) Killer**.

If your application exceeds the memory limit declared in `docker run -m 512m` or Kubernetes `resources.limits.memory`, the kernel cgroup controller sends an immediate, un-catchable `kill -9` to the container process.

### How to debug:

Run:
```bash
docker inspect <container_id> --format '{{.State.OOMKilled}}'
```
If it returns `true`, do not waste time debugging network timeouts or database connections. **Your application simply ran out of RAM.**

## Container operations checklist

1. **Never Run as Root (`USER nonroot`):** By default, container processes run as root (UID 0). If an escape vulnerability exists, the attacker gets root access on the physical host! Always specify a non-root user.
2. **Always Use a `.dockerignore` File:** Prevent accidental inclusion of `.git` folders, local environment secrets (`.env`), and gigabytes of `node_modules` in your build context.
3. **Pin Semantic Image Tags:** Never deploy with `FROM node:latest`. Use explicit semantic tags like `FROM node:20.11-alpine3.19` to guarantee reproducible builds.
4. **Use Dumb-Init as PID 1:** Node.js, Python, and Java do not handle Linux signals properly when running as PID 1. Use `dumb-init` or Tini to ensure `SIGTERM` signals cleanly shut down your app within the 10-second grace period.

## Key takeaways

Docker succeeded because it turned complex Linux kernel isolation into an intuitive, developer-friendly interface.

When you treat containers as lean, immutable, and unprivileged processes:

* Build times drop to seconds.
* Security attack surfaces shrink to near-zero.
* Production deployments become completely deterministic.

*What’s the most bloated container image you’ve ever found in production? Have you made the jump to Distroless yet? Let’s chat in the comments!*
