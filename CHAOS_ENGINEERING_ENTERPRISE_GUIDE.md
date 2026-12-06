# Chaos Engineering — Principles, Fault Injection, Kubernetes Chaos Mesh, Steady-State Verification & Enterprise SRE Operations

> **Document Metadata**
> - **Author:** Principal Site Reliability Engineer (SRE) & Distributed Systems Resilience Architect
> - **Target Audience:** Platform Engineers, SREs, Systems Engineers, DevOps Architects, Chaos Engineers
> - **Status:** Approved / Enterprise Production Standard
> - **Target Frameworks:** Chaos Mesh v2.6+ / LitmusChaos v3.0+ (CNCF Projects) / AWS FIS
> - **Confluence Space:** Infrastructure Architecture / Platform Engineering / Reliability & Resilience

---

## Executive Summary & Document Map

**Chaos Engineering** is the discipline of experimenting on a software system to build confidence in its capability to withstand turbulent conditions in production. Rather than waiting for unpredictable 3:00 AM outages (fiber cuts, cloud datacenter power drops, memory leaks, or network partitioning), SREs proactively inject controlled, hypothesis-driven failures into distributed systems to prove that automated self-healing, circuit breakers, and redundancy mechanisms function as designed.

```
       +---------------------------------------------------------------------------------+
       |                                   DOCUMENT MAP                                  |
       +---------------------------------------------------------------------------------+
       | 1. Executive Overview & Problem        | 11. Network Partitioning & Split-Brain |
       | 2. The Core Principles of Chaos        | 12. Database Failover & Disk Stress    |
       | 3. Fault Injection Primitives (Domains)| 13. Resiliency Patterns: Circuit Breaks|
       | 4. Tooling: Chaos Mesh vs. LitmusChaos | 14. Observability & SLO Correlation    |
       | 5. Chaos Mesh Architecture on K8s      | 15. Troubleshooting Runbook (Cleanups) |
       | 6. The 6-Step Scientific Experiment    | 16. Enterprise GameDay Operations      |
       | 7. Blast Radius & The "Abort Button"   | 17. Multi-AZ Cloud Infrastructure Chaos|
       | 8. Continuous Chaos in CI/CD Pipelines | 18. Comparison: Chaos Mesh vs. Gremlin |
       | 9. Production Chaos Manifests (.yaml)  | 19. Common Mistakes & Anti-Patterns    |
       | 10. Hands-On Implementation Lab (kind) | 20. SRE Production Readiness Checklist |
       +---------------------------------------------------------------------------------+
```

---

# 1. Executive Overview

### The Illusion of Steady-State Reliability
Modern microservice architectures are non-deterministic, highly distributed, and inherently fragile. Even when software passes 100% of unit and integration tests, production systems suffer from **emergent systemic failures**:
1. **Cascading Failures:** A single slow downstream database causes connection pool starvation in upstream API gateways, taking down unrelated customer services.
2. **Untested Redundancy:** Platform teams pay thousands of dollars for multi-Availability Zone (AZ) deployments, only to discover during a real AWS outage that secondary read-replicas were misconfigured and failover was never automated.
3. **Configuration Drift in Failovers:** Circuit breakers, timeouts, and retry policies configured in 2024 silently fail when traffic doubles in 2026.

```mermaid
flowchart TD
    subgraph ReactiveHope ["The Legacy Anti-Pattern: Hope-Based SRE"]
        UnplannedOutage["Unplanned 3 AM Outage (Fiber Cut / Node Death)"] --> Firefight["Frantic SRE Firefighting on Incident Bridge"]
        Firefight --> Downtime["Multi-Hour Revenue Loss & Customer Attrition"]
        Downtime --> PostMortem["Blameless Post-Mortem: 'We thought failover worked!'"]
    end

    subgraph ProactiveChaos ["The Chaos Engineering Discipline: Controlled Vaccine"]
        Hypothesis["Scientific Hypothesis: 'If AZ-A dies, traffic shifts in <5s'"] --> ControlledInject["Proactively Inject Failure During Business Hours"]
        ControlledInject --> Verify["Verify Automated Self-Healing & Prometheus SLIs"]
        Verify --> Fortified["Systemic Weakness Discovered & Patched with Zero Downtime!"]
    end

    classDef bad fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef good fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class ReactiveHope bad;
    class ProactiveChaos good;
```

### Core Problems Solved by Chaos Engineering
- **Validates Failover Automation:** Confirms that standby nodes, Kubernetes pod rescheduling, and leader elections execute without human intervention.
- **Exposes Hidden Timeouts:** Identifies missing timeout policies that cause thread-pool exhaustion when downstream services degrade.
- **Eliminates Fear of Outages:** Shifts organizational culture from reactive panic to confident, continuous resilience verification.

---

# 2. The Core Principles of Chaos Engineering

Chaos Engineering is **not** random destruction. It is an empirical science adhering to five foundational principles established by the original Netflix Chaos team:

```
+-------------------------------------------------------------------------------------------------------+
|                                    THE 5 PRINCIPLES OF CHAOS ENGINEERING                              |
+---------------------+-----------------------------+---------------------------------------------------+
| PRINCIPLE           | DEFINITION                  | OPERATIONAL SRE PRACTICE                          |
+---------------------+-----------------------------+---------------------------------------------------+
| **1. Steady State** | Measure normal systemic     | Define quantifiable SLIs: Request Rate, Error     |
|                     | behavior using metrics      | Rate (5xx < 0.1%), and P99 Latency (< 250ms).     |
| **2. Real-World**   | Simulate plausible failures | Inject hardware crashes, network latency jitter,  |
| **Events**          | that happen in production   | packet corruption, and disk exhaustion.           |
| **3. Production**   | Run experiments in live     | Production traffic has unique concurrency patterns|
| **Environments**    | production environments     | that cannot be replicated in staging.             |
| **4. Automate**     | Execute experiments         | Integrate chaos experiments into continuous CI/CD |
| **Continuously**    | continuously, not once      | verification pipelines.                           |
| **5. Minimize**     | Contain impact and have an  | Scope experiments to small canary subsets; wire an|
| **Blast Radius**    | immediate abort mechanism   | automated kill switch to Prometheus error spikes. |
+---------------------+-----------------------------+---------------------------------------------------+
```

---

# 3. Fault Injection Primitives & Failure Domains

Chaos experiments target specific layers of the cloud infrastructure stack:

```mermaid
flowchart TD
    subgraph InfrastructureLayer ["1. Compute & Resource Faults"]
        NodeCrash["Node Drain / Kernel Panic"]
        CPUBurn["CPU Burn (100% Core Saturation)"]
        MemSpike["Memory Pressure (cgroup OOM Kill)"]
        DiskFill["Disk Exhaustion / Inode Saturation"]
    end

    subgraph NetworkLayer ["2. Network & Transport Faults"]
        NetLatency["Packet Latency (Inject 200ms Jitter)"]
        NetDrop["Packet Loss (Drop 15% of Inbound TCP)"]
        NetSplit["Network Partition (Split-Brain Isolation)"]
        DNSBlackhole["DNS Failure (NXDOMAIN / CoreDNS Delay)"]
    end

    subgraph ApplicationLayer ["3. Application & Protocol Faults"]
        HTTPError["HTTP 500 / 502 / 503 Injection"]
        ClockSkew["Time Chaos (NTP Clock Drift Simulation)"]
        JVMException["JVM Faults (Thread Deadlocks / GC Pauses)"]
    end

    classDef infra fill:#1a237e,stroke:#3949ab,stroke-width:2px,color:#fff;
    classDef net fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    classDef app fill:#4a148c,stroke:#7b1fa2,stroke-width:2px,color:#fff;
    class InfrastructureLayer infra;
    class NetworkLayer net;
    class ApplicationLayer app;
```

---

# 4. Open-Source Ecosystem & Tooling Landscape

```
+-------------------------------------------------------------------------------------------------------+
|                                    CHAOS ENGINEERING TOOLING MATRIX                                   |
+---------------------+-----------------------------+-----------------------------+---------------------+
| TOOL                | ARCHITECTURE                | ADVANTAGES                  | BEST FIT            |
+---------------------+-----------------------------+-----------------------------+---------------------+
| **Chaos Mesh**      | Kubernetes-native CRDs      | **100% Open Source (CNCF)**;| Kubernetes platforms|
| *(Recommended)*     | daemonset + eBPF injection  | rich UI; fine-grained scope;| & cloud-native SRE  |
| **LitmusChaos**     | Kubernetes Operator & Hub   | CNCF Graduate; large catalog| Enterprise multi-K8s|
|                     | with ChaosCenter Web UI     | of pre-made experiments     | workflow governance |
| **Toxiproxy**       | TCP Proxy written in Go     | Lightweight; programmable   | Unit / Integration  |
|                     | for testing network faults  | via REST API in unit tests  | testing microservices|
| **Gremlin**         | Commercial Agent + SaaS     | Turnkey enterprise security;| Non-K8s legacy bare |
|                     | Control Plane               | certified compliance audits | metal / VM estates  |
+---------------------+-----------------------------+-----------------------------+---------------------+
```

---

# 5. Chaos Mesh Architecture on Kubernetes

Chaos Mesh integrates directly into the Kubernetes control plane using Custom Resource Definitions (CRDs):

```mermaid
flowchart TD
    SRE["SRE / CI Pipeline (kubectl apply -f chaos.yaml)"] --> API["kube-apiserver"]
    
    subgraph ChaosControlPlane ["Chaos Mesh Control Plane"]
        Controller["chaos-controller-manager\n(Reconciles Chaos CRDs & Schedules Faults)"]
        WebUI["Chaos Dashboard (Web UI & Audit)"]
    end

    subgraph K8sNodes ["Physical / Cloud Kubernetes Nodes"]
        Daemon1["chaos-daemon (DaemonSet: Node 01)\n- Injects Linux tc/iptables\n- Attaches eBPF probes\n- Manipulates cgroups"]
        Daemon2["chaos-daemon (DaemonSet: Node 02)\n- Injects Linux tc/iptables\n- Attaches eBPF probes\n- Manipulates cgroups"]

        Pod1["Target App Pod A"]
        Pod2["Target App Pod B"]
    end

    API <--> Controller
    Controller -->|gRPC commands| Daemon1 & Daemon2
    Daemon1 -->|Direct Kernel Manipulation| Pod1
    Daemon2 -->|Direct Kernel Manipulation| Pod2

    classDef cp fill:#1a237e,stroke:#3949ab,stroke-width:2px,color:#fff;
    classDef node fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    class ChaosControlPlane cp;
    class K8sNodes node;
```

### How `chaos-daemon` Injects Faults without Modifying Application Code
- **Network Latency & Loss:** Manipulates Linux Traffic Control (`tc`) queues and netem (Network Emulation) directly inside the target Pod's network namespace.
- **HTTP / gRPC Faults:** Attaches an eBPF program to Linux kernel socket buffers to intercept and rewrite HTTP return codes in flight.
- **I/O Latency:** Injects delays at the Virtual File System (VFS) layer using dynamic system-call hooking.

---

# 6. Designing Chaos Experiments: The 6-Step Scientific Method

```mermaid
flowchart TD
    Step1["Step 1: Baseline Steady State\n(Verify normal P99 latency < 200ms and Error Rate < 0.1%)"]
    Step2["Step 2: Formulate Falsifiable Hypothesis\n('If 50% of Payment Pods die, API success remains 100%')"]
    Step3["Step 3: Define Blast Radius & Safety Bounds\n(Limit experiment strictly to staging namespace, max 2 minutes)"]
    Step4["Step 4: Execute Fault Injection\n(Apply Chaos Mesh manifest)"]
    Step5["Step 5: Verify Hypothesis against SLIs\n(Did Circuit Breakers catch the latency? Did HPA scale?)"]
    Step6["Step 6: Blameless Post-Mortem & Fix\n(Patch timeouts, increase replicas, re-run experiment)"]

    Step1 --> Step2 --> Step3 --> Step4 --> Step5 --> Step6

    classDef step fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class Step1,Step2,Step3,Step4,Step5,Step6 step;
```

---

# 7. Blast Radius Containment & The "Emergency Abort Button"

> [!CAUTION]
> **CRITICAL SRE SAFETY RULE: Never Run Chaos without an Automated Abort Mechanism!**
> If an experiment degrades production beyond acceptable thresholds, an automated kill switch must instantly restore the system to steady state.

```mermaid
sequenceDiagram
    autonumber
    actor SRE as SRE Chaos Controller
    participant Engine as Chaos Mesh Engine
    participant App as Production Workload
    participant Prom as Prometheus Monitoring

    SRE->>Engine: Start Network Latency Experiment (200ms delay)
    Engine->>App: Injects network delay via tc netem
    App->>Prom: Emits HTTP metrics (Error rate climbs to 1.8%)
    Note over Prom,Engine: Automated Emergency Abort Loop
    Prom->>Engine: ALERT: Error Rate > 1.0% threshold breached!
    Engine->>App: INSTANT ABORT: Clears Linux tc rules in < 500ms
    App-->>SRE: System restored to normal steady state!
```

---

# 8. Continuous Chaos in CI/CD Pipelines

Move resilience verification left into the deployment lifecycle:

```yaml
# GitHub Actions Continuous Chaos Verification Step
- name: Deploy Feature Branch to Staging
  run: helm upgrade --install payment-api ./charts/payment-api

- name: Execute 60-Second Network Latency Chaos Experiment
  run: |
    kubectl apply -f tests/chaos/staging-network-latency.yaml
    # Run automated synthetic traffic load test while chaos is active
    k6 run tests/load/checkout-load-test.js

- name: Assert Zero HTTP 500 Errors During Chaos
  run: |
    ERROR_COUNT=$(curl -s http://prometheus:9090/api/v1/query?query='sum(rate(http_requests_total{status="500"}[1m]))' | jq -r '.data.result[0].value[1]')
    if [ "$ERROR_COUNT" -gt "0" ]; then
      echo "Resilience Gate Failed! Circuit breaker did not catch latency!"
      exit 1
    fi
```

---

# 9. Complete Production Chaos Manifests

Below are production-ready Kubernetes Custom Resources for Chaos Mesh demonstrating network degradation, pod termination, and HTTP error injection.

### 1. Cross-Availability Zone Network Latency & Jitter (`NetworkChaos`)
```yaml
apiVersion: chaos-mesh.org/v1alpha1
kind: NetworkChaos
metadata:
  name: simulate-cross-az-latency
  namespace: production
spec:
  action: delay
  mode: all
  selector:
    namespaces:
      - production
    labelSelectors:
      app.kubernetes.io/name: payment-service
  delay:
    latency: "250ms"
    jitter: "50ms"
    correlation: "25"
  duration: "5m"
  scheduler:
    cron: "@every 6h" # Runs continuously every 6 hours
```

### 2. Random Pod Failure & Eviction (`PodChaos`)
```yaml
apiVersion: chaos-mesh.org/v1alpha1
kind: PodChaos
metadata:
  name: random-worker-pod-kill
  namespace: production
spec:
  action: pod-kill
  mode: fixed
  value: "1" # Randomly terminates exactly 1 pod in the pool
  selector:
    namespaces:
      - production
    labelSelectors:
      app.kubernetes.io/name: order-processor
  duration: "10m"
```

### 3. Upstream HTTP 500 Error Injection (`HTTPChaos`)
```yaml
apiVersion: chaos-mesh.org/v1alpha1
kind: HTTPChaos
metadata:
  name: inject-500-on-billing-api
  namespace: production
spec:
  mode: all
  selector:
    namespaces:
      - production
    labelSelectors:
      app.kubernetes.io/name: api-gateway
  target: Request
  port: 8080
  path: "/v1/billing/*"
  method: POST
  actions:
    abort: true
    status: 500
  duration: "3m"
```

---

# 10. Hands-On Implementation Lab

Test Kubernetes chaos experiments locally using `kind` and Chaos Mesh.

### Step 1: Bootstrap Multi-Node Cluster
```bash
kind create cluster --name chaos-lab --image kindest/node:v1.28.0
```

### Step 2: Install Chaos Mesh via Helm
```bash
helm repo add chaos-mesh https://charts.chaos-mesh.org
helm repo update

# Install with local Docker runtime compatibility
helm install chaos-mesh chaos-mesh/chaos-mesh \
  --namespace=chaos-mesh \
  --create-namespace \
  --set chaosDaemon.runtime=containerd \
  --set chaosDaemon.socketPath=/run/containerd/containerd.sock \
  --version 2.6.2
```

### Step 3: Deploy Resilient Target Workload
```yaml
# app.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: resilient-web
  namespace: default
spec:
  replicas: 3
  selector:
    matchLabels:
      app: resilient-web
  template:
    metadata:
      labels:
        app: resilient-web
    spec:
      containers:
        - name: web
          image: hashicorp/http-echo:0.2.3
          args: ["-text=SYSTEM HEALTHY"]
          ports:
            - containerPort: 5678
```
```bash
kubectl apply -f app.yaml
```

### Step 4: Inject Latency and Measure Steady State
```bash
# Inject 500ms network delay into all web pods
cat <<EOF | kubectl apply -f -
apiVersion: chaos-mesh.org/v1alpha1
kind: NetworkChaos
metadata:
  name: web-delay
  namespace: default
spec:
  action: delay
  mode: all
  selector:
    namespaces: [default]
    labelSelectors: {app: resilient-web}
  delay: {latency: "500ms"}
  duration: "3m"
EOF

# Measure response latency using curl (Jumps from 2ms to 502ms!)
kubectl port-forward svc/resilient-web 8080:5678 &
curl -w "Response Time: %{time_total}s\n" http://localhost:8080
```

### Step 5: Clean Up
```bash
kubectl delete networkchaos web-delay
kind delete cluster --name chaos-lab
```

---

# 11. Network Partitioning & Split-Brain Triage

A **Network Partition** occurs when cluster nodes can no longer communicate across network boundaries, threatening distributed consensus (Raft / Paxos).

```mermaid
flowchart LR
    subgraph QuorumMajority ["Majority Partition (2 Nodes)"]
        Node1["Node 01 (etcd Leader)"]
        Node2["Node 02 (etcd Follower)"]
        Node1 <--> Node2
        StatusMaj["Maintains Quorum (2/3 Nodes)\nCAN PROCEED WITH WRITES"]
    end

    subgraph SeveredNetwork ["Broken Network Partition Link (Split-Brain)"]
        Wall["❌ Network Cut (Chaos Mesh Partition)"]
    end

    subgraph QuorumMinority ["Minority Partition (1 Node)"]
        Node3["Node 03 (etcd Follower)"]
        StatusMin["Loses Quorum (1/3 Nodes)\nMUST REJECT ALL WRITES!"]
    end

    Node2 -.-> Wall
    Wall -.-> Node3

    classDef maj fill:#1b5e20,stroke:#43a047,stroke-width:2px,color:#fff;
    classDef min fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    class QuorumMajority maj;
    class QuorumMinority min;
```
*Chaos verification ensures that minority nodes cleanly reject writes instead of accepting writes that lead to permanent data corruption.*

---

# 12. Database Failover & Disk Stress

Database replication fails in unexpected ways under load:
1. **Primary Node Hard Kill:** Simulates an ungraceful hardware power cut during an active transaction surge. Measures how many seconds PostgreSQL or Redis takes to elect a new primary.
2. **Disk Latency Injection:** Injects 100ms write delays onto database write-ahead log (WAL) volumes to test if connection pools cleanly backpressure instead of deadlocking application threads.

---

# 13. Resiliency Patterns: Circuit Breakers & Backoff

Chaos engineering proves whether your architectural resilience patterns actually work:

```mermaid
flowchart LR
    Client["Client Request"] --> CB{"Circuit Breaker State?"}
    
    CB -->|CLOSED (Healthy)| Service["Call Downstream Microservice"]
    CB -->|OPEN (Under Chaos Faults)| Fallback["Fast-Fail Fallback (Return Cached Data in 2ms)"]
    CB -->|HALF-OPEN (Testing Recovery)| Probe["Send 1 Canary Probe Request"]

    classDef cb fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class Client,CB,Service,Fallback,Probe cb;
```

- **Exponential Backoff with Jitter:** Prevents the "Thundering Herd" problem where 10,000 clients retry failed requests at the exact same millisecond.
- **Bulkheads:** Isolates thread pools so a failure in the recommendation engine cannot consume the thread pool needed for checkout.

---

# 14. Observability & SLO Telemetry Verification

A chaos experiment is invalid without observability correlation:

```promql
# Prometheus Query: Verify Error Rate Remains Below SLO Threshold During Chaos
sum(rate(http_requests_total{status=~"5.."}[1m])) 
/ 
sum(rate(http_requests_total[1m])) * 100
```
- **Grafana Annotations:** Configure Chaos Mesh to emit automated Grafana annotations marking the exact start and end timestamps of experiments directly onto production dashboards.

---

# 15. Troubleshooting & Incident Response Runbook

```mermaid
flowchart TD
    Error["Chaos Experiment Failure"] --> Type{Failure State?}

    Type -->|CHAOS EXPERIMENT STUCK / WON'T STOP| St1["Fix: Delete Finalizers on Chaos CRD:\nkubectl patch networkchaos <name> -p '{\"metadata\":{\"finalizers\":[]}}' --type=merge"]
    Type -->|UNINTENDED BLAST RADIUS LEAK| St2["Fix: Check labelSelector specificity; ensure namespace scope is strictly locked"]
    Type -->|IPTABLES / TC CORRUPTION ON NODE| St3["Fix: Restart chaos-daemon pod on the affected worker node"]

    classDef root fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef diag fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class Error root;
    class St1,St2,St3 diag;
```

---

# 16. Enterprise GameDay Operations

A **GameDay** is a planned, cross-functional exercise where teams inject realistic failures into systems to test technology, monitoring, and human on-call incident response:

```
+-------------------------------------------------------------------------------------------------------+
|                                        GAMEDAY ROLE ASSIGNMENTS                                       |
+---------------------+-----------------------------+---------------------------------------------------+
| ROLE                | RESPONSIBILITY              | OPERATIONAL SRE TASK                              |
+---------------------+-----------------------------+---------------------------------------------------+
| **Chaos Commander** | Overall exercise supervisor | Maintains blast radius control; holds the Abort   |
|                     |                             | Button; approves fault injection.                 |
| **Master of Disaster| Fault injector              | Applies Chaos Mesh YAML manifests; monitors the   |
|                     |                             | failure injection state.                          |
| **Incident On-Call**| Blind Responder             | Does NOT know what failure was injected; must use |
|                     |                             | standard Grafana/logs to diagnose & mitigate.     |
| **Scribe**          | Historian / Documenter      | Records exact timelines, alert firing latency, and|
|                     |                             | team communications for the post-mortem.          |
+---------------------+-----------------------------+---------------------------------------------------+
```

---

# 17. Multi-AZ Cloud Infrastructure Chaos

Test whether your AWS/Azure architecture tolerates an entire datacenter loss using **AWS Fault Injection Service (FIS)**:
- **Blackhole Route Tables:** Sever all traffic routing through a specific subnet.
- **Terminate Multi-AZ NAT Gateways:** Test if outbound API calls fail over to secondary availability zone gateways.

---

# 18. Architectural Comparison: Chaos Mesh vs. Gremlin

```
+-------------------------------------------------------------------------------------------------------+
|                                    CHAOS PLATFORM COMPARISON MATRIX                                   |
+---------------------+-----------------------------+-----------------------------+---------------------+
| ATTRIBUTE           | CHAOS MESH                  | LITMUSCHAOS                 | GREMLIN             |
+---------------------+-----------------------------+-----------------------------+---------------------+
| License             | **100% Open Source (CNCF)** | CNCF Graduate               | Commercial SaaS     |
| Kubernetes Native   | **First-Class CRDs**        | First-Class CRDs            | Agent-based Daemon  |
| Kernel Injection    | **eBPF + Traffic Control**  | Pumba / Containerd APIs     | Proprietary driver  |
| Non-K8s Support     | Basic Physical Machine agent| Moderate                    | **Extensive (Bare Metal)**|
| Cost                | **Free / Open Source**      | Free / Enterprise tiers     | Expensive per-node  |
+---------------------+-----------------------------+-----------------------------+---------------------+
```

---

# 19. Common Mistakes & Anti-Patterns

| Anti-Pattern | SRE Failure Mode | Architectural Fix |
| :--- | :--- | :--- |
| **Running Chaos Without Steady State** | You break things randomly with zero quantifiable data. | Define strict Prometheus SLI baselines before injection. |
| **Testing in Production First** | Causes immediate customer-facing outages and brand damage. | Progress through Dev ➔ Staging ➔ Canaries ➔ Production. |
| **No Emergency Stop Switch** | An experiment cascades out of control with no quick rollback. | Configure automated abort hooks wired to error thresholds. |
| **Blaming Engineers for Failures** | Destroys psychological safety and stops learning. | Treat every failure as an architectural victory that was caught early. |

---

# 20. SRE Production Readiness Checklist for Chaos

Before executing chaos experiments in production environments:

```
+----------------------------------------------------------------------------------------------------+
|                           SRE CHAOS ENGINEERING PRODUCTION READINESS GATE                          |
+----------------------------------------------------------------------------------------------------+
```

### 1. Safety & Blast Radius Containment
- [ ] Emergency Abort Button is tested and verified to restore steady state in < 5 seconds.
- [ ] Experiment is strictly scoped using namespace and label selectors.
- [ ] Experiment duration is locked with a hard timeout ceiling (≤ 5 minutes).

### 2. Observability & Steady-State Baselines
- [ ] Steady-state SLIs (P99 Latency, HTTP Error Rates) are actively tracked in real-time dashboards.
- [ ] Automated Grafana annotations are configured to mark chaos injection windows.
- [ ] Alerts in PagerDuty/Slack are monitored to benchmark real-world Time To Detect (TTD).

### 3. Cultural Alignment & Approvals
- [ ] On-call SREs and incident commanders are notified prior to scheduled GameDays.
- [ ] A dedicated Scribe is assigned to document timeline events and lessons learned.
