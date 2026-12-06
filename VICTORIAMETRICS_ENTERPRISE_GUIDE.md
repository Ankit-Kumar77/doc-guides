# VictoriaMetrics & vmagent — Architecture, High-Cardinality TSDB, Ingestion Pipelines & Enterprise Production Operations

> **Document Metadata**
> - **Author:** Principal Site Reliability Engineer (SRE) & Metric Infrastructure Architect
> - **Target Audience:** Platform Engineers, SREs, Monitoring Engineers, Infrastructure Architects
> - **Status:** Approved / Enterprise Production Standard
> - **Target Engine:** VictoriaMetrics v1.95+ / vmagent v1.95+ (Cluster & Single-Node)
> - **Confluence Space:** Infrastructure Architecture / Platform Engineering / Metric Systems

---

## Executive Summary & Document Map

VictoriaMetrics is an ultra-high-performance, cost-effective, and scalable open-source Time Series Database (TSDB) and monitoring solution. Built as a drop-in replacement for Prometheus, it provides 10x higher compression (ZSTD), sub-second query latency on multi-billion datapoint datasets, and horizontal scalability via clustered components (`vmstorage`, `vminsert`, `vmselect`), decoupled ingestion forwarders (`vmagent`), and dedicated alerting engines (`vmalert`).

```
       +---------------------------------------------------------------------------------+
       |                                   DOCUMENT MAP                                  |
       +---------------------------------------------------------------------------------+
       | 1. Executive Overview & Problem        | 11. Deduplication & Downsampling       |
       | 2. Time-Series TSDB Fundamentals       | 12. Storage Compaction & ZSTD Engine   |
       | 3. Architecture: Single-Node vs Cluster| 13. Multi-Tenancy & vmauth Security    |
       | 4. vmagent: The Universal Scraper/Agent| 14. Prometheus Migration & vmctl Tools |
       | 5. Multi-Protocol Ingestion (OTLP/Prom)| 15. Kubernetes VictoriaMetrics Operator|
       | 6. MetricsQL vs. Standard PromQL       | 16. Troubleshooting & Incident Runbook |
       | 7. vmalert: Alerting & Recording Rules | 17. High Throughput & Sizing Benchmarks|
       | 8. High-Cardinality Indexing Engine    | 18. Comparison: VM vs Thanos vs Mimir  |
       | 9. Production Cluster Manifests        | 19. Common Mistakes & Anti-Patterns    |
       | 10. Hands-On Implementation Lab (Docker)| 20. SRE Production Readiness Checklist |
       +---------------------------------------------------------------------------------+
```

---

# 1. Executive Overview

### The Prometheus Scalability Bottleneck
Prometheus revolutionized cloud-native monitoring, but at enterprise scale (millions of metrics/second and multi-year retention), standard vanilla Prometheus clusters collapse under specific structural limits:
1. **The RAM OOM Spiral:** Prometheus stores the active chunk index in memory. When a microservice deployment triggers a "high cardinality explosion" (millions of new dynamic label combinations), Prometheus consumes all available node RAM and crashes (`OOMKilled`).
2. **Slow Startup Compaction:** A crashed Prometheus instance must replay hours of Write-Ahead Logs (WAL) upon reboot, taking 30–60 minutes to recover while metric gaps accumulate.
3. **Complex Clustering Workarounds:** Scaling Prometheus horizontally requires bolting on complex sidecars, object storage query federations, and compaction daemons (e.g., Thanos, Cortex), dramatically increasing operational failure domains.

```mermaid
flowchart TD
    subgraph PrometheusPain ["The Prometheus Scaling Wall"]
        Prom["Prometheus Node"] -->|Heavy RAM Usage| OOM["OOM Crash on High Cardinality"]
        Prom -->|WAL Replay| Lag["45-Min Recovery Restart"]
        Prom -->|Add-ons Needed| ThanosHell["Thanos / Cortex Sidecar Complexity"]
    end

    subgraph VMSolution ["The VictoriaMetrics Architecture"]
        vmagent["vmagent (Lightweight Scraper / Edge Buffer)"] -->|Persistent On-Disk Buffer| RemoteWrite["High-Speed Stream Ingestion"]
        RemoteWrite --> Cluster["VictoriaMetrics Cluster\n(Decoupled vminsert -> vmstorage -> vmselect)"]
        Cluster --> Storage["ZSTD Compressed MergeTree\n(10x Compression vs Prom)"]
    end

    classDef bad fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef good fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class PrometheusPain bad;
    class VMSolution good;
```

### Core Problems Solved by VictoriaMetrics
- **Extreme Memory Efficiency:** Uses up to **10x less RAM** than Prometheus for identical metric volumes.
- **Superior ZSTD Compression:** Requires only **0.4 to 1.5 bytes per datapoint** (compared to 2–3 bytes in Prometheus), cutting disk storage requirements by up to 80%.
- **Edge Buffering via `vmagent`:** If the central database is unreachable or under maintenance, `vmagent` buffers metrics to a local disk queue and streams them automatically upon reconnection with zero data loss.
- **Native Multi-Tenancy:** Supports thousands of isolated tenants (`accountID:projectID`) out of the box.

---

# 2. Time-Series TSDB Fundamentals

A time-series datapoint consists of an exact metric name, a set of key-value label dimensions, a Unix timestamp, and a 64-bit floating-point value:

$$\text{Datapoint} = \Big(\{\text{\_\_name\_\_} = \text{"http\_requests\_total"}, \text{method} = \text{"POST"}, \text{status} = \text{"500"}\},\ t = 1700000000000,\ v = 142.0\Big)$$

### High Cardinality Explained
**Cardinality** is the total number of unique time-series generated by label combinations:

$$\text{Total Active Series} = \prod_{i=1}^{N} \text{UniqueValues}(\text{Label}_i)$$

If a developer mistakenly attaches `user_id` (1,000,000 users) or `order_uuid` (10,000,000 orders) to a metric label, cardinality explodes exponentially. Traditional TSDBs run out of RAM trying to maintain inverted string indexes in memory. VictoriaMetrics handles this by streaming time-series index generation to disk using LSM-tree-like architectures.

---

# 3. Architecture: Single-Node vs. Cluster

VictoriaMetrics ships in two operational formats depending on ingestion throughput:

```
+-------------------------------------------------------------------------------------------------------+
|                                  SINGLE-NODE vs. CLUSTER TOPOLOGY                                     |
+---------------------+---------------------------------------+-----------------------------------------+
| DIMENSION           | VICTORIAMETRICS SINGLE-NODE           | VICTORIAMETRICS CLUSTER                 |
+---------------------+---------------------------------------+-----------------------------------------+
| Architecture        | Single standalone binary (`victoria-metrics`)| Decoupled microservices (`vminsert`,    |
|                     | containing ingestion, storage, query  | `vmstorage`, `vmselect`)                |
| Ingestion Ceiling   | Up to **1,000,000 metrics/second**    | **Tens of millions of metrics/second**  |
| Operational Burden  | Zero external dependencies; single disk| Requires Kubernetes / network setup     |
| Scaling Model       | Vertical (Scale CPU, RAM, Disk)       | Independent horizontal scaling per layer|
| Multi-Tenancy       | Single tenant default                 | Built-in multi-tenant URL routing       |
+---------------------+---------------------------------------+-----------------------------------------+
```

### Clustered Microservice Architecture

```mermaid
flowchart TD
    subgraph IngestionEdge ["Edge Ingestion Tier"]
        vmagent1["vmagent (Region US-East)"]
        vmagent2["vmagent (Region EU-West)"]
        PromScrape["Native Prometheus RemoteWrite"]
    end

    subgraph IngestionProxy ["Ingress / Routing Tier"]
        vminsert1["vminsert (Stateless)"]
        vminsert2["vminsert (Stateless)"]
    end

    subgraph StorageTier ["Storage Tier (Stateful & Replicated)"]
        vmstorage1["vmstorage 01\n(IndexDB + Data)"]
        vmstorage2["vmstorage 02\n(IndexDB + Data)"]
        vmstorage3["vmstorage 03\n(IndexDB + Data)"]
    end

    subgraph QueryTier ["Query & Analysis Tier"]
        vmselect1["vmselect (Stateless Query Engine)"]
        vmselect2["vmselect (Stateless Query Engine)"]
    end

    subgraph Consumers ["Visualization & Alerting"]
        Grafana["Grafana Dashboards"]
        vmalert["vmalert (Rule Evaluator)"]
    end

    vmagent1 & vmagent2 & PromScrape -->|Consistent Hashing| vminsert1 & vminsert2
    vminsert1 & vminsert2 -->|Distributes Datapoints| vmstorage1 & vmstorage2 & vmstorage3
    vmselect1 & vmselect2 -->|Queries Parts in Parallel| vmstorage1 & vmstorage2 & vmstorage3
    Grafana & vmalert -->|HTTP PromQL API| vmselect1 & vmselect2

    classDef edge fill:#1a237e,stroke:#3949ab,stroke-width:2px,color:#fff;
    classDef insert fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    classDef storage fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    classDef select fill:#4a148c,stroke:#7b1fa2,stroke-width:2px,color:#fff;
    class IngestionEdge edge;
    class IngestionProxy insert;
    class StorageTier storage;
    class QueryTier select;
```

- **`vminsert` (Stateless):** Receives ingested metrics, determines target `vmstorage` nodes using consistent hashing, and streams data concurrently.
- **`vmstorage` (Stateful):** Persists time-series metadata in `indexdb` and raw metric values in `data/small` and `data/big` partitions with ZSTD compression.
- **`vmselect` (Stateless):** Computes PromQL/MetricsQL queries across all `vmstorage` nodes, aggregates partial responses, and streams results to Grafana.

---

# 4. vmagent: The Universal Scraper & Forwarder

`vmagent` is a tiny, high-performance scraper designed to replace the heavyweight Prometheus server in edge networks, Kubernetes clusters, and IoT devices.

```mermaid
flowchart LR
    Targets["K8s Pods / Nodes / Endpoints"] -->|Scrapes (Prometheus configs)| vmagent["vmagent"]
    
    subgraph vmagentInternal ["vmagent Core Architecture"]
        Relabel["1. Relabeling Engine\n(drop, keep, replace labels)"]
        Buffer["2. Persistent Disk Buffer\n(-remoteWrite.tmpDataPath)"]
        Stream["3. Stream Parser & Compressor"]
    end

    vmagent --> Relabel --> Buffer --> Stream
    Stream -->|HTTPS remote_write| VMCluster["Central VictoriaMetrics Cluster"]
    Stream -.->|Network Drop / Maintenance| Spool["Safe Buffer to Local SSD (No Data Loss!)"]

    classDef agent fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    class vmagent,vmagentInternal agent;
```

### Why SREs Run `vmagent` Over Prometheus Agents
1. **Tiny Memory Footprint:** Consumes 4x–10x less RAM and CPU than a standard Prometheus instance.
2. **Persistent Disk-Backed Spooling:** If network connectivity drops or the destination cluster is down, `vmagent` automatically buffers metrics to local disk (configurable via `-remoteWrite.tmpDataPath`). Once the connection restores, it seamlessly drains the queue.
3. **Advanced Dynamic Relabeling:** Can drop high-cardinality debugging metrics before transmission, saving network bandwidth and downstream storage.

---

# 5. Data Ingestion Protocols & Interoperability

VictoriaMetrics is natively multilingual. You do not need bridge adapters:

```
+-------------------------------------------------------------------------------------------------------+
|                                    SUPPORTED INGESTION PROTOCOLS                                      |
+---------------------+-----------------------------------+---------------------------------------------+
| PROTOCOL            | ENDPOINT PATH                     | USE CASE                                    |
+---------------------+-----------------------------------+---------------------------------------------+
| **Prometheus RW**   | `/api/v1/write`                   | Standard Kubernetes, Prometheus, vmagent    |
| **OpenTelemetry**   | `/opentelemetry/api/v1/push`      | Direct OTLP/HTTP metric streaming           |
| **InfluxDB**        | `/write`                          | Drop-in replacement for InfluxDB line proto |
| **Graphite**        | `/graphite/metrics`               | Legacy enterprise infrastructure            |
| **JSON Line Stream**| `/api/v1/import`                  | Custom telemetry, bulk ETL data imports     |
+---------------------+-----------------------------------+---------------------------------------------+
```

---

# 6. MetricsQL vs. Standard PromQL

VictoriaMetrics fully supports standard PromQL, but enhances it with **MetricsQL**, eliminating common PromQL mathematical pitfalls:

```
+-------------------------------------------------------------------------------------------------------+
|                                     METRICSQL EXTENDED CAPABILITIES                                   |
+---------------------+---------------------------------------+-----------------------------------------+
| FEATURE             | STANDARD PROMQL                       | VICTORIAMETRICS METRICSQL               |
+---------------------+---------------------------------------+-----------------------------------------+
| Subqueries          | Cumbersome syntax `[1h:5m]`           | Clean, composable syntax                |
| Rate Calculation    | Drops spikes at range boundaries      | Smooth windowing with `rate()`          |
| String Filters      | Regex only                            | Substring matching `label:="exact"`     |
| Math across Ranges  | Limited rollup functions              | `range_median`, `range_quantile`,       |
|                     |                                       | `integrate`, `running_sum`              |
+---------------------+---------------------------------------+-----------------------------------------+
```

### MetricsQL Productivity Examples
```promql
# 1. Calculate P95 latency over 30 days without subquery overhead
histogram_quantile(0.95, sum(rate(http_request_duration_seconds_bucket[30d])) by (le))

# 2. Windowed running sum of network traffic
running_sum(rate(node_network_receive_bytes_total[5m]))

# 3. Clean string equality filter (faster than regex)
http_requests_total{handler:="/api/v1/checkout"}
```

---

# 7. vmalert: Alerting & Recording Rules

`vmalert` evaluates PromQL/MetricsQL rules against VictoriaMetrics and dispatches firing alerts to standard **Prometheus Alertmanager**:

```mermaid
flowchart LR
    Rules["Alerting & Recording Rules (.yaml)"] --> vmalert["vmalert Daemon"]
    vmalert -->|Queries metric state| vmselect["vmselect / VictoriaMetrics"]
    vmalert -->|Fires active alerts| AM["Prometheus Alertmanager"]
    AM --> PagerDuty["PagerDuty / Slack / Webhook"]

    classDef alert fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    class Rules,vmalert,AM,PagerDuty alert;
```

### Production Alert Rule Definition
```yaml
# rules/production_alerts.yml
groups:
  - name: InfrastructureAlerts
    rules:
      - alert: HostDiskFillingFast
        expr: predict_linear(node_filesystem_free_bytes[1h], 8 * 3600) < 0
        for: 15m
        labels:
          severity: critical
          tier: platform
        annotations:
          summary: "Host {{ $labels.instance }} disk predicted to fill in < 8 hours."
```

---

# 8. High-Cardinality Indexing Engine

Why doesn't VictoriaMetrics OOM on 100M active time-series?

```mermaid
flowchart TD
    subgraph IngestionStream ["Live Ingestion Stream"]
        DP["New Datapoint with 50 Labels"]
    end

    subgraph VM_TSDB ["VictoriaMetrics Storage Engine"]
        FastFilter["1. Per-Day Bloom Filter\n(Checks if series already exists in < 1 microsecond)"]
        TSID_Map["2. TSID Lookup Table\n(Maps labels to 64-bit integer ID)"]
        IndexDB["3. Part-Based IndexDB on Disk\n(LSM-Tree with Block Caching)"]
        DataParts["4. Compressed Metric Value Blocks\n(ZSTD Encoded Partitions)"]
    end

    DP --> FastFilter
    FastFilter -->|Known Series| TSID_Map --> DataParts
    FastFilter -->|New Series| IndexDB --> TSID_Map --> DataParts

    classDef tsdb fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    class VM_TSDB,FastFilter,TSID_Map,IndexDB,DataParts tsdb;
```

1. **Daily Inverted Indexes:** Indexes are partitioned by day. Searching recent metrics only queries the current day's index, preventing index bloat.
2. **TSID Generation:** Every unique time-series is assigned a deterministic 64-bit internal ID (`TSID`). Values are stored purely by `TSID + Timestamp + Float64`, bypassing expensive string lookups during writes.
3. **MergeTree Architecture:** Background worker threads continuously merge small parts into larger compressed blocks on disk, mimicking ClickHouse/LSM principles.

---

# 9. Complete Production Cluster & vmagent Manifests

Below is a production-grade Kubernetes manifest using raw Deployments/StatefulSets demonstrating how to run clustered VictoriaMetrics with `vmagent`.

```yaml
# 1. State-Preserving Storage Tier (vmstorage)
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: vmstorage
  namespace: monitoring
spec:
  serviceName: vmstorage-headless
  replicas: 2
  selector:
    matchLabels:
      app: vmstorage
  template:
    metadata:
      labels:
        app: vmstorage
    spec:
      containers:
        - name: vmstorage
          image: victoriametrics/vmstorage:v1.95.1-cluster
          args:
            - "-storageDataPath=/vmstorage-data"
            - "-retentionPeriod=12m"
            - "-memory.allowedPercent=60"
          ports:
            - name: vminsert-port
              containerPort: 8400
            - name: vmselect-port
              containerPort: 8401
          volumeMounts:
            - name: storage
              mountPath: /vmstorage-data
  volumeClaimTemplates:
    - metadata:
        name: storage
      spec:
        accessModes: [ "ReadWriteOnce" ]
        resources:
          requests:
            storage: 250Gi
---
# 2. Ingestion Routing Tier (vminsert)
apiVersion: apps/v1
kind: Deployment
metadata:
  name: vminsert
  namespace: monitoring
spec:
  replicas: 2
  selector:
    matchLabels:
      app: vminsert
  template:
    metadata:
      labels:
        app: vminsert
    spec:
      containers:
        - name: vminsert
          image: victoriametrics/vminsert:v1.95.1-cluster
          args:
            - "-storageNode=vmstorage-0.vmstorage-headless:8400"
            - "-storageNode=vmstorage-1.vmstorage-headless:8400"
            - "-replicationFactor=2"
          ports:
            - name: http
              containerPort: 8480
---
# 3. Query Tier (vmselect)
apiVersion: apps/v1
kind: Deployment
metadata:
  name: vmselect
  namespace: monitoring
spec:
  replicas: 2
  selector:
    matchLabels:
      app: vmselect
  template:
    metadata:
      labels:
        app: vmselect
    spec:
      containers:
        - name: vmselect
          image: victoriametrics/vmselect:v1.95.1-cluster
          args:
            - "-storageNode=vmstorage-0.vmstorage-headless:8401"
            - "-storageNode=vmstorage-1.vmstorage-headless:8401"
            - "-dedup.minScrapeInterval=30s"
          ports:
            - name: http
              containerPort: 8481
```

---

# 10. Hands-On Implementation Lab

Test `vmagent` local buffering and network resilience using Docker Compose.

### Step 1: Docker Compose Lab (`docker-compose.yml`)
```yaml
version: '3.8'

services:
  # VictoriaMetrics Single-Node Server
  victoriametrics:
    image: victoriametrics/victoria-metrics:v1.95.1
    ports:
      - "8428:8428"
    volumes:
      - vmdata:/victoria-metrics-data

  # vmagent Edge Scraper
  vmagent:
    image: victoriametrics/vmagent:v1.95.1
    ports:
      - "8429:8429"
    volumes:
      - ./vmagent.yml:/etc/vmagent.yml
      - vmagent-buffer:/vmagent-remotewrite-data
    command:
      - "-promscrape.config=/etc/vmagent.yml"
      - "-remoteWrite.url=http://victoriametrics:8428/api/v1/write"
      - "-remoteWrite.tmpDataPath=/vmagent-remotewrite-data"

volumes:
  vmdata:
  vmagent-buffer:
```

### Step 2: Configure Scrape Targets (`vmagent.yml`)
```yaml
global:
  scrape_interval: 5s

scrape_configs:
  - job_name: 'vmagent-internal'
    static_configs:
      - targets: ['localhost:8429']

  - job_name: 'victoriametrics-internal'
    static_configs:
      - targets: ['victoriametrics:8428']
```

### Step 3: Run Lab and Simulate Network Outage
```bash
# 1. Launch environment
docker compose up -d

# 2. Verify metrics are arriving in VictoriaMetrics UI
# Open browser to http://localhost:8428/vmui and execute:
# up

# 3. Simulate Network Outage: STOP the central database
docker compose stop victoriametrics

# 4. Observe vmagent logs (It automatically switches to disk queue buffering!)
docker compose logs -f vmagent
# Logs indicate: "remote storage is unreachable; buffering data to /vmagent-remotewrite-data"

# 5. Bring database back online after 2 minutes
docker compose start victoriametrics

# 6. Verify vmagent drains the disk queue with ZERO metric gaps!
```

### Step 4: Cleanup
```bash
docker compose down -v
```

---

# 11. Deduplication & Downsampling

When running redundant `vmagent` pairs scraping identical targets for High Availability, identical datapoints arrive at the database.

Enable automatic deduplication on `vmselect` or `vmstorage`:
```bash
-dedup.minScrapeInterval=30s
```
*If two datapoints for the same time-series have timestamps within 30 seconds of each other, VictoriaMetrics keeps only one, eliminating storage duplication.*

---

# 12. Storage Compaction & ZSTD Compression

VictoriaMetrics achieves up to **0.4 bytes/datapoint** through multi-stage encoding:
- **Timestamps:** Encoded using Double-Delta compression (captures regular intervals in just a few bits).
- **Float64 Values:** Encoded using XOR floating-point compression (similar to Gorilla TSDB).
- **Block Level:** Entire data parts are compressed using Facebook's high-speed **Zstandard (ZSTD)** algorithm.

---

# 13. Multi-Tenancy & vmauth Security

Clustered VictoriaMetrics provides native multi-tenancy encoded directly into URL paths:
```
http://vminsert:8480/insert/<accountID>/prometheus/api/v1/write
http://vmselect:8481/select/<accountID>/prometheus/api/v1/query
```
- Data for `accountID: 10` is strictly isolated from `accountID: 20` at the storage engine level.
- Deploy **`vmauth`** as an authentication reverse-proxy to validate JWT/BasicAuth tokens and route requests to the correct tenant ID automatically.

---

# 14. Prometheus Migration & Backfilling with `vmctl`

Migrating decades of historical Prometheus data to VictoriaMetrics requires zero downtime:

```bash
# Migrate 2 years of historical Prometheus TSDB data directly into VictoriaMetrics
vmctl prometheus \
  --prom-data-path=/var/lib/prometheus/metrics2/ \
  --vm-addr=http://victoriametrics:8428
```

---

# 15. Kubernetes Integration: VictoriaMetrics Operator

The **VictoriaMetrics Operator** provides Kubernetes Custom Resource Definitions (CRDs) that are 100% compatible with Prometheus Operator manifests (`ServiceMonitor`, `PodMonitor`):

```mermaid
flowchart TD
    SM["ServiceMonitor / PodMonitor CRD"] --> Operator["VictoriaMetrics Operator"]
    Operator --> Generate["Dynamically Generates vmagent Scrape Configurations"]
    Generate --> VMAgentPod["Running vmagent Fleet"]

    classDef k8s fill:#1565c0,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class SM,Operator,Generate,VMAgentPod k8s;
```

---

# 16. Troubleshooting & Incident Response Runbook

```mermaid
flowchart TD
    Incident["Metric System Alert"] --> Type{Failure Symptom?}

    Type -->|SLOW QUERIES / TIMEOUTS| QuerySlow["Fix: Increase -search.maxMemoryPerQuery, check for unbound regex"]
    Type -->|VMSTORAGE DISK FULL| DiskFull["Fix: Lower -retentionPeriod, expand PVC volume"]
    Type -->|VMAGENT DISK QUEUE FILLING| QueueSpool["Fix: Check network connectivity to vminsert or scale vminsert replicas"]
    Type -->|HIGH MEMORY ON VMSTORAGE| MemSpike["Fix: Set -memory.allowedPercent=60, check churn rate"]

    classDef root fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef diag fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class Incident root;
    class QuerySlow,DiskFull,QueueSpool,MemSpike diag;
```

### Critical Health & Diagnostic Queries
```promql
# 1. Total ingestion rate across the entire cluster
sum(rate(vm_rows_inserted_total[5m]))

# 2. Number of active time-series in index
sum(vm_cache_entries{type="indexdb/tsid"})

# 3. vmagent persistent disk buffer usage
vmagent_remotewrite_bytes_pending
```

---

# 17. High Throughput & Sizing Benchmarks

| Metric Ingestion Volume | Recommended Deployment | CPU / RAM Sizing | Storage (1 Month Retention) |
| :--- | :--- | :--- | :--- |
| **< 100,000 / sec** | Single-Node | 2 vCPU / 4 GB RAM | ~150 GB SSD |
| **1,000,000 / sec** | Clustered (2 storage nodes) | 8 vCPU / 16 GB RAM | ~1.5 TB SSD |
| **10,000,000+ / sec** | Clustered (6+ storage nodes) | 32 vCPU / 64 GB RAM | ~15 TB NVMe |

---

# 18. Architectural Comparison: VM vs. Thanos vs. Cortex/Mimir

```
+-------------------------------------------------------------------------------------------------------+
|                                    ENTERPRISE TSDB COMPARISON MATRIX                                  |
+---------------------+-----------------------------+-----------------------------+---------------------+
| ATTRIBUTE           | VICTORIAMETRICS             | THANOS                      | GRAFANA MIMIR       |
+---------------------+-----------------------------+-----------------------------+---------------------+
| Complexity          | **Low** (Single or 3 binaries)| **High** (Sidecar, Store...)| **High** (Microservices)|
| Memory Footprint    | **Lowest** (~1GB per 1M series)| Moderate                  | High                |
| Disk Compression    | **Best** (~0.4 - 1.2 bytes) | Standard (~1.5 - 2 bytes)   | Standard (~1.5 bytes)|
| PromQL Fidelity     | 100% + MetricsQL extensions | 100% standard               | 100% standard       |
| Buffering Agent     | Native `vmagent` disk queue | None (Relies on Prom)       | Grafana Alloy/Agent |
+---------------------+-----------------------------+-----------------------------+---------------------+
```

---

# 19. Common Mistakes & Anti-Patterns

| Anti-Pattern | Operational Risk | Architectural Fix |
| :--- | :--- | :--- |
| **No Disk Queue on vmagent** | Network glitches cause immediate metric loss. | Always specify `-remoteWrite.tmpDataPath=/path/to/buffer`. |
| **Omitting Deduplication** | High-Availability scraping doubles storage and skews rate counts. | Enable `-dedup.minScrapeInterval=30s` on query/storage layers. |
| **Unbounded Retention** | Silently fills storage disks, triggering read-only panics. | Explicitly configure `-retentionPeriod` (e.g., `6m`, `1y`). |
| **Running without S3 Backups** | Catastrophic node disk failure loses historical telemetry. | Schedule automated daily backups via `vmbackup` to S3/GCS. |

---

# 20. SRE Production Readiness Checklist

Before rolling VictoriaMetrics and `vmagent` into production:

```
+----------------------------------------------------------------------------------------------------+
|                         SRE VICTORIAMETRICS PRODUCTION READINESS GATE                              |
+----------------------------------------------------------------------------------------------------+
```

### 1. Ingestion & Edge Architecture
- [ ] `vmagent` runs with `-remoteWrite.tmpDataPath` on a persistent volume with at least 20GB headroom.
- [ ] Multiple `vmagent` instances scrape in HA with `-dedup.minScrapeInterval` active on `vmselect`.
- [ ] Ingestion traffic distributes across at least 2 stateless `vminsert` replicas.

### 2. Storage & Memory Sizing
- [ ] `-memory.allowedPercent=60` is set on `vmstorage` to prevent kernel OOM killer panics.
- [ ] Retention period is explicitly locked (`-retentionPeriod`).
- [ ] Disks run on high-IOPS NVMe SSDs (formatted ext4 or xfs).

### 3. High Availability & Disaster Recovery
- [ ] Clustered `vmstorage` runs with `-replicationFactor=2` across separate physical availability zones.
- [ ] Daily snapshots are automated using `vmbackup` to off-site object storage (AWS S3 / GCS).

### 4. Alerting & Governance
- [ ] `vmalert` evaluates rules with alert thresholds tuned to MetricsQL standards.
- [ ] Health endpoints (`/health`) are wired to Kubernetes liveness and readiness probes.
