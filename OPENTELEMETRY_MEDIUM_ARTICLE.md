# OpenTelemetry in Practice: Traces, Collector Pipelines, and Sampling

*Instrument services with a vendor-neutral pipeline and use trace context and sampling to manage telemetry volume.*

![OpenTelemetry — The Collector pipeline. Receivers → Processors → Exporters.](assets/opentelemetry-medium-article/cover.png)

Telemetry costs can rise quickly as services and traffic grow.

It usually unfolds like this:

Your company migrates to microservices. To get visibility, you install a proprietary APM agent (Datadog, Dynatrace, or New Relic). You import their custom SDK into 80 microservices. It feels like magic.

Then, six months later, your CFO storms into the engineering all-hands:

> *"Why are we spending $65,000 a month just to monitor our applications? That's more than our actual cloud compute bill!"*

You want to switch to a cheaper backend or an open-source stack like Grafana Tempo and Prometheus. But you can't.

Your code is completely coupled to vendor-specific libraries. Ripping them out would take three months of engineering time.

**You are trapped in vendor lock-in.**

Enter **OpenTelemetry (OTel)**: the open-source, vendor-neutral CNCF standard that has become the single most important project in cloud-native infrastructure since Kubernetes.

Here is the clean mental model you need to understand OpenTelemetry without getting lost in jargon.

## A vendor-neutral telemetry pipeline

Think of traditional observability like traveling across 20 countries, where every single country has a proprietary wall socket, voltage, and plug shape.

You have to buy 20 different chargers, and if you change hotels, none of your electronics work.

**OpenTelemetry is the Universal Travel Adapter.**

![The universal adapter mental model](assets/opentelemetry-medium-article/illustration-01.png)

*Figure 1. The universal adapter mental model.*

With OpenTelemetry:

1. You instrument your application **once** using vendor-neutral OTel APIs.
2. Your apps send data over a single, open standard protocol (**OTLP**).
3. The **OpenTelemetry Collector** acts as an edge router, letting you ship that exact same telemetry stream to Grafana, Datadog, Prometheus, or Honeycomb—with zero code changes!

## Traces, metrics, logs, and baggage

Everyone talks about the "Three Pillars of Observability," but modern distributed systems actually rely on four signals:

1. **Traces:** The end-to-end journey of a single request across 10 microservices, showing exact latency bottlenecks and error points.
2. **Metrics:** Aggregated numbers over time (CPU utilization, requests per second, error rate ratios).
3. **Logs:** Timestamped text event records with structured context.
4. **Baggage (The Secret Weapon):** User-defined key-value pairs (like `tenant_id` or `user_tier`) passed along the trace context across service boundaries.

### The Real Superpower: Correlation

In legacy monitoring, logs, metrics, and traces live in separate silos.

With OpenTelemetry, **they are unified by design**. A log line contains the `trace_id` and `span_id`. A metric histogram can link directly to trace exemplars.

When an alert fires, you jump from a metric spike directly to the exact distributed trace, and down to the specific log line in one click.

## Context propagation across services

How does Service B know it's handling a child request from Service A?

Through **W3C Context Propagation**:

![Context propagation across services](assets/opentelemetry-medium-article/illustration-02.png)

*Figure 2. Context propagation across services.*

As long as your HTTP clients, gRPC channels, and message queues (Kafka, RabbitMQ) forward that standard `traceparent` header, your distributed trace stays unbroken across hundreds of microservices.

## Inside the OpenTelemetry Collector

The OpenTelemetry Collector is an ultra-fast proxy daemon written in Go. It operates like a factory assembly line:

![Inside the OpenTelemetry Collector](assets/opentelemetry-medium-article/illustration-03.png)

*Figure 3. Inside the OpenTelemetry Collector.*

1. **Receivers:** Ingest data via OTLP (gRPC port `4317` or HTTP port `4318`).
2. **Processors:**
   - **`memory_limiter`:** Prevents OOM crashes.
   - **`batch`:** Bundles events together to optimize network bandwidth.
   - **`attributes/redact`:** Scrubs credit cards, tokens, and passwords.
3. **Exporters:** Dispatches telemetry to your target backends.

## Head and tail sampling

Most engineering teams make a catastrophic mistake with tracing: **Head-Based Sampling**.

With Head Sampling, your microservice rolls a die the instant a request arrives: *"Should I record this trace? 10% chance yes, 90% chance no."*

The problem? **You cannot predict if a request will fail before it happens.** If your payment gateway crashes on a request that wasn't sampled, you have zero traces to debug the incident!

### The Solution: Tail-Based Sampling

With **Tail Sampling**, the OpenTelemetry Collector buffers traces in memory for 10 seconds until the entire request lifecycle finishes. Then it evaluates smart policies:

![Incoming request completes](assets/opentelemetry-medium-article/illustration-04.png)

*Figure 4. Incoming request completes.*

By keeping 100% of errors and slow requests while dropping 98% of routine healthy traffic, **you slash your telemetry storage costs by 80% without losing a single critical incident trace.**

## Telemetry operations checklist

1. **Always put `memory_limiter` first:** In your collector configuration, the memory limiter must always be the very first processor in the pipeline to prevent sudden traffic spikes from crashing the daemon.
2. **Beware of High-Cardinality Metrics:** Never put dynamic strings like `user_id`, `email`, or `order_uuid` into metric labels. This will destroy your metric database. Put dynamic IDs into **Trace Attributes** instead.
3. **Use the OpenTelemetry Operator for Kubernetes:** Don't write custom boilerplate code in every microservice. Use the OTel Kubernetes Operator to automatically inject instrumentation at runtime with a simple annotation:
   ```yaml
   instrumentation.opentelemetry.io/inject-java: "true"
   ```

4. **Scrub PII at the Edge:** Use collector processors to mask Authorization headers, session cookies, and personal data before data ever leaves your cluster.

## Key takeaways

Observability is no longer about buying an expensive proprietary dashboard. It’s about **data ownership**.

When you standardize on OpenTelemetry:

* You own your telemetry pipeline end-to-end.
* You can switch or add backends in 5 minutes with a simple YAML change.
* Your developers learn one unified API that works across Go, Java, Python, Node, and Rust.

*Are you currently running OpenTelemetry in production, or are you still relying on vendor agents? What’s been your biggest hurdle? Let me know in the comments!*
