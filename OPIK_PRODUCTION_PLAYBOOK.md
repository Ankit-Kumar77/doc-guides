# Tracing and Evaluating Production LLM Apps with Opik

- **Audience** — Platform Engineers, SREs, MLOps Engineers, AI/LLM Application Architects, Data Scientists
- **Target Engine** — Opik (Comet ML Open Source v1.0+ / Python & TypeScript SDKs)
- **Suggested Confluence location** — Infrastructure Architecture / Platform Engineering / GenAI & LLM Observability

## Executive summary

**Opik** is an open-source, enterprise-grade LLM observability, distributed tracing, and evaluation platform tailored for Generative AI applications, Retrieval-Augmented Generation (RAG) pipelines, and autonomous AI agents. Unlike traditional APM tools (Datadog, Prometheus) that only inspect CPU, memory, and HTTP status codes, Opik provides deep semantic visibility into token consumption, hallucination metrics, prompt drift, context precision, and automated LLM-as-a-Judge evaluations.

## 1. Executive Overview

### The Generative AI Black Box Crisis

Traditional software is deterministic: input `X` always yields output `Y`. If an HTTP endpoint returns status `200 OK`, APM tools mark the service as healthy.

Generative AI breaks this entire operational model:

1. **The Silent Failure Mode:** An LLM can return an `HTTP 200 OK` in 180ms, but the payload contains a dangerous hallucination, toxic misinformation, or leaked internal database credentials.
2. **Exploding Token Ingestion Costs:** Without granular tracing, a buggy agent loop or un-optimized vector retrieval prompt can consume millions of OpenAI/Anthropic tokens in minutes.
3. **Complex Multi-Step Agent Chains:** In an autonomous agent or RAG pipeline, a failure could originate in the vector database query, the prompt template, the re-ranking model, or the final generation step.

![The Generative AI Black Box Crisis (flow diagram). Shows Traditional APM (Datadog / Prometheus); User Prompt; LLM Microservice; OpenAI API.](assets/opik-enterprise-guide/diagram-01.png)

*Figure 1. The Generative AI Black Box Crisis (flow diagram).*

## 2. Architecture & Core Engine Deep Dive

Opik operates as a cloud-native, distributed architecture optimized for high-speed analytical queries over massive text payloads and token vectors:

![Architecture & Core Engine Deep Dive (flow diagram). Shows Application Tier (Python / TypeScript SDKs); FastAPI Backend (@track); LangChain / LlamaIndex Agent; LiteLLM / Custom Python Worker.](assets/opik-enterprise-guide/diagram-02.png)

*Figure 2. Architecture & Core Engine Deep Dive (flow diagram).*

### Why ClickHouse for LLMOps?

LLM traces contain multi-megabyte payloads (system prompts, retrieved document chunks, embeddings, token metadata). Traditional relational databases (PostgreSQL/MySQL) buckle under high-concurrency trace writes. Opik leverages **ClickHouse**, an ultra-fast columnar analytical database capable of indexing and querying billions of LLM token spans with sub-second aggregate latency.

## 3. Tracing Hierarchy: Projects, Traces & Spans

Opik structures LLM telemetry into a clean three-tier hierarchy:

![Tracing Hierarchy Projects Traces & Spans (flow diagram). Shows Project: 'customer-support-agent'; Trace: End-to-End User Interaction (UUID: 7a8f-...); Root Span: Agent Execution (Total Duration: 1,840ms); Nested Execution Spans.](assets/opik-enterprise-guide/diagram-03.png)

*Figure 3. Tracing Hierarchy Projects Traces & Spans (flow diagram).*

- **Trace:** Represents the entire end-to-end user request or agent workflow.
- **Span:** An individual atomic unit of work within a trace (e.g., embedding generation, database retrieval, prompt template rendering, API inference call).
- **Metadata & Tags:** Arbitrary key-value pairs (e.g., `user_tier: enterprise`, `environment: production`) attached to spans for slicing and dicing metrics.

## 4. Automated Framework Integrations

Opik provides drop-in integrations requiring zero custom tracing boilerplate:

```python
# 1. Automatic OpenAI SDK Tracing
from opik.integrations.openai import track_openai
import openai

# Wraps client to automatically trace all completions, token usage, and latency
client = track_openai(openai.OpenAI())

response = client.chat.completions.create(
    model="gpt-4o",
    messages=[{"role": "user", "content": "Explain Kubernetes Ingress in one sentence."}]
)
```

### Supported Native Integrations:

- **LangChain & LangGraph:** Automatically instruments chains, tools, and agent graph states via native callbacks.
- **LlamaIndex:** Captures query engines, retrievers, synthesizers, and node post-processors.
- **LiteLLM:** Unified multi-model proxy logging across 100+ LLMs.
- **Anthropic / Bedrock / Groq:** First-class provider wrapper support.

## 5. Token Usage & Real-Time Cost Engine

Model providers charge differently for prompt (input) tokens versus completion (output) tokens. Opik maintains an internal pricing registry to calculate costs in real-time:

**Cost** = (input tokens × input rate) + (output tokens × output rate).

| MODEL | INPUT TOKENS | OUTPUT TOKENS | TOTAL LATENCY | CALCULATED COST ($) |
| --- | --- | --- | --- | --- |
| `gpt-4o` | 1,240 | 180 | 1,420 ms | $0.00710 |
| `claude-3-5-sonnet` | 2,850 | 410 | 2,110 ms | $0.01470 |
| `llama-3-70b-groq` | 890 | 140 | 280 ms | $0.00069 |

## 6. LLM-as-a-Judge & Metric Evaluators

Opik provides built-in evaluators that execute in offline batches or asynchronous production streams:

![LLM-as-a-Judge & Metric Evaluators (flow diagram). Shows Completed Trace: Input + Context + Output; Opik Evaluator Engine (LLM-as-a-Judge); 1. Hallucination Metric (0.0 to 1.0); 2. Answer Relevance (Cosine Similarity & Semantic Fit).](assets/opik-enterprise-guide/diagram-04.png)

*Figure 4. LLM-as-a-Judge & Metric Evaluators (flow diagram).*

### Implementing an Automated Hallucination Metric
```python
from opik.evaluation.metrics import HallucinationMetric

# Evaluates whether the LLM output is grounded in the retrieved context
evaluator = HallucinationMetric()

score = evaluator.score(
    input="Where is the company headquarters?",
    context=["Our main corporate headquarters is located in Austin, Texas."],
    output="The corporate headquarters is situated in Austin, Texas."
)

print(f"Hallucination Score: {score.value} | Reason: {score.reason}")
# score.value == 0.0 (Grounded / Zero Hallucination)
```

## 7. Datasets & Model Benchmarking

Before deploying a prompt or model change to production, evaluate it against a golden dataset:

```python
import opik
from opik.evaluation import evaluate
from opik.evaluation.metrics import AnswerRelevanceMetric

client = opik.Opik()

# 1. Create or fetch a Golden Evaluation Dataset
dataset = client.get_or_create_dataset(name="production-qa-golden-dataset")

# 2. Define the LLM task function
def llm_task(dataset_item):
    return {"output": "Austin, Texas"}

# 3. Execute comparative benchmark experiment
experiment_results = evaluate(
    dataset=dataset,
    task=llm_task,
    scoring_metrics=[AnswerRelevanceMetric()],
    experiment_name="gpt-4o-vs-claude-35-benchmark"
)
```

## 8. Prompt Versioning & Dynamic Pulls

Hardcoding prompts inside application code is an anti-pattern. Opik allows developers to maintain version-controlled prompts with Jinja2 variable substitution:

```python
import opik

client = opik.Opik()

# 1. Fetch production-approved prompt template dynamically from Opik
prompt = client.get_prompt(name="customer-support-system-prompt")

# 2. Format with dynamic runtime variables
formatted_prompt = prompt.format(
    user_name="Alice",
    company_name="Acme Corp"
)
```

## 9. Complete Production Pipeline Breakdown

Below is a production-grade, hardened Python microservice demonstrating nested tracing, metadata injection, error tracking, and custom score logging.

```python
import os
import opik
from opik import track
from openai import OpenAI

# Initialize Opik Client pointing to self-hosted or cloud instance
os.environ["OPIK_PROJECT_NAME"] = "enterprise-rag-gateway"
client = OpenAI()

@track(name="retrieve_context", capture_input=True)
def retrieve_vector_chunks(query: str) -> list[str]:
    # Simulate Vector DB retrieval (Pinecone / Qdrant)
    return [
        "Kubernetes Ingress manages external Layer 7 HTTP/HTTPS routing to internal services.",
        "An Ingress Controller is required to fulfill Ingress resources (e.g., NGINX, Envoy)."
    ]

@track(name="generate_answer", capture_input=True)
def generate_llm_response(query: str, context: list[str]) -> str:
    system_prompt = f"Answer the user query based strictly on the context:\n" + "\n".join(context)
    
    response = client.chat.completions.create(
        model="gpt-4o",
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": query}
        ],
        temperature=0.0
    )
    return response.choices[0].message.content

@track(name="rag_pipeline_orchestrator")
def execute_rag_pipeline(user_query: str, user_id: str) -> dict:
    # Attach runtime SRE metadata to the root trace
    opik_context = opik.get_current_trace()
    if opik_context:
        opik_context.update(
            tags=["production", "rag-v2"],
            metadata={"user_id": user_id, "region": "us-east-1"}
        )

    # 1. Retrieve Knowledge Chunks
    chunks = retrieve_vector_chunks(user_query)

    # 2. Generate LLM Inference
    answer = generate_llm_response(user_query, chunks)

    # 3. Log Custom Business Metric Score
    if opik_context:
        opik_context.log_feedback_score(
            name="context_retrieval_count",
            value=len(chunks),
            reason="Retrieved 2 relevant knowledge chunks from vector index."
        )

    return {"query": user_query, "answer": answer}

if __name__ == "__main__":
    result = execute_rag_pipeline("What is Kubernetes Ingress?", user_id="usr_8921")
    print(f"Agent Output: {result['answer']}")
```

## 10. Hands-On Implementation Lab

Deploy a complete self-hosted Opik observability stack locally using Docker Compose.

### Step 1: Docker Compose Lab (`docker-compose.yml`)
```yaml
version: '3.8'

services:
  # ClickHouse Columnar Analytical Storage Engine
  clickhouse:
    image: clickhouse/clickhouse-server:24.3-alpine
    environment:
      - CLICKHOUSE_USER=default
      - CLICKHOUSE_PASSWORD=opik_secret
    ports:
      - "8123:8123" # HTTP API
      - "9000:9000" # Native TCP
    volumes:
      - clickhouse-data:/var/lib/clickhouse

  # Redis Ingestion Queue
  redis:
    image: redis:7.2-alpine
    ports:
      - "6379:6379"

  # Opik Backend API Engine
  opik-backend:
    image: cometml/opik-backend:latest
    environment:
      - CLICKHOUSE_HOST=clickhouse
      - CLICKHOUSE_PORT=8123
      - CLICKHOUSE_USER=default
      - CLICKHOUSE_PASSWORD=opik_secret
      - REDIS_HOST=redis
      - REDIS_PORT=6379
    ports:
      - "5173:5173" # Web UI & REST API
    depends_on:
      - clickhouse
      - redis

volumes:
  clickhouse-data:
```

### Step 2: Launch the Stack
```bash
docker compose up -d
# Open your browser to http://localhost:5173 to access the Opik Dashboard!
```

### Step 3: Configure Local Python Environment
```bash
pip install opik openai
export OPIK_URL_OVERRIDE="http://localhost:5173/api"
export OPIK_PROJECT_NAME="sre-local-lab"
```

### Step 4: Emit a Trace and View in Dashboard

Run the Python script from Section 9 and refresh `http://localhost:5173`. You will instantly see the trace hierarchy, token breakdown, and cost estimation!

### Step 5: Cleanup
```bash
docker compose down -v
```

## 11. Production RAG (Retrieval-Augmented Generation) Observability

Debugging RAG requires evaluating both the **Retrieval** phase and the **Generation** phase separately:

![Production RAG (Retrieval-Augmented Generation) Observability (flow diagram). Shows User Query; 1. Retrieval Phase\n(Vector DB: Pinecone/Qdrant); Retrieval Metrics:\n- Context Relevance: Are chunks relevant?\n- Context Recall: Did we miss info?\n- Latency: < 50ms; 2. Generation Phase\n(LLM: Claude / GPT-4).](assets/opik-enterprise-guide/diagram-05.png)

*Figure 5. Production RAG (Retrieval-Augmented Generation) Observability (flow diagram).*

## 12. Guardrails, PII Masking & Security

Under GDPR and HIPAA compliance, raw customer PII (credit cards, Social Security numbers) must **never be stored in trace payloads**:

```python
import re
from opik import track

def sanitize_pii(text: str) -> str:
    # Redact email addresses and credit cards before telemetry emission
    text = re.sub(r'[\w\.-]+@[\w\.-]+\.\w+', '[REDACTED_EMAIL]', text)
    text = re.sub(r'\b\d{4}-\d{4}-\d{4}-\d{4}\b', '[REDACTED_CARD]', text)
    return text

@track(name="sanitized_prompt_step", transform_input=lambda x: {"prompt": sanitize_pii(x["prompt"])})
def execute_safe_llm(prompt: str):
    # Executes with sanitized trace logs
    pass
```

## 13. High-Throughput Cluster Scaling

When processing **10,000+ LLM traces/second**:

1. **Asynchronous Batching:** Configure the Opik Python SDK to buffer traces in memory and flush over background daemon threads:
   ```python
   import opik
   opik.configure(use_batching=True, batch_size=200, flush_interval=2.0)
   ```

2. **ClickHouse Partitioning:** Ensure ClickHouse tables are partitioned by `toYYYYMM(timestamp)` with background TTL cleanup rules.

## 14. CI/CD Automated Evaluation Gates

Block pull requests in GitHub Actions if a prompt modification causes hallucination rates to increase or context precision to drop:

```yaml
# .github/workflows/eval-gate.yml
name: "LLM Quality Gate"
on: [pull_request]

jobs:
  evaluate-prompts:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with: { python-version: "3.11" }

      - name: Run Opik Benchmarking Suite
        env:
          OPIK_API_KEY: ${{ secrets.OPIK_API_KEY }}
          OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
        run: |
          python -m pytest tests/test_llm_evaluations.py --assert-min-relevance=0.85 --assert-max-hallucination=0.05
```

## 15. Troubleshooting & Incident Response Runbook

![Troubleshooting & Incident Response Runbook (flow diagram). Shows LLM Production Incident; Check: OPIK_URL_OVERRIDE, API Key, Redis Queue worker backlog; Check: Unbounded chat history loops; runaway agent reflection; Check: LLM-as-a-judge running synchronously instead of background async.](assets/opik-enterprise-guide/diagram-06.png)

*Figure 6. Troubleshooting & Incident Response Runbook (flow diagram).*

## 16. Real-Time Production Alerting

Configure webhooks in Opik to notify Slack or PagerDuty when:

- **Hallucination Rate** exceeds **5%** over a 15-minute window.
- **Hourly Token Spend** spikes above **$150/hour** (DDoS / loop detection).
- **Time To First Token (TTFT)** degrades beyond **2,500ms**.

## 17. Governance, GDPR & Air-Gapped Mode

For financial and defense institutions, Opik can be deployed **100% air-gapped**:

- Self-host all images inside internal Kubernetes clusters via Helm.
- Zero outbound telemetry connections to external cloud providers.
- ClickHouse data stored on encrypted persistent volumes with strict IAM controls.

## 18. Architectural Comparison: Opik vs. Competitors

| ATTRIBUTE | OPIK (Comet ML) | LANGSMITH | ARIZE PHOENIX |
| --- | --- | --- | --- |
| License | **100% Open-Source (Apache)** | Proprietary SaaS (Paid) | Open Source |
| Self-Hosting | **Trivial** (Docker / K8s) | Complex Enterprise Only | Trivial |
| Storage Engine | **ClickHouse Columnar TSDB** | Managed Proprietary Cloud | In-Memory / SQLite |
| Ecosystem Lock-in | **Zero** (Framework-Agnostic) | LangChain Centric | OpenInference |
| Production Scale | **Millions of Traces/sec** | High (SaaS-managed) | Moderate |

## 19. Common Mistakes & Anti-Patterns

| Anti-Pattern | Operational Risk | Architectural Fix |
| :--- | :--- | :--- |
| **Running LLM Judges Synchronously**| Adds 3 seconds of latency to every end-user API request! | Run evaluations asynchronously via background queues. |
| **Logging Unsanitized PII** | Violates GDPR/HIPAA compliance by storing credit cards in ClickHouse. | Use input/output sanitization transformers before tracing. |
| **Missing Project Isolation** | Staging, dev, and production traces mixed in a single project. | Separate by environment (`OPIK_PROJECT_NAME=app-production`). |
| **Untracked Model Temperature** | Non-reproducible benchmark experiments. | Always log hyperparameters (`temperature`, `top_p`) in span metadata. |

## 20. SRE Production Readiness Checklist for GenAI

Before promoting any GenAI, Agent, or RAG pipeline into production:

### 1. Instrumentation & Telemetry

- [ ] Root pipelines and child spans declare explicit `@track` decorators with descriptive names.
- [ ] Token usage, model identifiers, and hyperparameters are captured across all LLM inference calls.
- [ ] Asynchronous batching (`use_batching=True`) is active in high-throughput production workers.

### 2. Quality, Evaluation & Guardrails

- [ ] Automated evaluation gates check Hallucination and Relevance metrics in CI/CD before release.
- [ ] PII sanitization filters scrub credit cards, emails, and passwords from trace payloads.
- [ ] LLM-as-a-Judge evaluations run strictly in background asynchronous pipelines.

### 3. Reliability, Cost & Storage

- [ ] Hourly token cost alert thresholds are configured in Slack/PagerDuty.
- [ ] ClickHouse data retention policies (TTL) are active to manage storage consumption.
- [ ] Self-hosted Opik backend runs with multi-replica redundancy behind an internal load balancer.
