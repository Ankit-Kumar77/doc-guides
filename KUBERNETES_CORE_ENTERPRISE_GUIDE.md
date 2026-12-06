# Kubernetes — Control Plane Architecture, Workload Controllers, Networking, Security & Enterprise Cluster Operations

> **Document Metadata**
> - **Author:** Principal Site Reliability Engineer (SRE) & Distributed Systems Architect
> - **Target Audience:** Platform Engineers, SREs, Kubernetes Administrators, DevOps Architects, Systems Engineers
> - **Status:** Approved / Enterprise Production Standard
> - **Target Engine:** Kubernetes v1.28+ (CRI containerd / eBPF Cilium / API v1)
> - **Confluence Space:** Infrastructure Architecture / Platform Engineering / Container Orchestration

---

## Executive Summary & Document Map

Kubernetes (K8s) is the industry-standard, open-source container orchestration engine for automating the deployment, scaling, networking, and management of containerized applications. Operating on a declarative desired-state model, Kubernetes continuously reconciles live infrastructure against an immutable distributed ledger (`etcd`) across heterogeneous bare-metal and multi-cloud compute tiers.

```
       +---------------------------------------------------------------------------------+
       |                                   DOCUMENT MAP                                  |
       +---------------------------------------------------------------------------------+
       | 1. Executive Overview & Paradigm       | 11. Advanced Scheduling & Placement    |
       | 2. Control Plane Internals (etcd/API)  | 12. Autoscaling (HPA, VPA, Karpenter)  |
       | 3. Worker Node Architecture & CRI      | 13. Security, RBAC & Admission Control |
       | 4. Pod Lifecycle & Container Mechanics | 14. Configuration & External Secrets   |
       | 5. Workload Controllers Deep Dive      | 15. High Availability & Multi-AZ Nodes |
       | 6. Container Network Interface (CNI)   | 16. Troubleshooting & Incident Runbook |
       | 7. Services & Traffic Routing          | 17. Resource Sizing & CPU Throttling   |
       | 8. CSI Storage, PVs & PVCs             | 18. Comparison: K8s vs Nomad vs ECS    |
       | 9. Complete Production Workload YAML   | 19. Common Mistakes & Anti-Patterns    |
       | 10. Hands-On Implementation Lab (kind) | 20. SRE Production Readiness Checklist |
       +---------------------------------------------------------------------------------+
```

---

# 1. Executive Overview

### The Container Sprawl Dilemma
Deploying isolated Docker containers via ad-hoc scripts works for 5 containers. At 500 containers, manual operations collapse:
1. **Node Failure Amnesia:** When a physical server dies at 3:00 AM, containers running on that node vanish. No system exists to detect the failure, reschedule the workload, and rewire DNS automatically.
2. **Resource Starvation & Packing Inefficiencies:** Without bin-packing algorithms, servers sit either at 95% CPU (crashing adjacent apps) or 5% CPU (burning cloud budget).
3. **Network Isolation & Service Discovery:** Containers require dynamic IP routing, load balancing, SSL termination, and automated health probing that adapts to constant lifecycle churn.

```mermaid
flowchart TD
    subgraph ManualChaos ["Ad-Hoc Docker Container Sprawl"]
        NodeDead["Host Node Dies (Hardware Fault)"] --> ContainersDead["50 Containers Offline"]
        ContainersDead --> Downtime["Manual SRE Intervention Required (Hours of Outage)"]
    end

    subgraph K8sReconciliation ["The Kubernetes Declarative Self-Healing Loop"]
        TargetState["Desired State in etcd:\n'5 Replicas of API'"] --> Controller["Reconciliation Controller Loop\n(Observe -> Diff -> Act)"]
        LiveFleet["Physical Fleet: 4 Replicas Detected"] --> Controller
        Controller -->|Spawns 5th Pod on Healthy Node| Healed["Fleet Restored in < 5 Seconds!"]
    end

    classDef bad fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef good fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class ManualChaos bad;
    class K8sReconciliation good;
```

### The Declarative Reconciliation Loop
$$\text{Observed State} \neq \text{Desired State} \implies \text{Controller executes state transition until } \text{Observed} = \text{Desired}$$

Kubernetes does not execute "one-shot" scripts. Controllers loop indefinitely:
1. **Observe:** Interrogate the real-world cluster state via API watches.
2. **Diff:** Compare real-world state against the specification declared in `etcd`.
3. **Act:** Issue API calls to bring real-world infrastructure into alignment.

---

# 2. Control Plane Architecture & Internals

The Control Plane makes global decisions about the cluster (scheduling, event detection, workload management):

```mermaid
flowchart TD
    subgraph ControlPlane ["Kubernetes Control Plane Tier"]
        API["1. kube-apiserver\n(REST API, Auth, Admission Control, Schema Validation)"]
        ETCD[("2. etcd\n(Raft Consensus, Consistent Key-Value Ledger)")]
        Sched["3. kube-scheduler\n(Filters & Scores Nodes for Pod Placement)"]
        KCM["4. kube-controller-manager\n(Node, Deployment, EndpointSlice Controllers)"]
        CCM["5. cloud-controller-manager\n(Cloud VPCs, Load Balancers, Route Tables)"]

        API <--> ETCD
        Sched <--> API
        KCM <--> API
        CCM <--> API
    end

    subgraph WorkerNodes ["Compute Fleet"]
        API <-->|Heartbeats & Pod Specs| Kubelet1["Worker Node 01 (kubelet)"]
        API <-->|Heartbeats & Pod Specs| Kubelet2["Worker Node 02 (kubelet)"]
    end

    classDef cp fill:#1a237e,stroke:#3949ab,stroke-width:2px,color:#fff;
    classDef wn fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    class ControlPlane cp;
    class WorkerNodes wn;
```

### 1. `kube-apiserver` (The Stateless Gateway)
The front-end of the control plane. All components (schedulers, controllers, kubelets, and `kubectl`) communicate **exclusively** through the API server. It scales horizontally behind a network load balancer.

### 2. `etcd` (The Source of Truth)
A strongly consistent, distributed key-value store implementing the **Raft consensus algorithm**. It stores the complete cluster state.
- Quorum requires an odd number of members: $2N + 1$ (e.g., 3 nodes tolerate 1 failure; 5 nodes tolerate 2 failures).
- Demands high-IOPS NVMe storage (fsync latency < 10ms is mandatory).

### 3. `kube-scheduler`
Watches for unassigned Pods (`spec.nodeName == ""`) and selects the optimal node across two phases:
- **Filtering (Predicates):** Eliminates nodes that lack CPU/RAM, violate taints, or fail port collisions.
- **Scoring (Priorities):** Ranks surviving nodes to balance workloads across availability zones and hardware topologies.

---

# 3. Worker Node Architecture & CRI

Worker nodes run the actual containerized workloads:

```mermaid
flowchart LR
    Kubelet["1. kubelet Daemon\n(Node Agent: Registers Node, Syncs PodSpecs)"]
    CRI["2. Container Runtime (CRI)\n(containerd / CRI-O)"]
    KubeProxy["3. kube-proxy / eBPF\n(Manages Service VIPs & iptables)"]
    Pods["4. Running Pod Sandboxes\n(cgroups v2 + Linux Namespaces)"]

    Kubelet -->|gRPC Unix Socket: /run/containerd/containerd.sock| CRI
    CRI --> Pods
    KubeProxy -.-> Pods

    classDef node fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    class Kubelet,CRI,KubeProxy,Pods node;
```

### The Container Runtime Interface (CRI)
The `kubelet` does not execute Docker directly. It communicates with runtimes like **containerd** or **CRI-O** via gRPC over local Unix domain sockets, enforcing Linux kernel isolation:
- **Namespaces:** Isolates PID (processes), NET (networking), MNT (filesystems), and IPC.
- **cgroups v2:** Enforces hard limits on CPU shares, memory caps, and disk I/O.

---

# 4. Pod Lifecycle & Container Mechanics

A **Pod** is the atomic, smallest schedulable computing unit in Kubernetes. It encapsulates one or more containers sharing:
1. **Network Namespace:** Shared IP address, loopback interface (`localhost`), and port space.
2. **Storage Volumes:** Shared filesystem mounts between containers.

```mermaid
flowchart TD
    subgraph PodSandbox ["Pod Boundary: 10.244.1.15"]
        Infra["Pause Container (Holds Network Namespace Open)"]
        Init["Init Container (Runs database migration, then exits 0)"]
        App["Primary Application Container (Port 8080)"]
        Sidecar["Sidecar Logging / Telemetry Container"]

        Infra --- App
        Infra --- Sidecar
        Init -.->|Must finish successfully before| App
    end

    classDef pod fill:#263238,stroke:#455a64,stroke-width:2px,color:#fff;
    class PodSandbox pod;
```

### Health Probes: Startup vs. Liveness vs. Readiness
```
+-------------------------------------------------------------------------------------------------------+
|                                        KUBERNETES PROBES MATRIX                                       |
+---------------------+-----------------------------+-----------------------------+---------------------+
| PROBE TYPE          | OPERATIONAL QUESTION        | ACTION ON FAILURE           | PRIMARY USE CASE    |
+---------------------+-----------------------------+-----------------------------+---------------------+
| **StartupProbe**    | Has the application booted? | Kills container & restarts  | Slow legacy apps    |
|                     |                             | (Blocks liveness/readiness) | (Java JVM boot)     |
| **LivenessProbe**   | Is the process deadlocked?  | Kills container & restarts  | Unresponsive hangs, |
|                     |                             |                             | memory leaks        |
| **ReadinessProbe**  | Can it take live traffic?   | Removes Pod IP from Service | Warmup phases, busy |
|                     |                             | EndpointSlice (No Restart!) | database caches     |
+---------------------+-----------------------------+-----------------------------+---------------------+
```

---

# 5. Workload Controllers Deep Dive

```
+-------------------------------------------------------------------------------------------------------+
|                                    WORKLOAD CONTROLLERS COMPARISON                                    |
+---------------------+-----------------------------------+---------------------------------------------+
| CONTROLLER          | STATE MODEL                       | USE CASE & LIFECYCLE BEHAVIOR               |
+---------------------+-----------------------------------+---------------------------------------------+
| **Deployment**      | Stateless                         | Standard web APIs; rolling updates via      |
|                     |                                   | declarative `maxSurge` and `maxUnavailable`.|
| **StatefulSet**     | Stateful (Stable Identity)        | Databases (Postgres, Cassandra, ZooKeeper); |
|                     |                                   | stable network names (`pod-0`) & unique PVCs.|
| **DaemonSet**       | Node-Bound (1 per Node)           | Node agents (Cilium, Datadog, Prom NodeExp).|
| **Job / CronJob**   | Batch / Scheduled Run-to-Completion| Database backups, batch ETL jobs.           |
+---------------------+-----------------------------------+---------------------------------------------+
```

---

# 6. Container Network Interface (CNI) & Pod Networking

The fundamental Kubernetes networking rule states:
> **Every Pod gets its own routable IP address. Every Pod can communicate with every other Pod in the cluster without Network Address Translation (NAT).**

```mermaid
flowchart LR
    PodA["Pod A (10.244.1.10) on Node 01"] --> CNI_Node1["CNI Plugin (eBPF / VXLAN)"]
    CNI_Node1 --> PhysicalNet["Physical Host Network (VPC / Underlay)"]
    PhysicalNet --> CNI_Node2["CNI Plugin (eBPF / VXLAN)"]
    CNI_Node2 --> PodB["Pod B (10.244.2.20) on Node 02"]

    classDef cni fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class PodA,CNI_Node1,PhysicalNet,CNI_Node2,PodB cni;
```

### Modern CNI Standard: Cilium (eBPF) vs. Calico (iptables)
- **Legacy Calico/Flannel (iptables/IPVS):** Routes packets via complex kernel iptables rules. When clusters reach 10,000+ services, iptables rule evaluation slows network throughput.
- **Modern Cilium (eBPF):** Attaches directly to Linux kernel socket buffers using **Extended Berkeley Packet Filter (eBPF)**, bypassing iptables entirely for ultra-low latency and microsegmentation security.

---

# 7. Services & Traffic Routing

A Kubernetes **Service** provides a stable virtual IP (`ClusterIP`) and DNS name for an ephemeral pool of Pods:

```mermaid
flowchart TD
    Client["Client / Ingress"] --> VIP["Service ClusterIP: 10.96.0.100:80"]
    VIP --> Engine["kube-proxy / eBPF Direct Route Engine"]
    
    subgraph Endpoints ["EndpointSlice (Healthy Pods Verified by ReadinessProbes)"]
        P1["Pod 01: 10.244.1.14:8080 (Healthy)"]
        P2["Pod 02: 10.244.2.22:8080 (Healthy)"]
    end

    Engine --> P1
    Engine --> P2

    classDef svc fill:#1a237e,stroke:#3949ab,stroke-width:2px,color:#fff;
    class Client,VIP,Engine,P1,P2 svc;
```

---

# 8. Storage: Container Storage Interface (CSI), PVs & PVCs

Kubernetes decouples storage infrastructure from application logic via three abstraction layers:

```mermaid
flowchart LR
    PVC["PersistentVolumeClaim (PVC)\n'I need 50GB SSD'"] -->|Dynamic Provisioning| SC["StorageClass\n(AWS gp3 / Ceph / Local NVMe)"]
    SC -->|CSI Driver API Call| Cloud["AWS EBS / Cloud Block Store"]
    Cloud --> PV["PersistentVolume (PV)\n(Allocated 50GB Volume)"]
    PV -.->|Binds to| PVC

    classDef stor fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    class PVC,SC,Cloud,PV stor;
```

---

# 9. Complete Production Workload Manifest

Below is an enterprise-grade production manifest incorporating readiness/liveness probes, resource requests/limits, Pod Disruption Budgets, and Topology Spread Constraints.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: payment-api
  namespace: production
  labels:
    app.kubernetes.io/name: payment-api
    app.kubernetes.io/part-of: financial-gateway
spec:
  replicas: 3
  revisionHistoryLimit: 5
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 25%
      maxUnavailable: 0       # Guarantees zero downtime during rolling upgrades!
  selector:
    matchLabels:
      app.kubernetes.io/name: payment-api
  template:
    metadata:
      labels:
        app.kubernetes.io/name: payment-api
    spec:
      # Spread Pods evenly across physical Availability Zones
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: DoNotSchedule
          labelSelector:
            matchLabels:
              app.kubernetes.io/name: payment-api

      # Run container as unprivileged non-root user
      securityContext:
        runAsNonRoot: true
        runAsUser: 10001
        runAsGroup: 10001
        fsGroup: 10001

      containers:
        - name: api
          image: registry.company.internal/payment-api:v2.4.0
          imagePullPolicy: IfNotPresent
          ports:
            - name: http
              containerPort: 8080

          # Guaranteed QoS Class: Requests strictly equal Limits
          resources:
            requests:
              cpu: "500m"
              memory: "512Mi"
            limits:
              cpu: "500m"
              memory: "512Mi"

          startupProbe:
            httpGet:
              path: /healthz
              port: 8080
            failureThreshold: 30
            periodSeconds: 2

          readinessProbe:
            httpGet:
              path: /ready
              port: 8080
            initialDelaySeconds: 5
            periodSeconds: 5

          livenessProbe:
            httpGet:
              path: /live
              port: 8080
            initialDelaySeconds: 10
            periodSeconds: 10
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: payment-api-pdb
  namespace: production
spec:
  minAvailable: 2             # Protects against node drains & voluntary disruptions
  selector:
    matchLabels:
      app.kubernetes.io/name: payment-api
```

---

# 10. Hands-On Implementation Lab

Test Kubernetes self-healing and zero-downtime rolling updates locally using `kind` (Kubernetes in Docker).

### Step 1: Create a Multi-Node Cluster (`kind-config.yaml`)
```yaml
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
  - role: control-plane
  - role: worker
  - role: worker
```
```bash
kind create cluster --config kind-config.yaml --name sre-lab
kubectl get nodes -o wide
```

### Step 2: Deploy Workload and Test Self-Healing
```bash
# 1. Deploy test web application
kubectl create deployment web-demo --image=nginx:alpine --replicas=3

# 2. Kill an active Pod manually
POD_NAME=$(kubectl get pods -l app=web-demo -o jsonpath='{.items[0].metadata.name}')
kubectl delete pod $POD_NAME

# 3. Observe the Controller instantly spawning a replacement pod!
kubectl get pods -w
```

### Step 3: Cleanup
```bash
kind delete cluster --name sre-lab
```

---

# 11. Advanced Scheduling: Taints, Tolerations & Affinity

Control exactly where workloads execute:

```yaml
# 1. Taints on specialized GPU Node:
# kubectl taint nodes gpu-node-01 dedicated=gpu:NoSchedule

# 2. Pod Toleration to execute on the GPU Node:
spec:
  tolerations:
    - key: "dedicated"
      operator: "Equal"
      value: "gpu"
      effect: "NoSchedule"
  affinity:
    nodeAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        nodeSelectorTerms:
          - matchExpressions:
              - key: node.kubernetes.io/instance-type
                operator: In
                values: ["g4dn.xlarge"]
```

---

# 12. Autoscaling Architecture: HPA, VPA & Karpenter

```
+-------------------------------------------------------------------------------------------------------+
|                                  KUBERNETES AUTOSCALING ENGINES                                       |
+---------------------+-----------------------------+---------------------------------------------------+
| ENGINE              | DIMENSION SCALED            | OPERATIONAL MECHANISM                             |
+---------------------+-----------------------------+---------------------------------------------------+
| **HPA**             | Horizontal (More Pods)      | Adjusts replica count based on CPU, RAM, or KEDA  |
| **VPA**             | Vertical (Bigger Pods)      | Adjusts CPU/RAM requests (Requires pod restart)   |
| **Karpenter / CA**  | Node Tier (More Bare Metal) | Directly provisions cloud VMs based on pending pods|
+---------------------+-----------------------------+---------------------------------------------------+
```

---

# 13. Security, RBAC & Pod Security Standards (PSS)

Enforce the **Restricted** Pod Security Standard across production namespaces:

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: production
  labels:
    pod-security.kubernetes.io/enforce: restricted
    pod-security.kubernetes.io/enforce-version: latest
```
*Blocks containers running as root, prevents privilege escalation, and restricts host path mounts automatically.*

---

# 14. Configuration & External Secrets Operator (ESO)

Never store plain text passwords in Kubernetes Secrets. Use **External Secrets Operator** to synchronize credentials directly from AWS Secrets Manager or HashiCorp Vault:

```mermaid
flowchart LR
    Vault["AWS Secrets Manager / Vault"] --> ESO["External Secrets Operator"]
    ESO --> NativeSecret["Kubernetes Secret (Auto-Rotated)"]
    NativeSecret --> Pod["Application Pod"]

    classDef sec fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    class Vault,ESO,NativeSecret,Pod sec;
```

---

# 15. Cluster High Availability & Multi-AZ Nodes

Production Kubernetes clusters distribute control plane and worker nodes across three physical Availability Zones:

```mermaid
flowchart TD
    subgraph MultiAZ ["Multi-AZ Resilience (Region us-east-1)"]
        subgraph AZ_A ["Availability Zone A"]
            CP1["Control Plane 01 (etcd)"]
            W1["Worker Nodes"]
        end
        subgraph AZ_B ["Availability Zone B"]
            CP2["Control Plane 02 (etcd)"]
            W2["Worker Nodes"]
        end
        subgraph AZ_C ["Availability Zone C"]
            CP3["Control Plane 03 (etcd)"]
            W3["Worker Nodes"]
        end
    end

    CP1 <--> CP2 <--> CP3

    classDef ha fill:#1565c0,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class MultiAZ,AZ_A,AZ_B,AZ_C,CP1,CP2,CP3,W1,W2,W3 ha;
```

---

# 16. Troubleshooting & Incident Response Runbook

```mermaid
flowchart TD
    Alert["Pod Fails to Run"] --> State{Pod Status?}

    State -->|CRASHLOOPBACKOFF| Crash["App boots then crashes\nCheck: kubectl logs <pod> --previous"]
    State -->|OOMKILLED (Exit 137)| OOM["App exceeded memory limit\nCheck: Increase resources.limits.memory"]
    State -->|IMAGEPULLBACKOFF| Pull["Image not found or no credentials\nCheck: Image name, tag, imagePullSecrets"]
    State -->|PENDING| Pend["No node has capacity or matches affinity\nCheck: kubectl describe pod <name> (Events section)"]

    classDef root fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef diag fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class Alert root;
    class Crash,OOM,Pull,Pend diag;
```

---

# 17. Resource Sizing & CPU Throttling

```
+-------------------------------------------------------------------------------------------------------+
|                                    QUALITY OF SERVICE (QoS) CLASSES                                   |
+---------------------+-----------------------------------+---------------------------------------------+
| QoS CLASS           | RESOURCE CONFIGURATION            | EVICTION PRIORITY (WHEN NODE RUNS OUT OF RAM|
+---------------------+-----------------------------------+---------------------------------------------+
| **Guaranteed**      | Requests strictly equal Limits    | **Lowest Priority** (Last to be evicted)    |
| *(Production Standard)*| for both CPU and Memory        |                                             |
| **Burstable**       | Requests are less than Limits     | Moderate Priority                           |
| **BestEffort**      | Zero requests and zero limits     | **First to be terminated immediately**      |
+---------------------+-----------------------------------+---------------------------------------------+
```

> [!WARNING]
> **The CPU Throttling Trap:** If you set CPU limits too low, the Linux Completely Fair Scheduler (CFS) throttles container threads even if total node CPU is 80% idle! Benchmark your CPU limits using Prometheus throttling metrics (`container_cpu_cfs_throttled_periods_total`).

---

# 18. Architectural Comparison: K8s vs. Nomad vs. AWS ECS

```
+-------------------------------------------------------------------------------------------------------+
|                                  CONTAINER ORCHESTRATOR MATRIX                                        |
+---------------------+-----------------------------+-----------------------------+---------------------+
| ATTRIBUTE           | KUBERNETES                  | HASHICORP NOMAD             | AWS ECS / FARGATE   |
+---------------------+-----------------------------+-----------------------------+---------------------+
| Complexity          | **High** (Massive feature-set)| Low (Single Go binary)    | Low (Fully Managed) |
| Portability         | **100% Universal Multi-Cloud| Multi-Cloud / Bare Metal    | AWS Lock-in         |
| Ecosystem & Plugins | **Largest in History** (CNCF)| Moderate                    | AWS-centric         |
| Extensibility       | Custom CRDs & Operators     | Plugins                     | AWS Task Definition |
+---------------------+-----------------------------+-----------------------------+---------------------+
```

---

# 19. Common Mistakes & Anti-Patterns

| Anti-Pattern | Operational Risk | Architectural Fix |
| :--- | :--- | :--- |
| **Missing Readiness Probes** | Traffic is routed to dead or uninitialized pods, causing 502 errors. | Configure an explicit `readinessProbe` checking an internal endpoint. |
| **Missing Resource Requests** | Kubernetes schedules blind; one runaway pod starves node neighbors. | Always define `requests.cpu` and `requests.memory` on every container. |
| **Running 1 Replica in Production** | Node drain or crash causes an immediate total application outage. | Run at least 3 replicas with a `PodDisruptionBudget` (`minAvailable: 2`). |
| **Storing Secrets in Git** | Immediate security compliance violation. | Use External Secrets Operator or Sealed Secrets. |

---

# 20. SRE Production Readiness Checklist

Before rolling any application or cluster into production:

```
+----------------------------------------------------------------------------------------------------+
|                             SRE KUBERNETES PRODUCTION READINESS GATE                               |
+----------------------------------------------------------------------------------------------------+
```

### 1. Workload Resilience & Scheduling
- [ ] Deployments run at least **3 replicas** with `maxUnavailable: 0`.
- [ ] `PodDisruptionBudget` is configured with `minAvailable: 2`.
- [ ] `topologySpreadConstraints` distributes pods across separate physical Availability Zones.
- [ ] Every container declares explicit `requests` and `limits` for CPU and Memory.

### 2. Health & Traffic Routing
- [ ] `readinessProbe` and `livenessProbe` are configured with appropriate grace periods.
- [ ] Startup probes are defined for applications with long initialization times (>15s).
- [ ] Service EndpointSlices verify healthy pod IPs before rolling updates complete.

### 3. Security & Governance
- [ ] Pods run as unprivileged, non-root users (`runAsNonRoot: true`).
- [ ] Production namespaces enforce `pod-security.kubernetes.io/enforce: restricted`.
- [ ] RBAC least privilege is verified; zero service accounts have cluster-admin access.
