# Evaluating LLM Applications with Opik

*Trace model and retrieval calls, evaluate response quality, and track token costs across LLM workflows.*

![Opik — Observability for LLM applications. Trace execution → Evaluate outputs → Review token costs.](assets/opik-medium-article/cover.png)

Consider a customer-facing AI assistant in production.

Your company launches a customer-facing AI Assistant.

You check your Datadog or Prometheus dashboard. Everything looks pristine:

* Latency is **210ms**.
* HTTP status codes are **100% 200 OK**.
* CPU and memory usage are at **15%**.

Your APM tool tells you the system is in perfect health.

Then, your Head of Product storms into Slack:

> *"The AI assistant just told an enterprise client that our competitor's product is better, hallucinated a 90% discount code, and leaked an internal staging API key!"*

**Traditional APM is completely blind to Generative AI.**

In traditional software, status `200 OK` means success. In GenAI, an HTTP 200 can easily contain dangerous hallucinations, toxic misinformation, or catastrophic prompt injection attacks.

Enter **Opik (by Comet ML)**: the open-source, vendor-neutral LLM observability and evaluation platform designed specifically for RAG pipelines, autonomous AI agents, and production LLMs.

Here is the clean mental model you need to master LLMOps and observability with Opik.

## Tracing an LLM execution

When an application calls a traditional microservice, you trace an HTTP call and a SQL query.

When an application calls an **Autonomous AI Agent**, a complex, non-deterministic dance occurs:

![The GenAI execution black box](assets/opik-medium-article/illustration-01.png)

*Figure 1. The GenAI execution black box.*

If the final answer is wrong, **where did it fail?**

* Did the vector database retrieve irrelevant chunks?
* Did the prompt template truncate critical context?
* Or did the LLM hallucinate despite having the correct facts?

**Opik is the X-Ray Machine.**

It breaks down the complex agent chain into **Traces and Spans**, recording the exact input prompt, the retrieved context chunks, the token counts, the latency breakdown, and the final output at every single step.

## Evaluating outputs with model-based judges

You cannot hire a team of humans to read 100,000 production chatbot transcripts every day.

Opik solves this with **Automated Metric Evaluators**:

![Evaluating outputs with model-based judges (flow diagram). Shows Live Production Trace\n(Input + Context + Output); Opik Evaluator Engine (LLM-as-a-Judge); Hallucination Score: 0.0 (Grounded); Answer Relevance: 0.95 (High).](assets/opik-medium-article/diagram-01.png)

*Figure 2. Evaluating outputs with model-based judges (flow diagram).*

Opik evaluates outputs against three critical dimensions:

1. **Hallucination Metric:** Checks whether the output statement is mathematically grounded in the retrieved context chunks.
2. **Answer Relevance:** Checks whether the model actually answered the user's specific question, or deflected with generic filler text.
3. **Context Precision:** Checks whether the vector database retrieved useful chunks or dumped useless noise into the prompt.

## Adding Opik to a Python application

Adding observability to your Python AI application doesn't require rewriting your code:

```python
import opik
from opik import track
from openai import OpenAI

# 1. Initialize client
client = OpenAI()

# 2. Add the @track decorator to any function
@track(name="generate_ai_response")
def ask_assistant(prompt: str) -> str:
    response = client.chat.completions.create(
        model="gpt-4o",
        messages=[{"role": "user", "content": prompt}],
        temperature=0.0
    )
    return response.choices[0].message.content

# 3. Execute!
result = ask_assistant("Explain Kubernetes Ingress in simple terms.")
```

Opik automatically captures:

* Input prompt and output response.
* Exact prompt tokens vs. completion tokens.
* Dollar cost calculated in real-time based on current model pricing.
* Latency and execution timestamps.

## Tracking token usage and cost

In an autonomous agent architecture (like LangGraph or AutoGen), an agent might decide to re-prompt itself in a loop until it reaches a goal.

If an unhandled exception or ambiguous prompt causes an infinite reflection loop, an agent can burn through **$10,000 in OpenAI API credits in a single weekend.**

Opik tracks token consumption in real-time across your entire fleet:

* View cost breakdowns by **Project**, **User**, or **Model**.
* Set automated webhook alerts in Slack or PagerDuty if hourly token spend spikes abnormally.

## How Opik stores telemetry

Many early LLMOps tools used SQLite or MongoDB. They collapsed the moment an enterprise sent 500 requests per second.

Opik is built on **ClickHouse**, an ultra-fast columnar analytical database.

ClickHouse allows Opik to:

* Ingest millions of token spans with zero latency impact on your app.
* Execute lightning-fast aggregate queries (e.g., *"Show me the P99 latency of all GPT-4o traces containing the tag 'production' over the last 30 days"*).
* Run completely **self-hosted and air-gapped** inside your own Kubernetes cluster.

## LLM observability checklist

1. **Never Run LLM Judges Synchronously in the User Request Path:** Evaluating whether an output is hallucinated using an LLM takes 2–3 seconds. Always run evaluators asynchronously in background queues so your user experiences zero added latency.
2. **Scrub PII Before Tracing:** Never send raw credit card numbers or Social Security numbers to your trace logs. Use Opik's transform hooks to sanitize PII at the edge.
3. **Use Golden Datasets Before Model Upgrades:** Never upgrade from `gpt-4-turbo` to `gpt-4o` without running an Opik benchmark evaluation against a versioned dataset of 500 verified test cases.
4. **Track Context Recall Separately from Generation:** If your RAG app fails, 80% of the time it’s a **retrieval problem**, not an LLM problem. Measure whether your vector database returned the right chunks before blaming the model.

## Key takeaways

Generative AI does not have to be an unpredictable black box.

When you instrument your applications with Opik:

* Non-deterministic outputs become **measurable**.
* Agent failures become **debuggable**.
* Production token costs become **transparent**.

*What’s the strangest or most expensive LLM hallucination you’ve encountered in production? Are you running evaluations in your CI/CD pipelines yet? Let’s chat in the comments!*
