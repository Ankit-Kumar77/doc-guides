# LiteLLM in Practice: Routing, Fallbacks, and Budget Controls

*Use an OpenAI-compatible gateway to route requests across model providers and apply access, budget, and cache policies.*

![LiteLLM — Requests through an AI gateway. Application client → LiteLLM proxy → Model providers.](assets/litellm-medium-article/cover.png)

It’s 2:00 PM on a Monday.

An unexpected traffic spike pushes your application beyond its model provider’s rate limit.

Then, every user in your application sees this dreaded error:

> **`HTTP 429: Rate limit reached for default-gpt-4o. Please try again in 42 seconds.`**

Your app grinds to a halt. You scramble to switch your code to Claude 3.5 Sonnet or AWS Bedrock.

Except you can't do it quickly.

Anthropic uses a completely different API structure, Bedrock requires AWS SigV4 cryptographic request signing, and your backend engineers need three days to rewrite, test, and deploy the code.

**Your multi-model architecture is broken.**

In traditional software, we would never hardcode raw upstream vendor APIs directly into 50 microservices. We would put an **API Gateway** in the middle.

Enter **LiteLLM**: the open-source, high-speed reverse proxy that standardizes over 100+ LLMs into a single, unified **OpenAI-compatible endpoint**.

Here is how modern platform engineers use LiteLLM to eliminate rate limits, slash costs, and build bulletproof AI platforms.

## One gateway for multiple providers

Think of LiteLLM like traveling the world with a **Universal Travel Adapter**:

![The LiteLLM gateway mental model](assets/litellm-medium-article/illustration-01.png)

*Figure 1. The LiteLLM gateway mental model.*

Your applications don't need 15 different SDKs. They all use the standard **OpenAI client library** pointing to your internal gateway:
```python
# Every app in your company uses this standard format!
client = OpenAI(
    base_url="https://litellm.company.internal/v1",
    api_key="sk-litellm-virtual-key"
)
```

Whether you request `gpt-4o`, `claude-3-5-sonnet`, `mistral-large`, or a local `ollama` model, **LiteLLM translates the inputs, normalizes streaming Server-Sent Events (SSE), and returns a standard OpenAI response.**

## Fallbacks for rate limits and outages

What happens when your primary provider throttles your account with a `429 Too Many Requests` or suffers an outage?

With LiteLLM, you define a **Fallback Chain** in your configuration:

```yaml
# config.yaml
router_settings:
  routing_strategy: "latency-based-routing"
  fallbacks:
    - enterprise-model: ["claude-bedrock", "gpt-4o-azure"]
```

![Fallbacks for rate limits and outages](assets/litellm-medium-article/illustration-02.png)

*Figure 2. Fallbacks for rate limits and outages.*

If Anthropic direct is rate-limited, LiteLLM catches the error in milliseconds and immediately replays the request against AWS Bedrock or Azure OpenAI.

**Your users never see a 429 error. Your application never drops a connection.**

## Scoping access with virtual keys

Giving developers or microservices your master OpenAI or Anthropic API key is a financial disaster waiting to happen.

If a developer writes an unhandled `while` loop in an AI agent, they can burn through **$5,000 in API credits overnight.**

LiteLLM solves this with **Virtual Keys**:

```bash
# Generate a Virtual Key with a hard $50 monthly budget
curl -X POST http://localhost:4000/key/generate \
  -H "Authorization: Bearer master-secret-key" \
  -d '{
    "max_budget": 50.00,
    "budget_duration": "30d",
    "rpm_limit": 60,
    "models": ["gpt-4o-mini"]
  }'
```

* **Hard Budget Caps:** The moment that key spends $50.01, LiteLLM blocks further requests, protecting your company's credit card.
* **Rate Limits:** Enforce Requests-Per-Minute (RPM) and Tokens-Per-Minute (TPM) per team.
* **Model Whitelists:** Prevent junior developers from accidentally querying expensive reasoning models when a lightweight model is sufficient.

## Caching with Redis

How many times a day do your users ask the exact same customer support question or process the exact same document?

Every repeated prompt sent to OpenAI costs money and takes 1.5 seconds of latency.

LiteLLM includes native **Redis Caching**:

```yaml
litellm_settings:
  cache: true
  cache_type: "redis"
  cache_params:
    url: "redis://default:secret@redis:6379/0"
```

When an identical prompt arrives:

1. LiteLLM checks Redis.
2. It returns the cached response in **3 milliseconds**.
3. It bypasses upstream model providers completely.

**Latency drops from 1,800ms to 3ms. Your token bill drops by 40%–60%.**

## Running LiteLLM Proxy locally

You can spin up your own enterprise AI gateway right now using Docker:

```bash
# 1. Run the LiteLLM container
docker run \
  -v $(pwd)/config.yaml:/app/config.yaml \
  -e LITELLM_MASTER_KEY=sk-master-key-1234 \
  -e OPENAI_API_KEY=your-real-openai-key \
  -p 4000:4000 \
  ghcr.io/berriai/litellm:main-v1.35.0 \
  --config /app/config.yaml --port 4000
```

Now, query your local proxy using standard `curl` or the OpenAI Python library:

```bash
curl http://localhost:4000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer sk-master-key-1234" \
  -d '{
    "model": "gpt-4o",
    "messages": [{"role": "user", "content": "Why is LiteLLM awesome?"}]
  }'
```

## AI gateway operations checklist

1. **Always Configure Fallback Groups:** Never rely on a single model endpoint. Always pair OpenAI with Anthropic or AWS Bedrock for business-critical features.
2. **Never Run Without a Dead-Man Budget Cap:** Every virtual key must have an explicit `max_budget`. Unbounded keys are an invitation to cloud bill disasters.
3. **Use Presidio PII Masking at the Edge:** Enable LiteLLM's built-in Presidio hooks to scrub customer credit cards and emails before prompts leave your VPC.
4. **Deploy Behind a Load Balancer:** The LiteLLM Proxy is completely stateless. Run 3+ replicas behind an AWS NLB or Kubernetes Ingress to achieve high-availability scale.

## Key takeaways

The AI landscape is moving too fast to tightly couple your code to individual model vendors.

When you put LiteLLM at your edge:

* You gain **multi-cloud vendor independence**.
* You eliminate **429 rate limit outages**.
* You control **enterprise spend and security** from a single control plane.

*What’s your current multi-model strategy? Have you been hit by LLM rate limits in production? Let’s chat in the comments!*
