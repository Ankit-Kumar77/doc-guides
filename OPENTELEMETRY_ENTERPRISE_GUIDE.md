# OpenTelemetry (OTel) — Architecture, Distributed Tracing, Collector Pipelines, Telemetry Engineering & Enterprise Production Operations

> **Document Metadata**
> - **Author:** Principal Site Reliability Engineer (SRE) & Observability Infrastructure Architect
> - **Target Audience:** Platform Engineers, SREs, Observability Engineers, Distributed Systems Architects, Backend Leads
> - **Status:** Approved / Enterprise Production Standard
> - **Specification Target:** OpenTelemetry v1.30+ (OTLP 1.0 / Collector v0.95+)
> - **Confluence Space:** Infrastructure Architecture / Platform Engineering / Observability & Telemetry

---

## Executive Summary & Document Map

OpenTelemetry (OTel) is the vendor-neutral, open-source CNCF standard for collecting, processing, and exporting telemetry data across modern distributed systems. By unifying the three pillars of observability (**Traces, Metrics, Logs**) plus shared contextual **Baggage** under a standardized API and protocol (OTLP), OpenTelemetry eliminates proprietary vendor agent sprawl and vendor lock-in.

```
       +---------------------------------------------------------------------------------+
       |                                   DOCUMENT MAP                                  |
       +---------------------------------------------------------------------------------+
       | 1. Executive Overview & Problem        | 11. Tail Sampling & Cost Optimization  |
       | 2. Core Signals: Traces, Metrics, Logs | 12. Metrics & Semantic Conventions     |
       | 3. Architecture: API vs SDK vs Collector| 13. Logging & Trace Correlation        |
       | 4. OTLP Protocol (gRPC / HTTP)         | 14. Security, PII Masking & Redaction  |
       | 5. OTel Collector Engine Deep Dive     | 15. Kubernetes Operator & Auto-Inject  |
       | 6. Collector Topologies (Agent/Gateway)| 16. Troubleshooting & Incident Runbook |
       | 7. Instrumentation: Auto vs Manual     | 17. High Throughput & Memory Tuning    |
       | 8. Context Propagation (W3C Headers)   | 18. Multi-Backend Interoperability     |
       | 9. Production Collector Pipeline YAML  | 19. Common Mistakes & Anti-Patterns    |
       | 10. Hands-On Implementation Lab (Docker)| 20. SRE Production Readiness Checklist |
       +---------------------------------------------------------------------------------+
```

---

# 1. Executive Overview

### The Enterprise Observability Nightmare
Before OpenTelemetry, organizations building microservices faced severe architectural traps:
1. **Proprietary Vendor Lock-in:** Codebases were littered with vendor-specific SDKs (Datadog, New Relic, Dynatrace, AppDynamics). Switching backends required rewrites of thousands of microservices.
2. **Agent Proliferation:** A single Kubernetes worker node frequently ran 4+ separate background daemons (Logstash/Fluentbit for logs, Prometheus node-exporter for metrics, Jaeger agent for traces, proprietary APM daemon).
3. **Siloed Telemetry:** Logs, metrics, and traces existed in isolated databases with zero correlation. Finding the exact log line corresponding to an HTTP 500 error in a distributed trace required manual timestamp matching.

```mermaid
flowchart TD
    subgraph TheOldWay ["The Legacy Nightmare (Vendor Lock-in & Agent Sprawl)"]
        AppOld["Microservice Code"] -->|Datadog SDK| DD_Agent["Datadog Agent"]
        AppOld -->|Prometheus Client| Prom_Agent["Prometheus Exporter"]
        AppOld -->|Logstash Forwarder| Log_Agent["Logstash Daemon"]
        DD_Agent --> DD_SaaS[("Datadog Cloud ($$$)")]
        Prom_Agent --> Prom_DB[("Self-Hosted Prometheus")]
        Log_Agent --> ES_Cluster[("Elasticsearch")]
    end

    subgraph TheOTelWay ["The OpenTelemetry Standard (Universal Telemetry Hub)"]
        AppOTel["Microservice (Single OTel API/SDK)"] -->|Standard OTLP (Port 4317)| OTel_Coll["OpenTelemetry Collector\n(Process, Filter, Sample, Mask PII)"]
        OTel_Coll -->|OTLP / Prom / Jaeger| AnyBackend["Any Backend Simultaneously\n(Grafana, Datadog, Prometheus, Jaeger, Tempo)"]
    end

    classDef bad fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef good fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class TheOldWay bad;
    class TheOTelWay good;
```

### Core Problems Solved by OpenTelemetry
- **Universal Instrumentation Standard:** Instrument once with the vendor-neutral OpenTelemetry API; export to any observability backend.
- **Unified Context:** Automatically injects `trace_id` and `span_id` across traces, metrics, and structured logs.
- **Edge Data Control:** The OpenTelemetry Collector acts as an edge processing proxy to sanitize sensitive PII, aggregate metrics, and perform tail-based sampling before egress bills explode.

---

# 2. Core Signals: Traces, Metrics, Logs & Baggage

```
+-------------------------------------------------------------------------------------------------------+
|                                    THE FOUR SIGNALS OF OPENTELEMETRY                                  |
+---------------------+---------------------------------------+-----------------------------------------+
| SIGNAL              | PRIMARY PURPOSE                       | CORE DATA STRUCTURE                     |
+---------------------+---------------------------------------+-----------------------------------------+
| **Traces**          | Request journey across microservices  | Spans (Trace ID, Span ID, Start/End,    |
|                     | showing latency bottlenecks & errors  | Attributes, Events, Links)              |
| **Metrics**         | Aggregated mathematical telemetry     | Counters, Gauges, Histograms with       |
|                     | over time (RPS, CPU, Memory, Latency) | key-value dimension attributes          |
| **Logs**            | Timestamped event records with        | Structured log record correlated via    |
|                     | context and arbitrary metadata        | `TraceId` and `SpanId` attributes       |
| **Baggage**         | User-defined key-value metadata passed| Distributed context across processes    |
|                     | along the trace path (e.g. AccountId) | (Not stored in telemetry by default)    |
+---------------------+---------------------------------------+-----------------------------------------+
```

### Anatomy of a Distributed Trace
A **Trace** is a Directed Acyclic Graph (DAG) of **Spans**, representing a single end-to-end request lifecycle:

```
[Trace ID: 4bf92f3577b34da6a3ce929d0e0e4736]
|
+-- [Root Span: HTTP GET /checkout] (Duration: 280ms)
    |
    +-- [Child Span: auth-service: ValidateToken] (Duration: 30ms)
    |
    +-- [Child Span: inventory-service: ReserveItems] (Duration: 85ms)
    |   |
    |   +-- [Internal Span: db: SELECT * FROM stock] (Duration: 42ms)
    |
    +-- [Child Span: payment-service: ProcessCharge] (Duration: 145ms) [ERROR: 502]
        +-- Event: { "exception.type": "ConnectionTimeout", "message": "Gateway timeout" }
```

---

# 3. Architecture: API vs. SDK vs. Semantic Conventions vs. Collector

Understanding the clear decoupling between OTel components is critical for building maintainable systems:

```mermaid
flowchart TD
    subgraph AppProcess ["Application Process Boundary"]
        AppCode["Application Business Logic"]
        OTel_API["1. OpenTelemetry API\n(Abstract interfaces, Tracer, Meter, Zero dependencies)"]
        OTel_SDK["2. OpenTelemetry SDK\n(Implementation, Batching, Samplers, Exporters)"]
        
        AppCode -->|Instruments via| OTel_API
        OTel_API -->|Implemented by| OTel_SDK
    end

    subgraph EdgeTier ["Telemetry Processing Boundary"]
        OTel_SDK -->|OTLP over gRPC / HTTP| Collector["3. OpenTelemetry Collector\n(Receivers -> Processors -> Exporters)"]
    end

    subgraph BackendTier ["Storage & Analytics Boundary"]
        Collector -->|Prometheus Remote Write| Mimir["Grafana Mimir / Prometheus"]
        Collector -->|OTLP| Tempo["Grafana Tempo / Jaeger"]
        Collector -->|OTLP / Elastic| Loki["Grafana Loki / OpenSearch"]
    end

    classDef app fill:#1a237e,stroke:#3949ab,stroke-width:2px,color:#fff;
    classDef coll fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    classDef back fill:#263238,stroke:#455a64,stroke-width:2px,color:#fff;
    class AppProcess app;
    class EdgeTier coll;
    class BackendTier back;
```

### 1. OpenTelemetry API
The abstract programming interface used inside application libraries. It contains **zero operational implementation** and zero heavy dependencies. If no SDK is registered at runtime, the API defaults to a zero-overhead `No-op` implementation.

### 2. OpenTelemetry SDK
The concrete implementation of the API. It manages memory buffers, batch processors, sampling algorithms (ParentBased, TraceIdRatioBased), resource attribution (Host IP, Pod Name, Container ID), and network exporters.

### 3. Semantic Conventions
Standardized naming rules for telemetry attributes. Instead of one developer naming an HTTP status code `http.status` and another naming it `status_code`, OTel Semantic Conventions mandate standard keys across all languages (e.g., `http.response.status_code`, `db.system`, `rpc.method`).

---

# 4. OTLP Protocol (OpenTelemetry Protocol)

OTLP is the purpose-built, high-performance serialization format and network protocol designed specifically for telemetry signals.

```
+-------------------------------------------------------------------------------------------------------+
|                                        OTLP TRANSPORT PROTOCOLS                                       |
+---------------------+-----------------------------+-----------------------------+---------------------+
| ATTRIBUTE           | OTLP/gRPC                   | OTLP/HTTP (Protobuf)        | OTLP/HTTP (JSON)    |
+---------------------+-----------------------------+-----------------------------+---------------------+
| Default Port        | **4317**                    | **4318**                    | **4318**            |
| Serialization       | Binary Protobuf             | Binary Protobuf             | JSON text payload   |
| Transport Engine    | HTTP/2 with Multiplexing    | HTTP/1.1 or HTTP/2          | HTTP/1.1 or HTTP/2  |
| Compression         | Gzip / Zstandard            | Gzip / Deflate              | Gzip / None         |
| Primary Use Case    | High-throughput Microservices| Serverless / Edge / Browser| Web UI / Debugging  |
+---------------------+-----------------------------+-----------------------------+---------------------+
```

---

# 5. OpenTelemetry Collector Deep Dive

The OpenTelemetry Collector is an ultra-fast, multi-tenant proxy daemon written in Go. Its internal pipeline operates strictly through four modular stages:

```mermaid
flowchart LR
    R["1. RECEIVERS\n(otlp, prometheus, filelog)"] --> P["2. PROCESSORS\n(memory_limiter, batch, attributes, tail_sampling)"]
    P --> E["3. EXPORTERS\n(otlp, prometheus, kafka, debug)"]
    Ext["EXTENSIONS\n(health_check, pprof, zpages)"] -.-> R & P & E

    classDef pipe fill:#0d47a1,stroke:#1976d2,stroke-width:2px,color:#fff;
    class R,P,E,Ext pipe;
```

### 1. Receivers
Pulls or pushes data into the collector. Converts incoming formats (OTLP, Jaeger, Zipkin, Prometheus scrapers) into internal OTel data representations.

### 2. Processors (Order Matters!)
Manipulates data in flight. **The order in which processors are listed in `service.pipelines` dictates the exact execution sequence:**
- `memory_limiter`: Drops or backpressures data if the collector process nears its memory ceiling (Must always be **first**).
- `batch`: Groups individual spans/metrics into efficient bulk network payloads.
- `attributes` / `transform`: Masks sensitive PII (credit cards, tokens), strips unnecessary headers, or injects cluster metadata.
- `tail_sampling`: Buffers complete traces to sample 100% of errors while discarding 95% of routine HTTP 200s.

### 3. Exporters
Converts internal OTel records into target destination protocols (OTLP, Prometheus Remote Write, Elasticsearch, Datadog) and dispatches them over the network.

### 4. Connectors
A specialized component acting simultaneously as an exporter at the end of one pipeline and a receiver at the start of another (e.g., computing service-to-service span metrics and routing them into a metrics pipeline).

---

# 6. Collector Topologies: Sidecar vs. DaemonSet vs. Gateway

```
+-------------------------------------------------------------------------------------------------------+
|                                    COLLECTOR DEPLOYMENT TOPOLOGIES                                    |
+---------------------+-----------------------------+-----------------------------+---------------------+
| TOPOLOGY            | ARCHITECTURE                | ADVANTAGES                  | DISADVANTAGES       |
+---------------------+-----------------------------+-----------------------------+---------------------+
| **Agent / Sidecar** | 1 Collector container per   | Lowest latency; application | High memory overhead|
|                     | application Pod (localhost) | needs no network discovery. | multiplied by pods. |
| **DaemonSet (Node)**| 1 Collector Pod per physical| Shared local node resources;| Moderate blast      |
|                     | Kubernetes Worker Node      | collects host metrics.      | radius per node.    |
| **Gateway Cluster** | Centralized, autoscaled     | Centralized egress control; | Extra network hop;  |
| *(Recommended)*     | deployment behind an NLB    | tail sampling engine; auth. | requires LB setup.  |
+---------------------+-----------------------------+-----------------------------+---------------------+
```

### The SRE Gold Standard: Multi-Tier Architecture

```mermaid
flowchart TD
    subgraph K8sNode ["Kubernetes Worker Node (Tier 1: Host Edge)"]
        PodA["App Pod 1"] -->|OTLP (localhost:4317)| NodeAgent["OTel Collector (DaemonSet)\n- Host Metrics\n- Batching\n- Enriches Node Metadata"]
        PodB["App Pod 2"] -->|OTLP (localhost:4317)| NodeAgent
    end

    subgraph GatewayTier ["Centralized Gateway Tier (Tier 2: Enterprise Cluster)"]
        NLB["Internal Network Load Balancer"]
        Gate1["OTel Gateway Pod 1\n- Tail Sampling\n- PII Masking\n- Load-Balanced Exporters"]
        Gate2["OTel Gateway Pod 2\n- Tail Sampling\n- PII Masking\n- Load-Balanced Exporters"]

        NodeAgent -->|OTLP / Load Balanced| NLB
        NLB --> Gate1 & Gate2
    end

    subgraph Backends ["Enterprise Storage Backends"]
        Gate1 & Gate2 --> Tempo["Grafana Tempo (Traces)"]
        Gate1 & Gate2 --> Mimir["Grafana Mimir (Metrics)"]
        Gate1 & Gate2 --> Loki["Grafana Loki (Logs)"]
    end

    classDef node fill:#1a237e,stroke:#3949ab,stroke-width:2px,color:#fff;
    classDef gate fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    classDef stor fill:#263238,stroke:#455a64,stroke-width:2px,color:#fff;
    class K8sNode node;
    class GatewayTier gate;
    class Backends stor;
```

---

# 7. Instrumentation Strategies: Auto vs. Manual

| Feature | Zero-Code Automatic Instrumentation | Programmatic Manual Instrumentation |
| :--- | :--- | :--- |
| **Mechanism** | Runtime bytecode manipulation (Java Agent, Python bytecode, .NET CLR profiler, eBPF) | Explicit code calls via OpenTelemetry API |
| **Setup Overhead** | Near zero (add environment variable or Kubernetes annotation) | Developer engineering time required |
| **Depth** | Standard HTTP, gRPC, database, and framework spans | Deep custom business logic spans, calculations, loops |
| **Custom Attributes**| Limited to framework headers and system properties | Any arbitrary business domain metadata |
| **Best Practice** | **Use Auto-instrumentation as the baseline foundation; augment with Manual API for critical business metrics.** |

---

# 8. Context Propagation & Distributed Tracing (W3C Standards)

Distributed tracing is impossible without **Context Propagation**. As an HTTP or gRPC request traverses boundaries, the client library serializes trace state into standard HTTP headers.

```mermaid
sequenceDiagram
    autonumber
    participant Frontend as Frontend Service
    participant Gateway as API Gateway
    participant Backend as Orders Microservice
    participant Database as PostgreSQL DB

    Frontend->>Gateway: HTTP GET /orders<br/>traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
    Note over Gateway: Extracts Trace ID: 4bf92f3577b34da6...<br/>Generates new Span ID: 5a73e4b9c1d0e821<br/>Maintains Parent Span ID
    Gateway->>Backend: HTTP POST /process<br/>traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-5a73e4b9c1d0e821-01
    Backend->>Database: SQL SELECT (Propagates SQLCommenter metadata)
    Database-->>Backend: Query Results
    Backend-->>Gateway: 200 OK
    Gateway-->>Frontend: 200 OK
```

### The W3C `traceparent` Header Specification
The standard format of the `traceparent` header is:
```
traceparent: {version}-{trace_id}-{parent_id/span_id}-{trace_flags}
Example:
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
```
- **`version` (2 hex characters):** `00` (Current W3C standard).
- **`trace_id` (32 hex characters):** Unique identifier shared across all spans in this end-to-end request.
- **`parent_id` / `span_id` (16 hex characters):** Identifies the specific caller span that created this outbound request.
- **`trace_flags` (8-bit field, 2 hex characters):** `01` indicates that this trace was **sampled** (recorded).

---

# 9. Complete Production OTel Collector Pipeline Configuration

Below is a production-hardened configuration for the **OpenTelemetry Collector Contrib** distribution, featuring memory guards, PII redaction, batching, tail sampling, and multi-pipeline routing.

```yaml
# /etc/otelcol-contrib/config.yaml
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
      http:
        endpoint: 0.0.0.0:4318

  # Scrape internal collector performance metrics
  prometheus:
    config:
      scrape_configs:
        - job_name: 'otel-collector'
          scrape_interval: 15s
          static_configs:
            - targets: ['0.0.0.0:8888']

processors:
  # 1. MUST BE FIRST: Hard memory ceiling to prevent OOM kills
  memory_limiter:
    check_interval: 1s
    limit_percentage: 80
    spike_limit_percentage: 20

  # 2. Group records into efficient bulk payloads
  batch:
    send_batch_size: 8192
    timeout: 5s
    send_batch_max_size: 16384

  # 3. Security: Scrub sensitive Authorization and Cookie headers
  attributes/redact:
    actions:
      - key: http.request.header.authorization
        action: update
        value: "[REDACTED]"
      - key: http.request.header.cookie
        action: delete
      - key: environment
        action: insert
        value: "production"

  # 4. Cost Optimization: Tail-based sampling on Gateway tier
  tail_sampling:
    decision_wait: 10s
    num_traces: 100000
    expected_new_traces_per_sec: 2000
    policies:
      # Always keep 100% of errors
      - name: drop-errors-policy
        type: status_code
        status_code: { status_codes: [ ERROR ] }
      # Always keep slow traces (P99 latency > 2s)
      - name: latency-policy
        type: latency
        latency: { threshold_ms: 2000 }
      # Sample only 5% of healthy HTTP 200s
      - name: probabilistic-sample
        type: probabilistic
        probabilistic: { sampling_percentage: 5.0 }

exporters:
  otlp/tempo:
    endpoint: tempo-distributor.monitoring.svc:4317
    tls:
      insecure: true

  prometheusremotewrite:
    endpoint: http://mimir-distributor.monitoring.svc:8080/api/v1/push
    tls:
      insecure: true

  otlp/loki:
    endpoint: loki-gateway.monitoring.svc:4317
    tls:
      insecure: true

extensions:
  health_check:
    endpoint: 0.0.0.0:13133
  pprof:
    endpoint: 0.0.0.0:1777
  zpages:
    endpoint: 0.0.0.0:55679

service:
  extensions: [health_check, pprof, zpages]
  telemetry:
    logs:
      level: "info"
    metrics:
      address: "0.0.0.0:8888"

  pipelines:
    traces:
      receivers: [otlp]
      processors: [memory_limiter, attributes/redact, tail_sampling, batch]
      exporters: [otlp/tempo]

    metrics:
      receivers: [otlp, prometheus]
      processors: [memory_limiter, batch]
      exporters: [prometheusremotewrite]

    logs:
      receivers: [otlp]
      processors: [memory_limiter, attributes/redact, batch]
      exporters: [otlp/loki]
```

---

# 10. Hands-On Implementation Lab

This local lab uses Docker Compose to launch a complete OpenTelemetry observability stack: an instrumented application, an OTel Collector, Jaeger (Traces), Prometheus (Metrics), and a live test client.

### Step 1: Lab Architecture Manifest (`docker-compose.yml`)
```yaml
version: '3.8'

services:
  # OpenTelemetry Collector Contrib Engine
  otel-collector:
    image: otel/opentelemetry-collector-contrib:0.95.0
    command: ["--config=/etc/otelcol-contrib/config.yaml"]
    volumes:
      - ./collector-config.yaml:/etc/otelcol-contrib/config.yaml
    ports:
      - "4317:4317"   # OTLP gRPC receiver
      - "4318:4318"   # OTLP HTTP receiver
      - "8888:8888"   # Internal Prometheus metrics
      - "13133:13133" # Health check extension

  # Jaeger All-in-One Backend (Tracing UI)
  jaeger:
    image: jaegertracing/all-in-one:1.54
    ports:
      - "16686:16686" # Web UI
      - "4317"        # Internal OTLP

  # Prometheus Backend (Metrics Engine)
  prometheus:
    image: prom/prometheus:v2.49.1
    command:
      - --config.file=/etc/prometheus/prometheus.yml
      - --web.enable-remote-write-receiver
    ports:
      - "9090:9090"
```

### Step 2: Collector Lab Configuration (`collector-config.yaml`)
```yaml
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
      http:
        endpoint: 0.0.0.0:4318

processors:
  batch:
    timeout: 1s

exporters:
  otlp/jaeger:
    endpoint: jaeger:4317
    tls:
      insecure: true

  prometheusremotewrite:
    endpoint: http://prometheus:9090/api/v1/write
    tls:
      insecure: true

service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [batch]
      exporters: [otlp/jaeger]
    metrics:
      receivers: [otlp]
      processors: [batch]
      exporters: [prometheusremotewrite]
```

### Step 3: Run the Stack and Ingest Raw OTLP Data
Launch the environment:
```bash
docker compose up -d
```

Emit a test trace span directly into the collector using `curl` and OTLP/HTTP JSON:
```bash
curl -X POST http://localhost:4318/v1/traces \
  -H "Content-Type: application/json" \
  -d '{
    "resourceSpans": [{
      "resource": {
        "attributes": [
          {"key": "service.name", "value": {"stringValue": "sre-lab-service"}}
        ]
      },
      "scopeSpans": [{
        "spans": [{
          "traceId": "5b8aa5a2d2c872e8321cf37308d69df2",
          "spanId": "051581bf3cb46c56",
          "name": "manual-checkout-test",
          "kind": 1,
          "startTimeUnixNano": 1700000000000000000,
          "endTimeUnixNano":   1700000000500000000,
          "attributes": [
            {"key": "http.response.status_code", "value": {"intValue": 200}}
          ]
        }]
      }]
    }]
  }'
```

### Step 4: Verify in Web UI
Open your browser to:
- **Jaeger Tracing UI:** `http://localhost:16686` (Search for service `sre-lab-service` to view the visualized span timeline).
- **Collector Health Check:** `curl http://localhost:13133/` (Returns `{"status": "Server available"}`).

### Step 5: Clean Up
```bash
docker compose down
```

---

# 11. Tail Sampling & Cost Optimization

In high-scale systems (100,000 requests/second), storing 100% of traces results in multi-million dollar SaaS storage bills and severe database degradation.

```
+-------------------------------------------------------------------------------------------------------+
|                                    HEAD SAMPLING vs. TAIL SAMPLING                                    |
+---------------------+---------------------------------------+-----------------------------------------+
| DIMENSION           | HEAD SAMPLING (At Microservice SDK)   | TAIL SAMPLING (At Collector Gateway)    |
+---------------------+---------------------------------------+-----------------------------------------+
| Decision Point      | The exact instant a request starts    | After the complete trace has finished   |
| Awareness of Errors | **Zero** (Cannot know if it will fail)| **100% Aware** (Inspects all span codes)|
| Awareness of Latency| **Zero** (Cannot know request duration| **100% Aware** (Measures real latency)  |
| Memory Footprint    | Extremely Low                         | Requires memory buffering on collector  |
| Business Value      | Drops critical errors randomly        | Guarantees 100% capture of incidents    |
+---------------------+---------------------------------------+-----------------------------------------+
```

```mermaid
flowchart TD
    subgraph InboundStream ["Incoming Live Traces (100,000 req/sec)"]
        T1["Trace 1: HTTP 200 (Duration: 25ms)"]
        T2["Trace 2: HTTP 500 [ERROR] (Payment Failed)"]
        T3["Trace 3: HTTP 200 (Duration: 3,400ms [P99 Spike])"]
        T4["Trace 4: HTTP 200 (Duration: 18ms)"]
    end

    subgraph TailEngine ["Collector Tail-Sampling Engine (Buffers 10s)"]
        Engine["Evaluates Composite Policies:\n1. Is Error? -> KEEP\n2. Duration > 2s? -> KEEP\n3. Healthy HTTP 200? -> Sample 1%"]
    end

    subgraph Storage ["Observability Storage (Tempo / Datadog)"]
        KeepT2["Trace 2: Saved (Root Cause Debugging)"]
        KeepT3["Trace 3: Saved (Latency Profiling)"]
        KeepSample["Trace 1 or 4: 1% Statistical Sample"]
    end

    T1 & T2 & T3 & T4 --> Engine
    Engine -->|Discard 99% of normal traces| Trash["Dropped (Saves $50,000/mo)"]
    Engine -->|Retains High-Value Telemetry| KeepT2 & KeepT3 & KeepSample

    classDef stream fill:#1a237e,stroke:#3949ab,stroke-width:2px,color:#fff;
    classDef engine fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    classDef store fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    class InboundStream stream;
    class TailEngine engine;
    class Storage store;
```

---

# 12. Metrics & Semantic Conventions

OpenTelemetry defines three foundational metric instrument types:
1. **Counter:** A monotonically increasing cumulative value (e.g., `http.server.request.count`, `system.network.bytes.sent`).
2. **UpDownCounter:** A value that can increase or decrease over time (e.g., `http.server.active_requests`, `queue.depth`).
3. **Histogram:** Measures the statistical distribution of values over time (e.g., `http.server.request.duration_seconds`). Generates P50, P90, P99 quantiles.

```python
# Programmatic Metric Example in Python SDK
from opentelemetry import metrics

meter = metrics.get_meter("checkout.payment")
payment_counter = meter.create_counter(
    name="payment.processed.total",
    description="Total processed financial transactions",
    unit="1"
)

# Record metric with semantic convention attributes
payment_counter.add(1, {"payment.gateway": "stripe", "currency": "USD", "status": "success"})
```

---

# 13. Logging & Trace Correlation

The ultimate SRE debugging experience occurs when clicking a span in Grafana Tempo instantly displays the exact correlated log lines in Grafana Loki without changing screens.

To achieve this, the OpenTelemetry logging bridge automatically injects active context into log output:

```json
{
  "timestamp": "2026-11-20T15:10:04.120Z",
  "level": "ERROR",
  "service.name": "orders-service",
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "span_id": "00f067aa0ba902b7",
  "trace_flags": "01",
  "message": "Database query connection timed out while processing order #8129"
}
```

---

# 14. Security, PII Masking & Redaction

Observability data often inadvertently ingests sensitive consumer information (credit cards, passwords, JWT tokens). Leaving this data unmasked violates GDPR, HIPAA, and PCI-DSS compliance.

### Using the Transform Processor (OTTLExpr)
```yaml
processors:
  transform:
    error_mode: ignore
    log_statements:
      - context: log
        statements:
          # Mask Social Security Numbers or Credit Cards using regex
          - replace_pattern(body, "\\b\\d{4}-\\d{4}-\\d{4}-\\d{4}\\b", "[MASKED-CARD]")
    trace_statements:
      - context: span
        statements:
          # Scrub sensitive user tokens from query strings
          - replace_pattern(attributes["http.url"], "token=([^&]+)", "token=[REDACTED]")
```

---

# 15. Kubernetes Integration: OTel Operator & CRDs

The **OpenTelemetry Operator** automates instrumentation across thousands of containers via Kubernetes Admission Webhooks.

```mermaid
flowchart TD
    AppDev["Developer Deploys Standard Pod\n(No OTel code in application!)"] --> K8sAPI["kube-apiserver"]
    Webhook["OTel Operator Mutating Webhook"] <--> K8sAPI
    Webhook --> Inject["Automatically Injects:\n1. OTel SDK Init Container\n2. Java/Node/Python Agent\n3. OTLP Environment Variables"]
    Inject --> LivePod["Instrumented Pod Emitting Live Traces"]

    classDef k8s fill:#1565c0,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class AppDev,K8sAPI,Webhook,Inject,LivePod k8s;
```

### Zero-Code Auto-Instrumentation CRD
```yaml
apiVersion: opentelemetry.io/v1alpha1
kind: Instrumentation
metadata:
  name: platform-instrumentation
  namespace: default
spec:
  exporter:
    endpoint: http://otel-collector.monitoring.svc:4317
  propagators:
    - tracecontext
    - baggage
  python:
    image: ghcr.io/open-telemetry/opentelemetry-operator/autoinstrumentation-python:latest
  java:
    image: ghcr.io/open-telemetry/opentelemetry-operator/autoinstrumentation-java:latest
```

To instrument an application, developers simply add a single metadata annotation to their deployment:
```yaml
metadata:
  annotations:
    instrumentation.opentelemetry.io/inject-java: "true"
```

---

# 16. Troubleshooting & Incident Response Runbook

```mermaid
flowchart TD
    Alert["Incident: Telemetry Loss / Collector Alert"] --> Type{Error Category?}

    Type -->|DROPPED SPANS / METRICS| Drops["Check: memory_limiter logs, backend rate limits"]
    Type -->|COLLECTOR POD OOMKILLED| OOM["Fix: Lower memory_limiter limit_percentage to 75%"]
    Type -->|BROKEN CONTEXT PROPAGATION| TraceBreak["Fix: Verify W3C traceparent headers aren't stripped by API Gateway"]
    Type -->|HIGH CPU CONSUMPTION| CPU["Fix: Increase batch timeout to 5s, increase send_batch_size"]

    classDef root fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef diag fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class Alert root;
    class Drops,OOM,TraceBreak,CPU diag;
```

### Key Diagnostic Endpoints
```bash
# 1. Inspect live collector pipeline processing statistics
curl http://localhost:8888/metrics | grep otelcol_processor_dropped

# 2. Inspect real-time internal span latency and sample data
curl http://localhost:55679/debug/tracez

# 3. Capture real-time Go memory and CPU profile
go tool pprof http://localhost:1777/debug/pprof/profile?seconds=30
```

---

# 17. High Performance, Tuning & High Throughput

To operate an OpenTelemetry Collector gateway processing **500,000+ spans/second**:

1. **GOMAXPROCS & Concurrency:** Set `GOMAXPROCS` equal to the container’s CPU limits to avoid Go runtime scheduling lock contention.
2. **Buffer Sizing:**
   ```yaml
   processors:
     batch:
       send_batch_size: 16384
       timeout: 2s
       send_batch_max_size: 32768
   ```
3. **Queue Configuration on Exporters:** Prevent network drops by sizing memory queue buffers:
   ```yaml
   exporters:
     otlp:
       sending_queue:
         enabled: true
         num_consumers: 16
         queue_size: 50000
   ```

---

# 18. Multi-Backend Interoperability

One of OpenTelemetry's greatest strengths is simultaneous fan-out. A single collector pipeline can route the exact same telemetry stream to internal open-source tools and external SaaS platforms simultaneously:

```mermaid
flowchart LR
    OTelColl["OTel Collector Pipeline"] --> OSS["Internal SRE Tools\n(Grafana Tempo / Prometheus)"]
    OTelColl --> SaaS["Commercial SaaS Tier\n(Datadog / Dynatrace / Honeycomb)"]
    OTelColl --> ColdStore["Long-Term Compliance Archive\n(AWS S3 Parquet / ClickHouse)"]

    classDef inter fill:#2e7d32,stroke:#4caf50,stroke-width:2px,color:#fff;
    class OTelColl,OSS,SaaS,ColdStore inter;
```

---

# 19. Common Mistakes & Anti-Patterns

| Anti-Pattern | SRE Impact | Correct Engineering Mitigation |
| :--- | :--- | :--- |
| **High-Cardinality Attributes** | Explodes metric database memory; results in massive SaaS bills. | Never put UserIDs, UUIDs, or email addresses into metric labels. Put them in Trace Spans or Logs instead. |
| **Omitting `memory_limiter`** | Heavy traffic spikes cause OOM kills on collector pods, losing in-flight data. | Always make `memory_limiter` the **first** processor in every pipeline. |
| **Hardcoding Vendor Endpoints** | Microservices point directly to vendor cloud backends, re-introducing lock-in. | Always route application OTLP traffic to a local Collector (`localhost:4317`). |
| **Head Sampling Everything** | Dropping 90% of traces at the SDK level means 90% of production errors are lost. | Use Tail-Based Sampling at the Collector Gateway to retain 100% of failures. |
| **Stripping W3C Headers at Ingress** | NGINX/Envoy dropping `traceparent` headers fragments distributed traces into disjointed pieces. | Configure ingress proxies to pass through `traceparent` and `tracestate`. |

---

# 20. SRE Production Readiness Checklist

Before approving OpenTelemetry pipelines for production deployment, verify all criteria:

```
+----------------------------------------------------------------------------------------------------+
|                             SRE OPENTELEMETRY PRODUCTION READINESS GATE                            |
+----------------------------------------------------------------------------------------------------+
```

### 1. Architecture & Protocol
- [ ] Applications communicate exclusively via standard OTLP (gRPC: 4317 or HTTP: 4318).
- [ ] Zero proprietary APM vendor SDKs are imported into application business logic.
- [ ] Context propagation adheres to W3C `traceparent` and `tracestate` standards.

### 2. Collector Pipeline & Resilience
- [ ] `memory_limiter` processor is listed **first** with `limit_percentage` set to ≤ 80%.
- [ ] `batch` processor is active with realistic buffer ceilings (`send_batch_size`).
- [ ] Collector deployments run at least 2 replicas with Horizontal Pod Autoscaling (HPA) enabled.
- [ ] Health check extension (`:13133`) is bound to Kubernetes liveness and readiness probes.

### 3. Data Governance & Security
- [ ] Sensitive headers (`authorization`, `cookie`) and PII are redacted via processors.
- [ ] Mutual TLS (mTLS) is enforced between Node Agent Collectors and Central Gateways.

### 4. Cost & Storage Optimization
- [ ] Tail-sampling is configured on the Gateway tier to capture 100% of errors while downsampling routine 200s.
- [ ] Metric attributes are audited to ensure zero high-cardinality keys (UUIDs, raw emails).
