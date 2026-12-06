# LiteLLM — Architecture, Multi-Model Routing, Virtual Keys, Fallbacks & Enterprise AI Gateway Operations

> **Document Metadata**
> - **Author:** Principal Site Reliability Engineer (SRE) & AI Infrastructure Architect
> - **Target Audience:** Platform Engineers, SREs, MLOps Architects, AI Application Leads, Cloud Security Engineers
> - **Status:** Approved / Enterprise Production Standard
> - **Target Engine:** LiteLLM Proxy v1.35+ / LiteLLM Python SDK (OpenAI-Compatible Spec)
> - **Confluence Space:** Infrastructure Architecture / Platform Engineering / GenAI Gateways

---

## Executive Summary & Document Map

**LiteLLM** is an open-source, enterprise-grade AI Gateway and reverse proxy that standardizes over 100+ Large Language Models (LLMs)—including OpenAI, Anthropic Claude, AWS Bedrock, Google Vertex AI, Azure OpenAI, Mistral, and self-hosted vLLM/Ollama—into a single, unified **OpenAI-compatible REST API**. By sitting between your microservices and upstream model providers, LiteLLM eliminates vendor lock-in, automates rate-limit fallbacks (`429` mitigation), enforces virtual API key budgets, and slashes latency via edge Redis caching.

```
       +---------------------------------------------------------------------------------+
       |                                   DOCUMENT MAP                                  |
       +---------------------------------------------------------------------------------+
       | 1. Executive Overview & Problem        | 11. High Availability & Kubernetes HPA |
       | 2. Unified Interface: SDK vs Proxy     | 12. Streaming Architecture & SSE Normal|
       | 3. LiteLLM Proxy Engine Architecture   | 13. Admin UI, RBAC & Enterprise SSO    |
       | 4. Model Fallbacks, Retries & Balancing| 14. CI/CD Testing & Local Mocks        |
       | 5. Virtual Keys & Spend Budgeting      | 15. Troubleshooting & Incident Runbook |
       | 6. Exact & Semantic Redis Caching      | 16. Token Accounting & Real-Time Cost  |
       | 7. Observability, OTel & Prom Metrics  | 17. High Concurrency Performance Tuning|
       | 8. Guardrails, Moderation & PII Masking| 18. Comparison: LiteLLM vs Kong vs Port|
       | 9. Production config.yaml Manifest     | 19. Common Mistakes & Anti-Patterns    |
       | 10. Hands-On Docker Implementation Lab | 20. SRE Production Readiness Checklist |
       +---------------------------------------------------------------------------------+
```

---

# 1. Executive Overview

### The Enterprise LLM Fragmentation Nightmare
When organizations transition from simple prototypes to multi-team production AI platforms, they hit critical operational roadblocks:
1. **API Incompatibility & Code Churn:** OpenAI uses one format, Anthropic Claude uses another, and AWS Bedrock requires complex AWS SigV4 cryptographic signing. Switching from GPT-4o to Claude 3.5 Sonnet requires refactoring application code across dozens of microservices.
2. **The `429 Too Many Requests` Outage:** LLM providers enforce strict, non-negotiable rate limits (Requests Per Minute / Tokens Per Minute). When a provider throttles an API key, downstream applications crash with zero recourse.
3. **Runaway Spend & Lack of Accountability:** Handing raw master provider API keys to development teams leads to unmonitored spend, zero budget caps, and zero visibility into which team generated which cost.

```mermaid
flowchart TD
    subgraph FragmentedChaos ["The Fragmented Multi-Model Nightmare"]
        App1["Customer Support Bot"] -->|OpenAI Format| OpenAI["OpenAI (Hit 429 Rate Limit!) -> CRASH"]
        App2["Document Summarizer"] -->|Anthropic Format| Claude["Anthropic Claude"]
        App3["Internal Search"] -->|AWS SigV4 Signing| Bedrock["AWS Bedrock"]
        Chaos["Master API Keys Leaked / Zero Budget Tracking / Zero Fallbacks"]
    end

    subgraph LiteLLMEnterprise ["The LiteLLM Unified Enterprise Gateway"]
        AllApps["All Microservices (Standard OpenAI SDK format)"] --> LiteLLM["LiteLLM Proxy Gateway\n- Virtual Keys & Budgets\n- Load Balancing & Rate Limit Fallback\n- Redis Edge Caching\n- Presidio PII Masking"]
        
        LiteLLM -->|Auto-Routed| OpenAI_Prod["OpenAI (Primary)"]
        LiteLLM -.->|429 Rate Limited? Auto-Fallback!| Claude_Prod["Claude 3.5 Sonnet (Secondary)"]
        LiteLLM -.->|Cloud Down? Auto-Fallback!| Bedrock_Prod["AWS Bedrock (Tertiary)"]
    end

    classDef bad fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef good fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class FragmentedChaos bad;
    class LiteLLMEnterprise good;
```

---

# 2. Unified Interface: SDK vs. Proxy Server

LiteLLM can be integrated into your infrastructure in two distinct operational models:

```
+-------------------------------------------------------------------------------------------------------+
|                                    LITELLM SDK vs. LITELLM PROXY SERVER                               |
+---------------------+---------------------------------------+-----------------------------------------+
| DIMENSION           | LITELLM PYTHON SDK                    | LITELLM PROXY SERVER (Recommended)      |
+---------------------+---------------------------------------+-----------------------------------------+
| Execution Model     | In-process Python library (`pip install`)| Standalone, containerized microservice  |
| Polyglot Support    | Python only                           | **100% Polyglot** (Go, Node, Java, Rust)|
| Secret Management   | Apps must hold raw API credentials    | **Zero Secrets in Apps** (Uses Virtual  |
|                     |                                       | Keys validated at the gateway)          |
| Spend Governance    | Client-side tracking only             | Hard budget cutoffs enforced by proxy   |
| Primary Use Case    | Local scripting / Data science        | Enterprise Production Infrastructure    |
+---------------------+---------------------------------------+-----------------------------------------+
```

---

# 3. LiteLLM Proxy Engine Architecture

The LiteLLM Proxy is a high-speed, asynchronous gateway built on top of FastAPI, Uvicorn, and `httpx.AsyncClient`:

```mermaid
flowchart TD
    subgraph ClientLayer ["Client Applications"]
        ClientApp["Microservices / AI Agents\n(BaseURL: https://litellm.company.internal/v1)"]
    end

    subgraph ProxyCore ["LiteLLM Proxy Architecture"]
        Router["1. Ingress Router (FastAPI / Uvicorn)"]
        AuthModule["2. Virtual Key Auth & Budget Engine"]
        CacheEngine["3. Cache Interceptor (Redis / Semantic)"]
        LoadBalancer["4. Routing & Fallback State Machine"]
        TelemetryHook["5. Telemetry & Audit Logger (OTel / Opik / Prom)"]
    end

    subgraph DataStore ["State & Analytical Storage"]
        Postgres[("PostgreSQL (Virtual Keys, Teams, Budgets)")]
        Redis[("Redis Cluster (Rate Limits, Exact & Semantic Cache)")]
    end

    subgraph UpstreamProviders ["External LLM Providers"]
        OpenAI["OpenAI API"]
        Anthropic["Anthropic API"]
        Bedrock["AWS Bedrock"]
        Azure["Azure OpenAI"]
    end

    ClientApp -->|HTTP POST /chat/completions (Bearer sk-litellm-...)| Router
    Router --> AuthModule
    AuthModule <--> Postgres
    AuthModule <--> Redis
    AuthModule --> CacheEngine
    CacheEngine <--> Redis
    CacheEngine --> LoadBalancer
    LoadBalancer --> UpstreamProviders
    LoadBalancer --> TelemetryHook

    classDef client fill:#1a237e,stroke:#3949ab,stroke-width:2px,color:#fff;
    classDef proxy fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    classDef store fill:#263238,stroke:#455a64,stroke-width:2px,color:#fff;
    class ClientLayer client;
    class ProxyCore proxy;
    class DataStore store;
```

---

# 4. Model Fallbacks, Retries & Load Balancing

When deploying mission-critical applications, relying on a single model endpoint is a severe operational hazard. LiteLLM provides **dynamic fallback routing**:

```mermaid
flowchart TD
    Req["Incoming Prompt: 'enterprise-chat'"] --> M1["1. Try Primary: claude-3-5-sonnet (Anthropic Direct)"]
    M1 -->|HTTP 429 Rate Limit / 500 Outage| M2["2. Auto-Fallback: claude-3-5-sonnet (AWS Bedrock)"]
    M2 -->|AWS Region Latency Timeout| M3["3. Auto-Fallback: gpt-4o (Azure OpenAI)"]
    M3 -->|Success 200 OK| Res["Returns Standard Normalized OpenAI Payload to App"]

    classDef route fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class Req,M1,M2,M3,Res route;
```

### Supported Load Balancing Strategies:
- **`round-robin`:** Distributes requests evenly across multiple backend deployments or API keys.
- **`least-busy`:** Directs traffic to the model deployment with the lowest number of active concurrent requests.
- **`latency-based-routing`:** Continuously benchmarks response times and routes traffic to the fastest responding endpoint.
- **`cost-based-routing`:** Prioritizes lower-cost models when workloads allow.

---

# 5. Virtual Keys & Spend Budgeting

LiteLLM decouples your real upstream provider keys from your development teams. You generate **Virtual Keys** (`sk-litellm-...`) backed by hard governance constraints:

```mermaid
flowchart LR
    Dev["Developer / Team: 'Marketing-AI'"] --> VKey["Virtual Key: sk-litellm-9128..."]
    VKey --> Proxy["LiteLLM Proxy Engine"]
    
    subgraph BudgetControls ["Enforced Constraints"]
        B1["Max Budget: $500 / month"]
        B2["Rate Limit: 60 RPM / 50,000 TPM"]
        B3["Model Whitelist: ['gpt-4o-mini', 'claude-3-haiku']"]
    end

    Proxy --> BudgetControls
    BudgetControls -->|Budget Exceeded ($500.01)| Block["HTTP 400: Budget Exceeded (Protects Company Credit Card!)"]

    classDef key fill:#1565c0,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class Dev,VKey,Proxy,BudgetControls,Block key;
```

### Programmatic Key Generation (via REST API)
```bash
curl -X POST "http://localhost:4000/key/generate" \
  -H "Authorization: Bearer master-secret-key" \
  -H "Content-Type: application/json" \
  -d '{
    "models": ["gpt-4o", "claude-3-5-sonnet"],
    "max_budget": 100.00,
    "budget_duration": "30d",
    "tpm_limit": 100000,
    "rpm_limit": 120,
    "metadata": {"team": "checkout-engineering", "cost_center": "platform"}
  }'
```

---

# 6. Exact & Semantic Redis Caching

Repeated prompts (e.g., system instructions, customer support FAQs, code reviews) burn unnecessary tokens and incur high latency. LiteLLM intercepts requests and serves cached responses directly from Redis:

```
+-------------------------------------------------------------------------------------------------------+
|                                    EXACT vs. SEMANTIC CACHING                                         |
+---------------------+-----------------------------------+---------------------------------------------+
| CACHE TYPE          | MATCHING MECHANISM                | SRE VALUE & TRADE-OFF                       |
+---------------------+-----------------------------------+---------------------------------------------+
| **Exact Match**     | Cryptographic SHA-256 hash of the | Ultra-fast (<2ms); zero false positives;    |
|                     | normalized prompt string & model  | requires exact string equality.             |
| **Semantic Cache**  | Generates text embedding; computes| Catches paraphrased queries ("How do I return|
|                     | cosine similarity distance in Redis| an item?" vs "Return policy instructions") |
+---------------------+-----------------------------------+---------------------------------------------+
```

```yaml
# Enabling Redis Caching in LiteLLM config.yaml
litellm_settings:
  cache: true
  cache_type: "redis"
  cache_params:
    type: "redis"
    url: "redis://default:secret@redis-cluster.monitoring.svc:6379/0"
    supported_call_types: ["acompletion", "completion"]
    default_in_memory_ttl: 3600
```
*Result: Slashes latency from 1,800ms down to 4ms and eliminates 40%–60% of recurring upstream API costs.*

---

# 7. Observability, OpenTelemetry & Prometheus Metrics

LiteLLM features built-in telemetry dispatchers that emit metrics without extra code:

```mermaid
flowchart LR
    LiteLLM["LiteLLM Proxy Engine"] --> Prom["Prometheus /metrics\n(litellm_requests_total,\nlitellm_spend_metric,\nlitellm_latency_bucket)"]
    LiteLLM --> OTel["OpenTelemetry Exporter (OTLP gRPC: 4317)"]
    LiteLLM --> LLMOps["Opik / Langfuse / Datadog\n(Full Input/Output Spans & Tokens)"]

    classDef obs fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    class LiteLLM,Prom,OTel,LLMOps obs;
```

### Essential Prometheus Metrics Exposed by LiteLLM:
- `litellm_requests_metric`: Total API requests partitioned by `model`, `api_key_alias`, and `status`.
- `litellm_spend_metric`: Cumulative dollar spend tracking across teams and virtual keys.
- `litellm_deployment_latency_per_output_token`: Measures token generation throughput across providers.

---

# 8. Guardrails, Moderation & PII Masking

Intercept and sanitize payloads before they are forwarded to external LLM providers:

```yaml
litellm_settings:
  guardrails:
    # 1. Redact credit cards, emails, and SSNs using Presidio
    - guardrail_name: "presidio"
      mode: "pre_call"
      default_on: true

    # 2. Block prompt injection attacks using Lakera Guard
    - guardrail_name: "lakera_guard"
      mode: "pre_call"
      default_on: true

    # 3. Filter toxic or violent outputs using Llama-Guard
    - guardrail_name: "llama_guard"
      mode: "post_call"
      default_on: true
```

---

# 9. Complete Production `config.yaml` Manifest

Below is a production-hardened configuration for the LiteLLM Proxy featuring multi-provider routing, load balancing, fallback chains, Redis caching, and PostgreSQL budgeting.

```yaml
model_list:
  # Primary Enterprise Model Group: "production-intelligence"
  - model_name: production-intelligence
    litellm_params:
      model: anthropic/claude-3-5-sonnet-20240620
      api_key: "os.environ/ANTHROPIC_API_KEY"
      rpm: 1000
      tpm: 100000

  - model_name: production-intelligence
    litellm_params:
      model: bedrock/anthropic.claude-3-5-sonnet-20240620-v1:0
      aws_region_name: us-east-1
      rpm: 800

  - model_name: production-intelligence
    litellm_params:
      model: azure/gpt-4o-global
      api_base: "https://enterprise-east.openai.azure.com/"
      api_key: "os.environ/AZURE_OPENAI_KEY"
      api_version: "2024-02-01"

  # Fast & Cheap Model Group: "production-fast"
  - model_name: production-fast
    litellm_params:
      model: openai/gpt-4o-mini
      api_key: "os.environ/OPENAI_API_KEY"

router_settings:
  routing_strategy: "latency-based-routing"
  redis_url: "redis://default:opik_secret@redis:6379/0"
  timeout: 30
  num_retries: 3
  allowed_fails: 2
  cooldown_time: 60
  fallbacks:
    - production-intelligence: ["production-fast"]

general_settings:
  master_key: "os.environ/LITELLM_MASTER_KEY"
  database_url: "postgresql://litellm_user:db_password@postgres:5432/litellm_db"
  store_model_in_db: true

litellm_settings:
  cache: true
  cache_type: "redis"
  cache_params:
    url: "redis://default:opik_secret@redis:6379/0"
    supported_call_types: ["acompletion", "completion"]
  success_callback: ["prometheus", "opik"]
  failure_callback: ["prometheus"]
```

---

# 10. Hands-On Implementation Lab

Deploy a complete self-hosted LiteLLM Proxy cluster with PostgreSQL and Redis locally.

### Step 1: Docker Compose Lab (`docker-compose.yml`)
```yaml
version: '3.8'

services:
  # PostgreSQL Database for Virtual Keys, Users, and Spend Logs
  postgres:
    image: postgres:16-alpine
    environment:
      - POSTGRES_DB=litellm_db
      - POSTGRES_USER=litellm_user
      - POSTGRES_PASSWORD=db_password
    volumes:
      - pgdata:/var/lib/postgresql/data

  # Redis Cluster for Rate Limiting and Caching
  redis:
    image: redis:7.2-alpine
    ports:
      - "6379:6379"

  # LiteLLM Unified AI Gateway
  litellm-proxy:
    image: ghcr.io/berriai/litellm:main-v1.35.0
    ports:
      - "4000:4000"
    volumes:
      - ./config.yaml:/app/config.yaml
    environment:
      - LITELLM_MASTER_KEY=sk-master-secret-key-1234
      - DATABASE_URL=postgresql://litellm_user:db_password@postgres:5432/litellm_db
      - STORE_MODEL_IN_DB=True
    command: ["--config", "/app/config.yaml", "--port", "4000", "--num_workers", "4"]
    depends_on:
      - postgres
      - redis

volumes:
  pgdata:
```

### Step 2: Minimal Lab Config (`config.yaml`)
```yaml
model_list:
  - model_name: gpt-mock
    litellm_params:
      model: openai/gpt-3.5-turbo
      api_key: "fake-key-for-testing"

litellm_settings:
  drop_params: true
```

### Step 3: Run the Stack and Test Ingestion
```bash
# 1. Start containers
docker compose up -d

# 2. Check health endpoint
curl http://localhost:4000/health/readiness

# 3. Generate a Virtual Key via Master Token
curl -X POST http://localhost:4000/key/generate \
  -H "Authorization: Bearer sk-master-secret-key-1234" \
  -H "Content-Type: application/json" \
  -d '{"max_budget": 50, "models": ["gpt-mock"]}'
```

### Step 4: Cleanup
```bash
docker compose down -v
```

---

# 11. High Availability & Kubernetes Deployment

Deploy the LiteLLM Proxy as a stateless deployment running behind an AWS Network Load Balancer (NLB) or Kubernetes Ingress:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: litellm-proxy
  namespace: ai-platform
spec:
  replicas: 4
  strategy:
    rollingUpdate:
      maxSurge: 25%
      maxUnavailable: 0
  template:
    spec:
      containers:
        - name: proxy
          image: ghcr.io/berriai/litellm:main-v1.35.0
          args: ["--config", "/etc/litellm/config.yaml", "--port", "4000", "--num_workers", "8"]
          resources:
            requests:
              cpu: "1000m"
              memory: "2Gi"
            limits:
              cpu: "2000m"
              memory: "4Gi"
          readinessProbe:
            httpGet:
              path: /health/readiness
              port: 4000
            initialDelaySeconds: 10
            periodSeconds: 5
```

---

# 12. Streaming Architecture & SSE Handling

Streaming responses (Server-Sent Events) present architectural challenges because LLM tokens arrive in chunks over open HTTP sockets.

LiteLLM normalizes streaming chunks across all 100+ providers:
- Even if Anthropic streams `content_block_delta` and Bedrock streams `chunk.bytes`, **LiteLLM normalizes every event into standard OpenAI `data: {"choices": [{"delta": {"content": "..."}}]}` chunks.**
- Downstream UI clients write a single standard streaming parser!

---

# 13. Admin UI, RBAC & Enterprise SSO

LiteLLM includes a full-featured management dashboard for platform teams:
- **Single Sign-On (SSO):** Enforces Google Workspace, Okta, or Azure AD SAML/OIDC logins.
- **Role-Based Access Control:**
  - `Admin`: Full cluster access; view all keys, spend, and master configurations.
  - `Team Manager`: Create and manage virtual keys within their department budget.
  - `Internal User`: View personal token spend and key metrics.

---

# 14. CI/CD Testing & Local Mocks

Avoid burning expensive API credits in GitHub Actions pipelines by running LiteLLM with mock backends:

```bash
# Execute local unit tests pointing to local LiteLLM mock
export OPENAI_BASE_URL="http://localhost:4000/v1"
export OPENAI_API_KEY="sk-litellm-mock-token"
pytest tests/
```

---

# 15. Troubleshooting & Incident Response Runbook

```mermaid
flowchart TD
    Incident["LiteLLM Gateway Incident"] --> Type{Error Code?}

    Type -->|HTTP 429 TOO MANY REQUESTS| FallbackFail["Fix: All models in fallback list exhausted!\nAdd secondary fallback models to router_settings"]
    Type -->|HTTP 400 BUDGET EXCEEDED| Budget["Fix: Virtual key reached max_budget limit\nAdmin must allocate budget via /key/update"]
    Type -->|POSTGRES CONNECTION POOL EXHAUSTED| DB_Pool["Fix: Increase pool_size in database_url and add PgBouncer"]
    Type -->|STREAMING CUT OFF / TIMEOUT| StreamTO["Fix: Increase router_settings.timeout to 60s"]

    classDef root fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef diag fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class Incident root;
    class FallbackFail,Budget,DB_Pool,StreamTO diag;
```

---

# 16. Token Accounting & Real-Time Cost Engine

LiteLLM tracks model pricing updates automatically. When calculating margins on customer-facing AI products:

```python
# Query exact spend for a specific virtual key
import requests

response = requests.get(
    "http://localhost:4000/key/info?key=sk-litellm-9128...",
    headers={"Authorization": "Bearer master-secret-key"}
)

data = response.json()
print(f"Total Spend: ${data['info']['spend']} | Budget Remaining: ${data['info']['max_budget'] - data['info']['spend']}")
```

---

# 17. High Concurrency Performance Tuning

To scale a single LiteLLM Proxy container to **5,000+ requests/second**:
1. **UVLoop Engine:** Ensure `uvloop` is installed for high-speed asynchronous event loops in Python.
2. **Worker Allocation:** Run `--num_workers` equal to $(2 \times \text{CPU Cores}) + 1$.
3. **HTTP Connection Pooling:** Tune internal `httpx` connection pool limits in `litellm_settings`:
   ```yaml
   litellm_settings:
     client_pool_size: 500
     client_timeout: 60
   ```

---

# 18. Architectural Comparison: LiteLLM vs. Alternatives

```
+-------------------------------------------------------------------------------------------------------+
|                                    AI GATEWAY ARCHITECTURAL MATRIX                                    |
+---------------------+-----------------------------+-----------------------------+---------------------+
| ATTRIBUTE           | LITELLM PROXY               | PORTKEY                     | KONG AI GATEWAY     |
+---------------------+-----------------------------+-----------------------------+---------------------+
| Deployment Model    | **100% Self-Hosted & OSS**   | Cloud SaaS / Hybrid         | Plugin on Kong Core |
| Model Integrations  | **100+ Providers (Widest)** | 50+ Providers               | Limited Providers   |
| OpenAI Standard     | Native 100% Fidelity        | Custom Wrapper SDK          | Lua Bridge          |
| Virtual Key Budgets | Built-in (Postgres/Redis)   | Built-in (Cloud)            | Requires Enterprise |
| Latency Overhead    | **< 10ms (Ultra-Low)**      | Low                         | Low                 |
+---------------------+-----------------------------+-----------------------------+---------------------+
```

---

# 19. Common Mistakes & Anti-Patterns

| Anti-Pattern | Operational Risk | Architectural Fix |
| :--- | :--- | :--- |
| **Giving Master Keys to Apps** | Bypasses all budgets, rate limits, and security guardrails. | Distribute **Virtual Keys** (`/key/generate`) strictly. |
| **Omitting Fallback Models** | Single-provider rate limits or cloud outages crash your UI. | Configure `fallbacks:` groups across distinct providers. |
| **Unbounded Cache TTLs** | Stale prompt completions served to users for days. | Set explicit `default_in_memory_ttl` (e.g., 3600s). |
| **Ignoring Database Connection Pools**| High-concurrency traffic crashes the underlying PostgreSQL DB. | Deploy **PgBouncer** in front of PostgreSQL. |

---

# 20. SRE Production Readiness Checklist

Before routing production traffic through the LiteLLM Proxy:

```
+----------------------------------------------------------------------------------------------------+
|                               SRE LITELLM PRODUCTION READINESS GATE                                |
+----------------------------------------------------------------------------------------------------+
```

### 1. High Availability & Resilience
- [ ] LiteLLM Proxy runs at least **3 stateless replicas** behind a high-availability load balancer.
- [ ] Fallback chains (`fallbacks:`) are defined across at least two independent cloud providers.
- [ ] Redis cluster is configured with replication for distributed rate limiting and caching.

### 2. Security & Virtual Key Governance
- [ ] Master administrative key (`LITELLM_MASTER_KEY`) is stored securely in HashiCorp Vault / AWS Secrets Manager.
- [ ] Microservices utilize Virtual Keys with strict `max_budget` caps and expiration dates.
- [ ] Presidio PII masking or Lakera prompt injection guardrails are active.

### 3. Observability & SRE Alerting
- [ ] Prometheus metrics endpoint (`/metrics`) is scraped by Prometheus or Datadog.
- [ ] PagerDuty alerts fire if `litellm_requests_metric{status="429"}` rate spikes above 1%.
- [ ] Traces stream asynchronously to Opik, Langfuse, or OpenTelemetry collectors.
