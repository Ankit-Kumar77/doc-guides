# 19-day DevOps publishing calendar

The series is for developers moving into DevOps, SRE, and platform engineering. Start with source control and containers, then advance to Kubernetes, reliability, observability, and AI infrastructure. Day 1 is the date you choose to launch.

## Daily publishing workflow

1. **Medium** — Use the article preview to copy the title, subtitle, and body. Verify commands before publishing and add a tested example, original observation, or trade-off from your own experience. Replace image upload markers with their PNGs and add the disclosed credits where applicable.
2. **LinkedIn** — Pick one draft, edit it in your voice, and replace the URL placeholder with the live Medium story. Give readers one takeaway they can use without opening the article.
3. **X** — Copy the post from the table and add the live Medium URL. Attach the most useful diagram when it helps explain the point. Check the final length in the composer.
4. **Track results** — Record the three live URLs and check each post after the same interval, such as 48 hours. Track Medium reads, LinkedIn and X engagement, and new followers on each platform. Review the first seven days and use reader questions to decide which topics deserve a follow-up.

Medium asks authors to disclose AI-generated or AI-assisted text and to identify AI-generated images in their captions. It restricts wider distribution for undisclosed AI-generated or AI-assisted writing, and its Partner Program excludes primarily AI-generated writing from the paywall. Use a disclosure that describes the work accurately. For example, “I used AI to help draft this article.” Add details about your testing or edits only when they are true. [Medium AI content policy](https://help.medium.com/hc/en-us/articles/22576852947223-Artificial-Intelligence-AI-content-policy)

## Publishing queue

The X drafts intentionally leave space for the live story link. Publish the Medium story first so its URL is available for the two social posts.

After each tutorial and its LinkedIn post, publish the production playbook on Medium a few days later. Then share its separate LinkedIn follow-up with the live playbook URL. [Production playbook follow-up drafts](index.html#production-linkedin)

| Day | Medium preview | LinkedIn draft | X draft |
| --- | --- | --- | --- |
| 1 | [GitHub](medium/github-medium-article.html) | [GitHub](linkedin/github-linkedin-post.html) | Learn GitHub with one small change. Edit a README on a branch, open a PR, merge it, and tag the result. That takes you from a local commit to a release you can point back to. |
| 2 | [Linux SRE](medium/linux-sre-medium-article.html) | [Linux SRE](linkedin/linux-sre-linkedin-post.html) | High load average with idle CPU? Check for tasks waiting on I/O before adding capacity. A single load number can hide very different bottlenecks. |
| 3 | [Docker](medium/docker-medium-article.html) | [Docker](linkedin/docker-linkedin-post.html) | Try a multi-stage Docker build. Keep compilers and build tools in the build stage, then copy the runtime artifacts you need into the final image. Measure the size before and after. |
| 4 | [GitHub Actions](medium/github-actions-medium-article.html) | [GitHub Actions](linkedin/github-actions-linkedin-post.html) | Before you reuse a GitHub Actions workflow across repos, check who can call it and what its token can do. A shared workflow spreads its permissions model as well as its build steps. |
| 5 | [Groovy](medium/groovy-medium-article.html) | [Groovy](linkedin/groovy-linkedin-post.html) | A Groovy closure can refer to variables from the scope where it was created. That helps explain both the convenience and the surprises in a Jenkins Pipeline DSL. |
| 6 | [Jenkins](medium/jenkins-medium-article.html) | [Jenkins](linkedin/jenkins-linkedin-post.html) | When several Jenkinsfiles start repeating the same stages, move a stable pattern into a versioned shared library. Keep the application-specific decisions visible in the Jenkinsfile. |
| 7 | [Terraform and OpenTofu](medium/terraform-medium-article.html) | [Terraform and OpenTofu](linkedin/terraform-linkedin-post.html) | A Terraform plan tells you what will change. Before applying it, check the state backend, workspace, and any replacements. A correct-looking change in the wrong environment is still an incident. |
| 8 | [Ansible](medium/ansible-medium-article.html) | [Ansible](linkedin/ansible-linkedin-post.html) | Run the same Ansible playbook twice and inspect the second recap. Unexpected changes often point to a task that needs a clearer desired state or a better change condition. |
| 9 | [Kubernetes](medium/kubernetes-core-medium-article.html) | [Kubernetes](linkedin/kubernetes-core-linkedin-post.html) | A Kubernetes Pod is disposable. Its controller owns the desired state and keeps reconciling toward it. When a Pod keeps returning, check the owning resource before debugging the Pod in isolation. |
| 10 | [NGINX](medium/nginx-medium-article.html) | [NGINX](linkedin/nginx-linkedin-post.html) | A trailing slash in NGINX proxy configuration can change the upstream URI. When the backend returns a surprise 404, compare the original path with what the upstream actually received. |
| 11 | [Kubernetes Ingress](medium/kubernetes-ingress-medium-article.html) | [Kubernetes Ingress](linkedin/kubernetes-ingress-linkedin-post.html) | Debugging Kubernetes Ingress? Verify the host and path match, the intended controller handles the class, and the selected Service has ready endpoints on the correct port. |
| 12 | [Service Mesh](medium/service-mesh-medium-article.html) | [Service Mesh](linkedin/service-mesh-linkedin-post.html) | mTLS gives a service an authenticated peer. Authorization decides whether that peer can call it. Test both an allowed workload and an enrolled workload that should be denied. |
| 13 | [Istio](medium/istio-medium-article.html) | [Istio](linkedin/istio-linkedin-post.html) | An Istio 90/10 route is only part of the check. Inspect the caller's Envoy routes and verify that the canary subset has ready endpoints before you increase its weight. |
| 14 | [Keycloak](medium/keycloak-medium-article.html) | [Keycloak](linkedin/keycloak-linkedin-post.html) | Your browser can sign in to Keycloak while your API should still reject the token. Verify the issuer, audience, expiry, and required permission at the API boundary. |
| 15 | [OpenTelemetry](medium/opentelemetry-medium-article.html) | [OpenTelemetry](linkedin/opentelemetry-linkedin-post.html) | A trace becomes useful when you can follow it across services. Verify that context propagates through your slowest request path before expanding dashboards or sampling. |
| 16 | [VictoriaMetrics](medium/victoriametrics-medium-article.html) | [VictoriaMetrics](linkedin/victoriametrics-linkedin-post.html) | Before adding a metric label, estimate how many values it can take. A user ID or request ID can multiply active series even when your request rate stays flat. |
| 17 | [Chaos Engineering](medium/chaos-engineering-medium-article.html) | [Draft below](#chaos-engineering-linkedin-draft) | A useful chaos experiment starts with a hypothesis, a steady-state metric, and a stop condition. Decide what would make you stop before you introduce the failure. |
| 18 | [LiteLLM](medium/litellm-medium-article.html) | [LiteLLM](linkedin/litellm-linkedin-post.html) | A model fallback is a product decision as well as an availability decision. Test whether the backup meets the same quality, latency, and cost needs for the request you are routing. |
| 19 | [Opik](medium/opik-medium-article.html) | [Opik](linkedin/opik-linkedin-post.html) | Traces help you see what an LLM application did. Evaluations help you check whether the result was good enough. Collect both before treating a lower latency number as an improvement. |

## Chaos Engineering LinkedIn draft

Before introducing a failure, decide what healthy looks like and who can stop the experiment.

Start with one dependency, one hypothesis, and a small blast radius. Watch the user-facing metric during the experiment and compare the result with what you expected. If the stop condition is met, end the experiment and verify recovery.

I put together a walkthrough on planning chaos experiments with Kubernetes and Chaos Mesh.

[Paste Medium article URL]

#ChaosEngineering #SRE #Kubernetes #Reliability

## Scheduling

Medium supports scheduling from the story editor on the web. LinkedIn and X also have scheduling controls in their post composers. For a first run, review the first article and its two social drafts together. Use the verified live Medium URL in the social posts. [Medium scheduling](https://help.medium.com/hc/en-us/articles/216650227-Schedule-to-publish) · [LinkedIn scheduling](https://www.linkedin.com/help/linkedin/answer/a1347212) · [X scheduling](https://help.x.com/en/using-x/how-to-post)
