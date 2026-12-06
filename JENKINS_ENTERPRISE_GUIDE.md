# Jenkins & Jenkins Shared Libraries — Architecture, Ephemeral Cloud Agents, JCasC, Governance & Enterprise CI/CD Operations

> **Document Metadata**
> - **Author:** Principal Site Reliability Engineer (SRE) & Enterprise CI/CD Platform Architect
> - **Target Audience:** Platform Engineers, SREs, DevOps Engineers, Pipeline Architects, Security Operations
> - **Status:** Approved / Enterprise Production Standard
> - **Target Engine:** Jenkins LTS v2.440+ (Configuration as Code v1.75+ / Pipeline v590+)
> - **Confluence Space:** Infrastructure Architecture / Platform Engineering / Continuous Integration (CI/CD)

---

## Executive Summary & Document Map

Jenkins remains the backbone of enterprise continuous integration. However, modern production standards have evolved past brittle, manually configured "snowflake" web consoles and monolithic Freestyle jobs. Modern enterprise Jenkins relies on **Configuration as Code (JCasC)** for controller provisioning, **Ephemeral Kubernetes Agents** for workload isolation, and standardized **Jenkins Shared Libraries (JSL)** to enforce DRY, audited compliance policies across thousands of microservices.

```
       +---------------------------------------------------------------------------------+
       |                                   DOCUMENT MAP                                  |
       +---------------------------------------------------------------------------------+
       | 1. Executive Overview & Problem        | 11. Advanced Flow, Matrix & Parallel   |
       | 2. Scripted vs. Declarative Pipelines  | 12. Secrets Management & Vault Plugin  |
       | 3. Architecture: Controller vs Agents  | 13. Multibranch Pipelines & Webhooks   |
       | 4. Jenkins Shared Libraries (JSL) Deep | 14. Quality Gates & Security Scanners  |
       | 5. JSL Anatomy: vars/, src/, resources/| 15. Ephemeral Kubernetes Build Pods    |
       | 6. Industry-Standard Plugin Ecosystem  | 16. Troubleshooting & Incident Runbook |
       | 7. Jenkins Configuration as Code(JCasC)| 17. High Performance, JVM & Scale     |
       | 8. Security Hardening & Groovy Sandbox | 18. Comparison: Jenkins vs Modern CI   |
       | 9. Complete Production Pipeline YAML   | 19. Common Mistakes & Anti-Patterns    |
       | 10. Hands-On Implementation Lab (Docker)| 20. SRE Production Readiness Checklist |
       +---------------------------------------------------------------------------------+
```

---

# 1. Executive Overview

### The "Snowflake" Jenkins Antipattern
Without rigorous platform governance, Jenkins deployments devolve into "Snowflake Servers"—heavily customized, un-reproducible controllers configured through manual Web UI clicks over several years:
1. **Plugin Dependency Rot ("Plugin Hell"):** Upgrading one plugin breaks five others, paralyzing the platform team.
2. **Build Execution on the Controller:** Developers run heavy compilation, Docker builds, and testing directly on the Jenkins Controller, triggering catastrophic JVM Out-Of-Memory (`OOMKilled`) crashes that take down the entire company's CI/CD.
3. **Pipeline Duplication:** Hundreds of git repositories contain copy-pasted 400-line `Jenkinsfile` scripts. When a security scanner or Docker registry changes, updating every repository requires months of manual effort.

```mermaid
flowchart TD
    subgraph SnowflakeLegacy ["The Legacy Snowflake Jenkins Anti-Pattern"]
        Manual["Manual Web UI Clicks"] --> ControllerDead["Monolithic Jenkins Controller"]
        Builds["Heavy Builds run on Controller"] --> ControllerDead
        ControllerDead --> Crash["OOM Heap Crash / Plugin Dependency Hell"]
    end

    subgraph ModernEnterprise ["The Modern Cloud-Native Jenkins Standard"]
        JCasC["Jenkins Configuration as Code (JCasC YAML)"] --> ControllerLive["Stateless Controller (Zero Builds!)"]
        JSL["Central Jenkins Shared Library (Git)"] --> ControllerLive
        ControllerLive -->|Spawns on demand| K8s["Ephemeral Kubernetes Build Pods\n(Destroyed immediately upon completion)"]
    end

    classDef bad fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef good fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class SnowflakeLegacy bad;
    class ModernEnterprise good;
```

### Core Problems Solved by Modern Enterprise Standards
- **Standardized CI/CD as Code:** The entire controller configuration is declared in a single version-controlled YAML file via **JCasC**.
- **Ephemeral Elastic Agents:** Builds run in isolated Kubernetes Pods that spin up in seconds and vanish upon completion, eliminating resource contention and dirty workspaces.
- **Enterprise Shared Libraries:** Centralizes testing, security scanning, container packaging, and deployment logic into single-line calls (`standardMicroservicePipeline()`).

---

# 2. Pipeline Fundamentals: Scripted vs. Declarative

Jenkins supports two distinct pipeline formats: **Declarative** and **Scripted**.

```
+-------------------------------------------------------------------------------------------------------+
|                                    DECLARATIVE vs. SCRIPTED PIPELINES                                 |
+---------------------+---------------------------------------+-----------------------------------------+
| DIMENSION           | DECLARATIVE PIPELINE (Recommended)    | SCRIPTED PIPELINE                       |
+---------------------+---------------------------------------+-----------------------------------------+
| Syntax Model        | Strict, structured, declarative schema| Groovy-based programming script         |
| Guardrails          | Enforces standard `stages`, `steps`   | Arbitrary loops, method calls, logic    |
| Learning Curve      | Low; easy for developers to parse     | Steep; requires Groovy mastery          |
| Blue Ocean Visual   | 100% compatible with pipeline visualizers| Often renders as a single opaque block|
| Best Use Case       | **95% of enterprise microservices**   | Complex, dynamic runtime stage synthesis|
+---------------------+---------------------------------------+-----------------------------------------+
```

### Declarative Pipeline Core Structure
```groovy
pipeline {
    agent {
        kubernetes {
            yaml '''
apiVersion: v1
kind: Pod
spec:
  containers:
  - name: maven
    image: maven:3.9-eclipse-temurin-17
    command: ['sleep', '99d']
'''
        }
    }
    options {
        timeout(time: 30, unit: 'MINUTES')
        buildDiscarder(logRotator(numToKeepStr: '20'))
        disableConcurrentBuilds()
    }
    stages {
        stage('Compile & Test') {
            steps {
                container('maven') {
                    sh 'mvn clean verify'
                }
            }
        }
    }
    post {
        always {
            cleanWs()
        }
        failure {
            slackSend channel: '#ci-alerts', color: 'danger', message: "Build Failed: ${env.JOB_NAME} #${env.BUILD_NUMBER}"
        }
    }
}
```

---

# 3. Distributed Architecture: Controller vs. Ephemeral Agents

The Jenkins Controller is a **control plane**, not a build engine.

```mermaid
flowchart TD
    subgraph ControllerPlane ["Jenkins Controller Tier (Control Plane Only)"]
        UI["Web Dashboard & REST API"]
        Scheduler["Build Queue & Job Scheduler"]
        Plugins["Plugin Manager (JCasC / Git)"]
        Credentials["Encrypted Credentials Store"]
    end

    subgraph DynamicK8s ["Compute Plane: Dynamic Kubernetes Cluster"]
        Pod1["Ephemeral Pod: Build #101\n(Container: Golang 1.22)"]
        Pod2["Ephemeral Pod: Build #102\n(Container: Node.js 20)"]
        Pod3["Ephemeral Pod: Build #103\n(Container: Python 3.11)"]
    end

    Scheduler -->|Kubernetes API: Spawns on Demand| Pod1 & Pod2 & Pod3
    Pod1 & Pod2 & Pod3 -->|Streams build logs & artifacts over JNLP| ControllerPlane
    Pod1 -.->|Task complete: Auto-Terminated| Term1["Pod Destroyed (Zero Residue)"]

    classDef ctrl fill:#1a237e,stroke:#3949ab,stroke-width:2px,color:#fff;
    classDef agent fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    class ControllerPlane ctrl;
    class DynamicK8s agent;
```

### The SRE Golden Rule: Zero Build Executors on the Controller
Set the Controller's `# of executors` to **`0`**:
- Prevents rogue scripts from consuming the controller's CPU, disk, or memory.
- Ensures a build crash never causes a controller outage.
- Guarantees complete clean-state execution for every build.

---

# 4. Jenkins Shared Libraries (JSL) Deep Dive

Instead of copying 200 lines of pipeline boilerplate into every git repository, an enterprise maintains a single, centrally governed **Jenkins Shared Library**.

```mermaid
flowchart LR
    AppRepo["Application Git Repo\n(Jenkinsfile: 5 Lines!)"] --> Controller["Jenkins Controller"]
    JSL_Repo["Central Shared Library Repo\n(vars/standardPipeline.groovy)"] --> Controller
    Controller --> Composite["Executes Standardized Pipeline:\n- Security Scan\n- SonarQube Gate\n- Docker Build\n- ArgoCD Sync"]

    classDef app fill:#263238,stroke:#455a64,stroke-width:2px,color:#fff;
    classDef jsl fill:#1565c0,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class AppRepo app;
    class JSL_Repo jsl;
```

### The Resulting Application `Jenkinsfile`
With a shared library, an application team's pipeline collapses into this clean, declarative invocation:

```groovy
// Jenkinsfile in microservice repository
@Library('enterprise-shared-library@v2.4.0') _

standardMicroservicePipeline {
    appName        = 'payment-service'
    language       = 'java'
    jdkVersion     = '17'
    sonarQube      = true
    containerPort  = 8080
    slackChannel   = '#payments-alerts'
}
```

---

# 5. JSL Anatomy: `vars/`, `src/`, and `resources/`

A Jenkins Shared Library must adhere strictly to the standardized directory layout:

```
enterprise-shared-library/
├── vars/
│   ├── standardMicroservicePipeline.groovy  # Global custom pipeline DSL step
│   ├── notifySlack.groovy                   # Helper custom step
│   └── runSecurityScan.groovy               # Security wrapper step
├── src/
│   └── com/company/ci/
│       ├── DockerBuilder.groovy             # Reusable pure Groovy business class
│       └── GitUtils.groovy                  # Pure helper utilities
├── resources/
│   └── com/company/ci/
│       └── spotbugs-exclude.xml             # Static configurations / templates
```

### 1. The Global Step (`vars/standardMicroservicePipeline.groovy`)
Files inside `vars/` expose custom keywords available globally in any `Jenkinsfile`:

```groovy
// vars/standardMicroservicePipeline.groovy
def call(Map config = [:]) {
    pipeline {
        agent {
            kubernetes {
                yaml renderPodYaml(config)
            }
        }
        stages {
            stage('Security Lint') {
                steps {
                    sh 'trivy fs --severity HIGH,CRITICAL .'
                }
            }
            stage('Build & Test') {
                steps {
                    sh "mvn clean test"
                }
            }
            stage('Containerize') {
                steps {
                    script {
                        def builder = new com.company.ci.DockerBuilder(this)
                        builder.buildAndPush(config.appName)
                    }
                }
            }
        }
    }
}
```

### 2. Continuation Passing Style (CPS) & `@NonCPS`
Jenkins pauses and serializes pipeline state to disk across steps. If you write raw Groovy methods containing complex loops, regex, or non-serializable objects (like XML parsers), you will encounter `NotSerializableException`.
- Mark standard algorithmic helpers with `@NonCPS`:
```groovy
@NonCPS
def parseCustomJson(String jsonText) {
    // Pure fast Groovy execution without pipeline checkpoint overhead
    return new groovy.json.JsonSlurper().parseText(jsonText)
}
```

---

# 6. Industry-Standard Plugin Ecosystem

Installing 150 random plugins is the fastest route to an unmaintainable controller. Standardize strictly on these core plugins:

```
+-------------------------------------------------------------------------------------------------------+
|                                  ESSENTIAL ENTERPRISE PLUGIN MATRIX                                   |
+---------------------+-----------------------------+---------------------------------------------------+
| PLUGIN              | PRIMARY PURPOSE             | ARCHITECTURAL VALUE                               |
+---------------------+-----------------------------+---------------------------------------------------+
| **configuration-as-code**| Controller automation       | Defines all Jenkins settings in reproducible YAML|
| **kubernetes**      | Dynamic compute scaling     | Provisions ephemeral build pods in K8s on demand  |
| **workflow-aggregator**| Pipeline engine           | Provides Declarative and Scripted Pipeline DSL    |
| **git / github-branch-source**| SCM Integration   | Discovers branches and PRs automatically          |
| **credentials-binding**| Secret management         | Injects secrets safely with automatic CLI masking|
| **role-strategy**   | Fine-grained RBAC           | Enforces Project and Folder-level authorization   |
| **sonar**           | Code quality gates          | Fails pipelines if code coverage drops < 80%      |
+---------------------+-----------------------------+---------------------------------------------------+
```

---

# 7. Jenkins Configuration as Code (JCasC)

JCasC allows the platform team to build, destroy, and recreate the Jenkins Controller in seconds from version-controlled YAML.

```mermaid
flowchart LR
    Git["Git: jenkins.yaml"] --> Init["JCasC Bootstrapper"]
    Init --> Controller["Configured Controller:\n- Security & RBAC\n- Cloud Providers (K8s)\n- System Settings\n- Pre-Loaded Shared Libraries"]

    classDef jcasc fill:#0d47a1,stroke:#1976d2,stroke-width:2px,color:#fff;
    class Git,Init,Controller jcasc;
```

### Production `jenkins.yaml` Configuration
```yaml
jenkins:
  systemMessage: "PRODUCTION ENTERPRISE JENKINS - MANAGED STRICTLY VIA JCASC"
  numExecutors: 0
  mode: EXCLUSIVE
  scmCheckoutRetryCount: 3

  # Configure Dynamic Kubernetes Cloud Provider
  clouds:
    - kubernetes:
        name: "kubernetes"
        serverUrl: "https://kubernetes.default.svc"
        jenkinsUrl: "http://jenkins-service.monitoring.svc:8080"
        containerCapStr: "100"
        templates:
          - name: "standard-maven"
            label: "maven-agent"
            containers:
              - name: "maven"
                image: "maven:3.9-eclipse-temurin-17"
                command: "sleep"
                args: "99d"

  # Enforce Role-Based Authorization Strategy
  authorizationStrategy:
    roleBased:
      roles:
        global:
          - name: "admin"
            permissions:
              - "Overall/Administer"
            assignments:
              - "platform-admins-group"
          - name: "read-only"
            permissions:
              - "Overall/Read"
              - "Job/Read"
            assignments:
              - "authenticated"

# Pre-load Global Jenkins Shared Library automatically
unclassified:
  globalLibraries:
    libraries:
      - name: "enterprise-shared-library"
        defaultVersion: "main"
        retriever:
          modernSCM:
            scm:
              git:
                remote: "https://github.com/company-org/jenkins-shared-library.git"
                credentialsId: "github-service-token"
```

---

# 8. Security Hardening & Groovy Sandbox

```mermaid
flowchart TD
    subgraph HardeningPerimeter ["Jenkins Controller Hardening Posture"]
        NoRoot["Run Container as Non-Root (UID 1000)"]
        Sandbox["Strict Groovy Script Sandbox (Block System.exit)"]
        SecretMask["Automatic Secret Masking in Build Logs"]
        AgentSec["Agent-to-Controller Subsystem Enabled"]
    end

    HardeningPerimeter --> Protected["Zero Vulnerabilities & Audit-Compliant"]

    classDef sec fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    class HardeningPerimeter sec;
```

### Critical Security Guardrails
1. **Never Approve Arbitrary In-Process Scripts:** Run all pipelines inside the **Groovy Sandbox**. Scripts requesting approval for `java.lang.System.exit` or raw filesystem access must be immediately rejected.
2. **Agent-to-Controller Security Subsystem:** Ensure the Master/Agent access control subsystem is enabled. This blocks compromised worker agents from reading credentials or sensitive configuration files directly from the controller's disk.
3. **Dedicated GitHub App Credentials:** Replace human personal access tokens (PATs) with a dedicated **GitHub App** featuring scoped repository permissions and short-lived tokens.

---

# 9. Complete Production Pipeline Breakdown

Below is a complete enterprise declarative pipeline incorporating multi-container build pods, quality gates, security scans, and clean Slack notifications.

```groovy
pipeline {
    agent {
        kubernetes {
            yaml '''
apiVersion: v1
kind: Pod
metadata:
  labels:
    tier: jenkins-agent
spec:
  containers:
  - name: build-tools
    image: maven:3.9-eclipse-temurin-17
    command: ['sleep', '99d']
  - name: security-tools
    image: aquasec/trivy:0.48.0
    command: ['sleep', '99d']
  - name: docker-builder
    image: gcr.io/kaniko-project/executor:debug
    command: ['sleep', '99d']
'''
        }
    }
    
    environment {
        APP_NAME    = 'order-processing'
        IMAGE_TAG   = "${env.BUILD_NUMBER}-${env.GIT_COMMIT.take(7)}"
        REGISTRY    = "registry.company.internal"
    }

    stages {
        stage('Quality & Unit Tests') {
            steps {
                container('build-tools') {
                    sh 'mvn clean test'
                }
            }
            post {
                always {
                    junit '**/target/surefire-reports/*.xml'
                }
            }
        }

        stage('Security Vulnerability Scan') {
            steps {
                container('security-tools') {
                    sh 'trivy fs --exit-code 1 --severity CRITICAL .'
                }
            }
        }

        stage('Containerize (Kaniko)') {
            steps {
                container('docker-builder') {
                    sh """
                    /kaniko/executor \
                      --context=dir://. \
                      --destination=${REGISTRY}/${APP_NAME}:${IMAGE_TAG} \
                      --cache=true
                    """
                }
            }
        }
    }

    post {
        failure {
            slackSend channel: '#alerts-ci', color: 'danger', message: "🚨 Build Failed: ${env.JOB_NAME} #${env.BUILD_NUMBER}"
        }
        success {
            slackSend channel: '#alerts-ci', color: 'good', message: "✅ Build Succeeded: ${env.JOB_NAME} #${env.BUILD_NUMBER}"
        }
    }
}
```

---

# 10. Hands-On Implementation Lab

Test Jenkins Configuration as Code and Shared Library compilation locally using Docker Compose.

### Step 1: Lab Architecture (`docker-compose.yml`)
```yaml
version: '3.8'

services:
  jenkins-controller:
    image: jenkins/jenkins:lts-jdk17
    user: root
    ports:
      - "8080:8080"
      - "50000:50000"
    environment:
      - CASC_JENKINS_CONFIG=/var/jenkins_home/casc_configs/jenkins.yaml
      - JAVA_OPTS=-Djenkins.install.runSetupWizard=false
    volumes:
      - ./casc_configs:/var/jenkins_home/casc_configs
      - jenkins-data:/var/jenkins_home

volumes:
  jenkins-data:
```

### Step 2: Create JCasC Manifest (`casc_configs/jenkins.yaml`)
```yaml
jenkins:
  systemMessage: "LOCAL LAB JENKINS CONTROLLER (AUTOMATED VIA JCASC)"
  numExecutors: 2
  mode: NORMAL

security:
  queueItemAuthenticator:
    authenticators:
      - global:
          strategy: triggeringUsersAuthorizationStrategy

unclassified:
  location:
    url: "http://localhost:8080/"
```

### Step 3: Launch and Verify
```bash
# 1. Start controller (Skips setup wizard automatically!)
docker compose up -d

# 2. Open browser to http://localhost:8080
# Notice that Jenkins is instantly live, configured, and ready with zero setup clicks!

# 3. View automated startup logs
docker compose logs -f jenkins-controller
```

### Step 4: Cleanup
```bash
docker compose down -v
```

---

# 11. Advanced Flow Control: Parallel & Matrix

Accelerate build suites by distributing tasks concurrently across multiple worker pods:

```groovy
stage('Parallel Testing Suite') {
    parallel {
        stage('Unit Tests') {
            steps {
                sh 'mvn test -Dtest=*UnitTest'
            }
        }
        stage('Integration Tests') {
            steps {
                sh 'mvn test -Dtest=*IntegrationTest'
            }
        }
        stage('Frontend E2E Tests') {
            steps {
                sh 'npm run test:e2e'
            }
        }
    }
}
```

---

# 12. Secrets Management & Vault Integration

Never write passwords or tokens inside pipelines. Inject credentials securely at runtime:

```groovy
steps {
    withCredentials([usernamePassword(credentialsId: 'database-credentials', 
                                     usernameVariable: 'DB_USER', 
                                     passwordVariable: 'DB_PASS')]) {
        // Jenkins automatically masks $DB_PASS in console output with ****
        sh './run-migrations.sh --user=$DB_USER --password=$DB_PASS'
    }
}
```

For enterprise teams running **HashiCorp Vault**, use the official Vault plugin to dynamically generate short-lived credentials that expire immediately after the build finishes.

---

# 13. Multibranch Pipelines & Webhook Governance

Instead of creating individual jobs manually, use the **GitHub Branch Source** plugin to discover repositories and branches dynamically:

```mermaid
flowchart TD
    Dev["Developer Pushes Branch / Pull Request"] --> GitHub["GitHub / GitLab"]
    GitHub -->|Single Webhook Event| Controller["Jenkins Controller"]
    Controller --> Discover["Multibranch Engine: Automatically creates job & runs Jenkinsfile"]
    Discover --> Status["Reports back to GitHub PR Checks: Success / Failure"]

    classDef scm fill:#004d40,stroke:#00796b,stroke-width:2px,color:#fff;
    class Dev,GitHub,Controller,Discover,Status scm;
```

---

# 14. Testing & Code Quality Governance

Integrate quality gates that halt the build if code fails quality, security, or coverage checks:

```groovy
stage('SonarQube Quality Gate') {
    steps {
        withSonarQubeEnv('Enterprise-SonarQube') {
            sh 'mvn sonar:sonar'
        }
        timeout(time: 5, unit: 'MINUTES') {
            // Suspends pipeline until SonarQube webhook confirms gate status
            waitForQualityGate abortPipeline: true
        }
    }
}
```

---

# 15. Ephemeral Kubernetes Build Pods Deep Dive

Running builds inside Kubernetes containers guarantees:
- **Zero Port Collisions:** Every build gets its own network namespace.
- **Rootless Builds:** Build containers run without privileged Docker-in-Docker (DinD) permissions by using rootless container builders like **Kaniko** or **Buildah**.
- **Shared Volume Caching:** Mount high-speed PVCs to `/root/.m2` or `/root/.npm` to prevent re-downloading dependencies on every run.

---

# 16. Troubleshooting & Incident Response Runbook

```mermaid
flowchart TD
    Fail["Jenkins CI Incident"] --> Type{Failure Category?}

    Type -->|NOTSERIALIZABLEEXCEPTION| CPS["Fix: Add @NonCPS to method or avoid non-serializable objects"]
    Type -->|CONTROLLER OOM / GC SPIKE| Heap["Fix: Tune JVM heap to 8GB, allocate G1GC, set executors to 0"]
    Type -->|AGENT CONNECTION DROP| AgentFail["Fix: Verify JNLP port 50000 connectivity; check K8s pod quotas"]
    Type -->|ZOMBIE BUILDS STUCK| Stuck["Fix: Add options { timeout(30) } to all pipelines"]

    classDef root fill:#b71c1c,stroke:#e53935,stroke-width:2px,color:#fff;
    classDef diag fill:#0d47a1,stroke:#1e88e5,stroke-width:2px,color:#fff;
    class Fail root;
    class CPS,Heap,AgentFail,Stuck diag;
```

---

# 17. High Performance, JVM Tuning & Scale

When scaling a Jenkins controller to manage 500+ active builds:

```bash
# Recommended Enterprise JVM Flags for Jenkins Controller
JAVA_OPTS="-Xms8g -Xmx8g -XX:+UseG1GC -XX:+ExplicitGCInvokesConcurrent \
           -XX:+AlwaysPreTouch -XX:+UseStringDeduplication \
           -Djenkins.install.runSetupWizard=false"
```
- **`-XX:+UseG1GC`:** Eliminates long "Stop-the-World" garbage collection pauses.
- **Artifact Archiving to AWS S3:** Offload heavy build artifacts (`.war`, `.jar`, `.iso`) off the local disk directly into S3 using the **Artifact Manager on S3** plugin.

---

# 18. Architectural Comparison: Jenkins vs. Modern CI/CD

```
+-------------------------------------------------------------------------------------------------------+
|                                    ENTERPRISE CI/CD PLATFORM MATRIX                                   |
+---------------------+-----------------------------+-----------------------------+---------------------+
| ATTRIBUTE           | ENTERPRISE JENKINS (JCasC)  | GITHUB ACTIONS              | ARGO WORKFLOWS / TEKTON|
+---------------------+-----------------------------+-----------------------------+---------------------+
| Ecosystem Maturity  | **Massive** (2,000+ plugins)| High (Rapidly growing)      | Cloud-native niche  |
| Self-Hosted Control | **Complete** (Air-gapped)   | Hybrid (Runner self-hosted) | 100% Kubernetes     |
| Governance Model    | Central Shared Libraries    | Composite Actions / Reusable| OCI Tasks / Templates|
| Infrastructure Cost | Low (Elastic K8s nodes)     | Moderate (SaaS Action mins) | Extremely Low       |
| Complexity          | High if unmanaged           | Low                         | Moderate            |
+---------------------+-----------------------------+-----------------------------+---------------------+
```

---

# 19. Common Mistakes & Anti-Patterns

| Anti-Pattern | Operational Risk | Architectural Fix |
| :--- | :--- | :--- |
| **Executing Builds on Controller** | Triggers Controller JVM crashes; halts CI for all teams. | Set `numExecutors: 0` on Controller; use Kubernetes build pods. |
| **Monolithic 400-Line Jenkinsfiles** | Impossible to maintain; zero governance across teams. | Migrate pipeline logic to a centralized **Jenkins Shared Library**. |
| **Using Docker-in-Docker with Privileged Mode**| Severe container breakout security risk on worker nodes. | Use rootless builders like **Kaniko** or **Buildah**. |
| **Pipelines Missing Timeouts** | Zombie tasks run forever, exhausting cluster build slots. | Always declare `options { timeout(time: 1, unit: 'HOURS') }`. |
| **Hardcoding Credentials in Scripts** | Security credentials leaked to Git or console logs. | Inject secrets strictly via `withCredentials()` blocks. |

---

# 20. SRE Production Readiness Checklist

Before approving Jenkins infrastructure for production enterprise workloads:

```
+----------------------------------------------------------------------------------------------------+
|                             SRE JENKINS PRODUCTION READINESS GATE                                  |
+----------------------------------------------------------------------------------------------------+
```

### 1. Controller Hygiene & JCasC
- [ ] Controller configuration is 100% automated via `jenkins.yaml` (JCasC).
- [ ] Number of executors on the Controller is explicitly set to `0`.
- [ ] JVM garbage collection runs with G1GC flags and sized heap (`-Xms8g -Xmx8g`).

### 2. Compute Plane & Ephemeral Agents
- [ ] All build agents run as ephemeral Kubernetes Pods, destroyed upon build completion.
- [ ] Build containers run without privileged security contexts (using Kaniko for images).
- [ ] Persistent Volume Claims (PVC) cache build dependencies (`.m2`, `.npm`).

### 3. Pipeline Governance & Shared Libraries
- [ ] Microservices utilize centralized Jenkins Shared Libraries instead of custom scripts.
- [ ] Shared Library modifications undergo automated testing with `JenkinsPipelineUnit`.
- [ ] All pipelines declare global `timeout()` and `buildDiscarder()` options.

### 4. Security & Access Control
- [ ] Role-Based Authorization Strategy is enforced; zero anonymous or unauthenticated access.
- [ ] Groovy Sandbox is strictly enforced across all pipeline runs.
- [ ] Secrets are injected via `withCredentials()` or HashiCorp Vault with masking enabled.
