# GitHub Actions — Architecture, Reusable Workflows, OIDC, Ephemeral ARC Runners & Enterprise CI/CD Operations

> **Document Metadata**
> - **Author:** Principal Site Reliability Engineer (SRE) & Cloud Infrastructure Architect
> - **Target Audience:** Platform Engineers, SREs, DevOps Architects, Security Operations, Software Leads
> - **Status:** Approved / Enterprise Production Standard
> - **Target Engine:** GitHub Actions (Cloud & GitHub Enterprise Server / Actions Runner Controller ARC v2)
> - **Confluence Space:** Infrastructure Architecture / Platform Engineering / CI/CD Automation

---

## Executive Summary & Document Map

GitHub Actions is a cloud-native, event-driven workflow automation platform tightly integrated into the GitHub ecosystem. Modern enterprise usage has transitioned past simple single-file scripts to **Reusable Workflows**, **OpenID Connect (OIDC)** passwordless cloud authentication, and **Actions Runner Controller (ARC)** for auto-scaling ephemeral Kubernetes compute, eliminating long-lived credentials and billable minute waste.

```
       +---------------------------------------------------------------------------------+
       |                                   DOCUMENT MAP                                  |
       +---------------------------------------------------------------------------------+
       | 1. Executive Overview & Problem        | 11. Matrix Builds & Dynamic Topologies |
       | 2. Architecture & Core Concepts        | 12. Caching Strategies & GHA Cache     |
       | 3. Runner Topologies: Cloud vs ARC     | 13. Artifacts & Release Engineering    |
       | 4. Workflow Syntax & Variable Scopes   | 14. Enterprise Governance & Rulesets   |
       | 5. Custom Actions: Composite vs Docker | 15. Ephemeral ARC Runners on K8s       |
       | 6. Reusable Workflows (workflow_call)  | 16. Troubleshooting & Incident Runbook |
       | 7. Secrets Management & OIDC (AWS/GCP) | 17. Cost Optimization & Concurrency    |
       | 8. Security Hardening & Supply Chain   | 18. Comparison: GHA vs Jenkins vs GitLab|
       | 9. Complete Production Pipeline YAML   | 19. Common Mistakes & Anti-Patterns    |
       | 10. Hands-On Implementation Lab (act)  | 20. SRE Production Readiness Checklist |
       +---------------------------------------------------------------------------------+
```

---

# 1. Executive Overview

### The Legacy CI/CD Fragmentation Crisis
Prior to GitHub Actions, organizations relied on disconnected third-party CI/CD servers (Jenkins, TeamCity, Travis CI). This introduced severe operational friction:
1. **Context Switching & Webhook Fragility:** Developers pushed code to GitHub, waited for external webhooks to fire, and switched between multiple tabs and credential portals to view build logs.
2. **Static Runner Waste:** Dedicated virtual machines sat idle overnight, consuming cloud compute costs, while choking during peak release windows.
3. **Permanent Credential Vulnerabilities:** Connecting external CI tools to cloud providers required generating long-lived, high-privilege IAM access keys (`AKIA...`) stored in static secret vaults—a prime target for supply-chain attacks.

```mermaid
flowchart TD
    subgraph LegacyCI ["Legacy Fragmented CI/CD Model"]
        GitRepo["GitHub Repository"] -->|Fragile Webhook| ExtServer["External CI Server (Jenkins / TeamCity)"]
        ExtServer --> StaticRunner["Static VMs (Idle Waste / Dirty State)"]
        ExtServer -->|Long-Lived IAM Keys (Security Risk)| Cloud["AWS / Azure / GCP"]
    end

    subgraph NativeGHA ["Modern GitHub Actions Cloud-Native Model"]
        GH_Event["GitHub Event (Push, PR, Release, Issue)"] --> WorkflowEngine["Native Actions Workflow Engine"]
        WorkflowEngine --> ARC["Ephemeral Kubernetes Runners (ARC Autoscaling)"]
        WorkflowEngine -->|OIDC Short-Lived JWT Tokens (Zero Passwords!)| CloudNative["AWS / Azure / GCP"]
    end

    classDef bad fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef good fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class LegacyCI bad;
    class NativeGHA good;
```

### Core Problems Solved by GitHub Actions
- **Single Pane of Glass:** Code, pull request reviews, automated tests, security scans, and deployment environments live together inside GitHub.
- **Event-Driven Execution:** Workflows can trigger on 35+ native events (e.g., `pull_request`, `push`, `release`, `issues`, `workflow_dispatch`, `schedule`).
- **Zero-Trust Identity with OIDC:** Authenticates directly to AWS, Azure, and Google Cloud using cryptographic JWT exchange, eliminating static API keys.
- **Supply-Chain Security:** Native support for signed commits, secret scanning, Dependabot alerts, and immutable SHA pinning.

---

# 2. Architecture & Core Concepts

Understanding the relationship between events, workflows, jobs, and steps is foundational:

```mermaid
flowchart TD
    Event["1. GitHub Event (e.g., Pull Request Opened)"] --> WF["2. Workflow (.github/workflows/deploy.yml)"]
    
    subgraph WF_Boundary ["Workflow Execution Engine"]
        Job1["Job A: Unit Tests (runs-on: ubuntu-latest)"]
        Job2["Job B: Linting (runs-on: ubuntu-latest)"]
        Job3["Job C: Container Build & Deploy (needs: [Job A, Job B])"]
        
        Job1 --> Job3
        Job2 --> Job3
    end

    subgraph Steps_Inside_Job3 ["Steps inside Job C (Executed sequentially on single runner)"]
        Step1["Step 1: actions/checkout@v4"]
        Step2["Step 2: Authenticate via OIDC"]
        Step3["Step 3: Docker Build & Push"]
    end

    WF --> Job1 & Job2
    Job3 -.-> Steps_Inside_Job3

    classDef event fill:#1a237e,stroke:#3949ab,stroke-width:2px,color:#fff;
    classDef job fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    classDef step fill:#263238,stroke:#455a64,stroke-width:2px,color:#fff;
    class Event event;
    class Job1,Job2,Job3 job;
    class Step1,Step2,Step3 step;
```

### Core Definitions
- **Workflow:** An automated configurable process defined in YAML under `.github/workflows/`.
- **Event:** A specific activity that triggers a workflow (e.g., `pull_request: types: [opened, synchronize]`).
- **Job:** A set of steps executed on the **same runner**. By default, jobs execute **in parallel** unless decoupled via `needs: [job_name]`.
- **Step:** An individual task (either a shell command `run:` or an action `uses:`). Steps run sequentially within a job.
- **Runner:** An operating system instance (GitHub-hosted VM or self-hosted container) equipped with the Actions runner daemon.

---

# 3. Runner Topologies: Cloud vs. Self-Hosted vs. ARC

```
+-------------------------------------------------------------------------------------------------------+
|                                    RUNNER INFRASTRUCTURE COMPARISON                                   |
+---------------------+-----------------------------+-----------------------------+---------------------+
| RUNNER TYPE         | HOSTING & MANAGEMENT        | BEST USE CASES              | TRADE-OFFS          |
+---------------------+-----------------------------+-----------------------------+---------------------+
| **GitHub-Hosted**   | Fully managed by GitHub     | Standard open-source and    | Billable minutes;   |
| (Ubuntu/Win/macOS)  | (Clean VM per job)          | public cloud workloads      | static hardware caps|
| **Self-Hosted VM**  | Manually managed EC2/VMs    | Legacy on-prem network VPNs | Security risks; dirty|
|                     |                             |                             | workspace leftovers |
| **Actions Runner**  | Ephemeral Kubernetes Pods   | **Enterprise Standard:**    | Requires Kubernetes |
| **Controller (ARC)**| managed via K8s Operator    | Auto-scaling, secure, cheap | cluster management  |
+---------------------+-----------------------------+-----------------------------+---------------------+
```

---

# 4. Workflow Syntax & Variable Scopes

GitHub Actions evaluates context variables using the `${{ <expression> }}` syntax.

```mermaid
flowchart LR
    Global["1. Workflow env: Global (All Jobs)"] --> JobScope["2. Job env: Specific to Runner"]
    JobScope --> StepScope["3. Step env: Specific to Task"]

    classDef env fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class Global,JobScope,StepScope env;
```

### Variable Precedence & Contexts
- `github.*`: Metadata about the triggering event (e.g., `${{ github.actor }}`, `${{ github.sha }}`, `${{ github.ref }}`).
- `env.*`: Custom environment variables defined at workflow, job, or step level.
- `secrets.*`: Encrypted credentials defined at repository, environment, or organization level.
- `steps.<step_id>.outputs.*`: Data emitted by a preceding step.

---

# 5. Custom Actions: Composite vs. Docker vs. JavaScript

When standard steps repeat across multiple workflows, package them into a Custom Action:

```
+-------------------------------------------------------------------------------------------------------+
|                                        CUSTOM ACTION ARCHITECTURE                                     |
+---------------------+-----------------------------+-----------------------------+---------------------+
| TYPE                | IMPLEMENTATION              | ADVANTAGES                  | DISADVANTAGES       |
+---------------------+-----------------------------+-----------------------------+---------------------+
| **Composite**       | Pure YAML combining shell   | Fastest to write; zero      | Cannot perform deep |
| *(Recommended)*     | scripts and other actions   | compilation overhead        | Node.js API logic   |
| **JavaScript / TS** | Node.js compiled with NCC   | Fast startup; rich NPM ecosystem;| Requires build step |
|                     | (`@actions/core`, `@actions/exec`)| runs natively on runner   | (`dist/index.js`)   |
| **Docker Container**| Dockerfile executed at      | Complete OS isolation;      | Slow startup (must  |
|                     | runtime                     | custom binary dependencies  | pull/build container|
+---------------------+-----------------------------+-----------------------------+---------------------+
```

### Composite Action Blueprint (`action.yml`)
```yaml
# .github/actions/setup-backend/action.yml
name: "Setup Backend Environment"
description: "Installs Go, caches modules, and sets up linters"

inputs:
  go-version:
    description: "Target Golang version"
    required: false
    default: "1.22"

runs:
  using: "composite"
  steps:
    - name: Set up Go
      uses: actions/setup-go@v5
      with:
        go-version: ${{ inputs.go-version }}
        cache: true

    - name: Install GolangCI-Lint
      run: |
        curl -sSfL https://raw.githubusercontent.com/golangci/golangci-lint/master/install.sh | sh -s -- -b $(go env GOPATH)/bin v1.56.2
      shell: bash
```

---

# 6. Reusable Workflows (`workflow_call`)

Reusable Workflows enable platform engineering teams to maintain a single golden CI/CD pipeline in a central repository, which application teams invoke with a few lines of YAML.

```mermaid
flowchart LR
    AppRepo["Application Repo\n(.github/workflows/ci.yml)"] -->|Invokes via uses: with inputs| CentralRepo["Platform Repo\n(.github/workflows/reusable-build.yml)"]
    CentralRepo --> Pipeline["Standardized Execution:\n- Snyk Scan\n- SonarCloud Gate\n- Docker Buildx\n- OIDC Deploy"]

    classDef app fill:#263238,stroke:#455a64,stroke-width:2px,color:#fff;
    classDef cent fill:#1565c0,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class AppRepo app;
    class CentralRepo cent;
```

### 1. The Caller Workflow (`app-repo/.github/workflows/ci.yml`)
```yaml
name: Application CI/CD
on:
  push:
    branches: [main]

jobs:
  call-enterprise-pipeline:
    uses: company-org/shared-workflows/.github/workflows/standard-pipeline.yml@v2.4.0
    with:
      app-name: "payment-service"
      environment: "production"
    secrets:
      AWS_ROLE_ARN: ${{ secrets.PROD_AWS_ROLE_ARN }}
```

### 2. The Called Reusable Workflow (`shared-workflows/.github/workflows/standard-pipeline.yml`)
```yaml
name: Standard Enterprise Pipeline
on:
  workflow_call:
    inputs:
      app-name:
        required: true
        type: string
      environment:
        required: true
        type: string
    secrets:
      AWS_ROLE_ARN:
        required: true

jobs:
  build-and-deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Build Application
        run: echo "Compiling ${{ inputs.app-name }} for ${{ inputs.environment }}"
```

---

# 7. Secrets Management & OIDC Passwordless Cloud Authentication

Hardcoding static AWS Access Keys (`AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`) in GitHub Secrets is an outdated security failure mode. 

**OpenID Connect (OIDC)** allows GitHub Actions to assume IAM roles dynamically via cryptographic JSON Web Tokens (JWT).

```mermaid
sequenceDiagram
    autonumber
    actor Runner as Actions Runner
    participant OIDC as GitHub OIDC Token Provider
    participant AWS as AWS Security Token Service (STS)
    participant Cloud as AWS Cloud Infrastructure (EKS / S3)

    Runner->>OIDC: Request short-lived OIDC JWT Token
    OIDC-->>Runner: Signed JWT (Contains repository, branch, actor claims)
    Runner->>AWS: sts:AssumeRoleWithWebIdentity (Presents JWT)
    Note over AWS: Verifies GitHub signature & validates trust policy<br/>(Repo must equal: "company-org/payment-service")
    AWS-->>Runner: Temporary Cloud Credentials (Valid for 15-60 minutes)
    Runner->>Cloud: Deploys resources securely!
```

### AWS IAM Trust Policy
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
        },
        "StringLike": {
          "token.actions.githubusercontent.com:sub": "repo:company-org/payment-service:ref:refs/heads/main"
        }
      }
    }
  ]
}
```

---

# 8. Security Hardening & Supply Chain Security

The GitHub Actions runner is an execution perimeter. A compromised action can exfiltrate entire source repositories.

```mermaid
flowchart TD
    subgraph DefenseDepth ["Enterprise Actions Hardening Posture"]
        Pin["1. Pin Actions to Immutable Full Commit SHA\n(e.g., actions/checkout@b4ffde65f...)"]
        Perms["2. Enforce Least-Privilege permissions: block\n(contents: read, id-token: write)"]
        Inject["3. Neutralize Script Injection Attacks\n(Pass untrusted inputs via env variables, NOT ${{ }})"]
        SecretMask["4. Automatic Secret Masking & Branch Protection"]
    end

    DefenseDepth --> Safe["Zero Supply-Chain Vulnerabilities"]

    classDef sec fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    class DefenseDepth sec;
```

### Preventing Script Injection Attacks
Never insert untrusted user input directly into inline shell scripts:

```yaml
# ❌ VULNERABLE: Direct expression interpolation in bash
- name: Log Issue Title
  run: echo "Issue title is: ${{ github.event.issue.title }}"
  # An attacker naming an issue: "Test `rm -rf /`" executes arbitrary code!

# ✅ SECURE: Pass through environment variables
- name: Log Issue Title Safely
  env:
    ISSUE_TITLE: ${{ github.event.issue.title }}
  run: echo "Issue title is: ${ISSUE_TITLE}"
```

---

# 9. Complete Production End-to-End Workflow

Below is a complete, production-hardened pipeline implementing least privilege, OIDC authentication, Docker Buildx caching, and Slack alerts.

```yaml
name: "Production Delivery Pipeline"

on:
  push:
    branches: [main]
  pull_request:
    branches: [main]

# 1. Least Privilege Permissions
permissions:
  contents: read
  id-token: write       # Required for OIDC AWS authentication
  pull-requests: write

# 2. Concurrency Control: Cancels in-flight PR builds on new commit
concurrency:
  group: ${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true

jobs:
  test:
    name: "Unit & Security Testing"
    runs-on: ubuntu-latest
    steps:
      - name: Checkout Source Code
        uses: actions/checkout@b4ffde65f46336ab88eb53be808477a3936bae11 # v4.1.1

      - name: Setup Node.js Runtime
        uses: actions/setup-node@60edb5dd545a775178f525247059d6428249dc18 # v4.0.2
        with:
          node-version: 20
          cache: "npm"

      - name: Install & Test
        run: |
          npm ci
          npm test -- --coverage

  build-and-push:
    name: "Container Build & Push"
    needs: [test]
    if: github.ref == 'refs/heads/main' && github.event_name == 'push'
    runs-on: ubuntu-latest
    environment: production

    steps:
      - name: Checkout Source Code
        uses: actions/checkout@b4ffde65f46336ab88eb53be808477a3936bae11

      - name: Setup Docker Buildx
        uses: docker/setup-buildx-action@f95db51fddba0c2d1ec667646a06c2ce06100226 # v3.0.0

      - name: Configure AWS Credentials via OIDC
        uses: aws-actions/configure-aws-credentials@e3ddf4a3c99b037d62695f2bc55013a25da9402c # v4.0.2
        with:
          role-to-assume: arn:aws:iam::123456789012:role/github-actions-prod-ecr-role
          aws-region: us-east-1

      - name: Login to Amazon ECR
        id: login-ecr
        uses: aws-actions/amazon-ecr-login@062b18b96a7aff071d4dc91bc00c4c1a7945b076 # v2.0.1

      - name: Build, Tag, and Push Container Image
        uses: docker/build-push-action@4a13e500e05cf64e737b5498269c0266adfb6029 # v5.1.0
        with:
          context: .
          push: true
          tags: ${{ steps.login-ecr.outputs.registry }}/payment-service:${{ github.sha }}
          cache-from: type=gha
          cache-to: type=gha,mode=max
```

---

# 10. Hands-On Implementation Lab

You can test GitHub Actions workflows locally on your workstation without committing to GitHub using **`act`** (Docker-based execution).

### Step 1: Install `act` and Prepare Local Repository
```bash
# Install act on MacOS/Linux
curl https://raw.githubusercontent.com/nektos/act/master/install.sh | sudo bash

# Create directory structure
mkdir -p .github/workflows
```

### Step 2: Create a Local Test Workflow (`.github/workflows/local-lab.yml`)
```yaml
name: Local Lab Workflow
on: [push]

jobs:
  run-diagnostics:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout Workspace
        uses: actions/checkout@v4

      - name: Display Runner Telemetry
        run: |
          echo "=== RUNNER SYSTEM TELEMETRY ==="
          echo "Kernel: $(uname -a)"
          echo "Current Path: $(pwd)"
          echo "Triggering Event: ${{ github.event_name }}"
```

### Step 3: Run the Workflow Locally
```bash
# Run the workflow inside a standard Docker container simulating an Ubuntu runner
act push -W .github/workflows/local-lab.yml
```

---

# 11. Matrix Builds & Dynamic Topologies

Test applications across multiple runtimes and OS platforms concurrently:

```yaml
jobs:
  matrix-test:
    runs-on: ${{ matrix.os }}
    strategy:
      fail-fast: false       # Continues other OS builds if one fails
      max-parallel: 4        # Controls simultaneous runner slots
      matrix:
        os: [ubuntu-latest, windows-latest]
        node-version: [18, 20]
        exclude:
          - os: windows-latest
            node-version: 18

    steps:
      - uses: actions/checkout@v4
      - name: Setup Node
        uses: actions/setup-node@v4
        with:
          node-version: ${{ matrix.node-version }}
      - run: npm test
```

---

# 12. Caching Strategies & GitHub Actions Cache (GHA)

Optimize pipeline runtimes by caching dependencies and Docker layers:

```mermaid
flowchart LR
    JobStart["Workflow Job Starts"] --> CacheCheck{"Cache Hit on package-lock.json?"}
    CacheCheck -->|YES| Restore["Restore Cache in 2s\n(Skip npm install!)"]
    CacheCheck -->|NO| Download["Download from npm Registry (45s)"]
    Download --> Save["Save Cache to GHA Storage"]

    classDef cache fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class JobStart,CacheCheck,Restore,Download,Save cache;
```

### Docker Buildx Cache via `type=gha`
```yaml
- name: Build Container with GitHub Actions Cache
  uses: docker/build-push-action@v5
  with:
    cache-from: type=gha
    cache-to: type=gha,mode=max
```
*Stores Docker build cache directly inside GitHub's distributed backend, cutting image build times from 8 minutes down to 40 seconds.*

---

# 13. Artifacts & Release Engineering

Pass files between jobs and publish semantic releases:

```yaml
# Job 1: Build & Upload Artifact
- name: Archive Production Build Artifacts
  uses: actions/upload-artifact@v4
  with:
    name: compiled-app
    path: dist/
    retention-days: 7

# Job 2: Download Artifact
- name: Retrieve Build Artifacts
  uses: actions/download-artifact@v4
  with:
    name: compiled-app
    path: dist/
```

---

# 14. Enterprise Governance, Policies & Rulesets

At the enterprise organization level, platform administrators enforce compliance policies:
1. **Repository Rulesets:** Require passing specific status checks before code can be merged into `main`.
2. **Allowed Actions Policy:** Restrict organization repositories to **only** run actions authored by GitHub or certified marketplace partners.
3. **Environment Protection Gates:** Enforce manual approval from platform leads before deployments to the `production` environment proceed.

---

# 15. Ephemeral ARC (Actions Runner Controller) on Kubernetes

**ARC v2** is the cloud-native standard for self-hosted enterprise runners. It deploys runners as **ephemeral Kubernetes Pods** that scale automatically based on the GitHub webhook queue.

```mermaid
flowchart TD
    subgraph GitHubCloud ["GitHub.com / Enterprise Server"]
        Event["Build Queued: runs-on: arc-runner-set"]
    end

    subgraph KubernetesCluster ["Enterprise Kubernetes Cluster"]
        Controller["ARC ScaleSet Controller Daemon"]
        RunnerPool["Auto-Scaling Runner Pods"]

        Controller <-->|Polls / Webhook| GitHubCloud
        Controller -->|Spawns Ephemeral Pods| RunnerPool
    end

    RunnerPool -->|Executes Job & Terminates Pod| Pod["Pod Destroyed (Zero Dirty State!)"]

    classDef arc fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    class GitHubCloud,KubernetesCluster,Controller,RunnerPool,Pod arc;
```

---

# 16. Troubleshooting & Incident Response Runbook

```mermaid
flowchart TD
    Err["GitHub Actions Failure"] --> Type{Error Category?}

    Type -->|OIDC TOKEN ASSUME ROLE FAILS| OIDC_Err["Fix: Check IAM Trust Policy sub string for branch/repo mismatch"]
    Type -->|RUNNER OUT OF DISK SPACE| Disk["Fix: Use docker image prune or add cleanup steps"]
    Type -->|RATE LIMIT EXCEEDED (403)| Rate["Fix: Authenticate API requests with GITHUB_TOKEN"]
    Type -->|DEPENDENCY CACHE CORRUPTED| Cache["Fix: Bump cache key string (e.g., v2-cache-)"]

    classDef root fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef diag fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class Err root;
    class OIDC_Err,Disk,Rate,Cache diag;
```

### Enable Debug Diagnostics in Actions
Add repository secret or pass at runtime:
- `ACTIONS_STEP_DEBUG: true` (Prints verbose execution traces for every step).
- `ACTIONS_RUNNER_DEBUG: true` (Prints runner daemon network and environment telemetry).

---

# 17. Cost Optimization & Concurrency

Billable minute management is vital for cloud engineering budgets:
- **macOS Runners cost 10x** more than Linux runners ($0.08 vs $0.008/min).
- **Windows Runners cost 2x** more than Linux ($0.016 vs $0.008/min).

### The SRE Concurrency Saver
Cancel stale, in-progress builds when a developer pushes three commits in rapid succession:
```yaml
concurrency:
  group: ${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true
```
*Immediately aborts the previous build, saving hundreds of billable hours per month!*

---

# 18. Architectural Comparison: GHA vs. Jenkins vs. GitLab CI

```
+-------------------------------------------------------------------------------------------------------+
|                                    CI/CD PLATFORM ARCHITECTURAL MATRIX                                |
+---------------------+-----------------------------+-----------------------------+---------------------+
| ATTRIBUTE           | GITHUB ACTIONS              | ENTERPRISE JENKINS          | GITLAB CI           |
+---------------------+-----------------------------+-----------------------------+---------------------+
| Maintenance Burden  | **Zero (SaaS)** or ARC      | High (Controller/Plugins)   | Moderate (Runners)  |
| Cloud Auth          | **Native OIDC** (Zero keys) | Requires Vault / Plugins    | Native OIDC         |
| Security Hardening  | Dependabot + SHA pinning    | Groovy Sandbox              | Standard Runners    |
| Developer Velocity  | **Fastest** (Single portal) | Moderate                    | Fast                |
| Custom Extensions   | Composite & JS Actions      | Shared Libraries (Groovy)   | CI Components       |
+---------------------+-----------------------------+-----------------------------+---------------------+
```

---

# 19. Common Mistakes & Anti-Patterns

| Anti-Pattern | Operational Risk | Architectural Fix |
| :--- | :--- | :--- |
| **Pinning Actions to Floating Tags (`@v4`)**| Supply-chain compromise; malicious tag overwrite attacks. | Pin strictly to full commit SHAs (`@b4ffde65f...`). |
| **Storing AWS Keys in Secrets** | Static credentials can be compromised or exfiltrated. | Migrate completely to **OIDC** (`aws-actions/configure-aws-credentials`). |
| **Omitting Concurrency Groups** | Multi-commit pushes waste runner hours and skew test results. | Use `concurrency: cancel-in-progress: true`. |
| **Direct Script Injection** | Expression inlining `${{ github.event... }}` allows remote code execution. | Always pass untrusted inputs through environment variables. |

---

# 20. SRE Production Readiness Checklist

Before moving any GitHub Actions workflow into enterprise production:

```
+----------------------------------------------------------------------------------------------------+
|                          SRE GITHUB ACTIONS PRODUCTION READINESS GATE                              |
+----------------------------------------------------------------------------------------------------+
```

### 1. Security & Identity
- [ ] Cloud authentication uses **OIDC**; zero permanent access keys stored in Secrets.
- [ ] Workflows declare explicit least-privilege `permissions:` blocks (`contents: read`).
- [ ] All third-party actions are pinned to **full commit SHAs** with Dependabot enabled.
- [ ] Untrusted inputs are assigned to environment variables, not interpolated in `run:` scripts.

### 2. Performance & Cost Optimization
- [ ] `concurrency: cancel-in-progress: true` is configured on all branch and PR workflows.
- [ ] Docker builds leverage `cache-from: type=gha` and `cache-to: type=gha,mode=max`.
- [ ] Dependency caches (`setup-node`, `setup-go`, `actions/cache`) are verified active.

### 3. Governance & Quality Gates
- [ ] Workflows deploy through defined **GitHub Environments** with required reviewers enabled.
- [ ] Organization-level repository rulesets enforce passing status checks before merging.
