# Modern Jenkins: Shared Libraries, Ephemeral Agents, and Configuration as Code

*Build repeatable CI with versioned controller configuration, reusable pipelines, and Kubernetes build agents.*

![Jenkins — A repeatable build platform. Versioned pipeline → Jenkins controller → Ephemeral build pod.](assets/jenkins-medium-article/cover.png)

A common CI maintenance problem is the manually configured Jenkins controller.

**The "Snowflake" Jenkins Server.**

It’s that lonely EC2 instance running in the corner of your cloud account. It was set up in 2018 by an engineer who left the company four years ago.

It has 147 plugins installed through manual Web UI clicking. Nobody dares to restart it. Nobody dares to upgrade a plugin because the last time someone clicked "Update," five critical production pipelines broke instantly.

Worse yet, developers are running heavy builds directly on the controller, and every other week, the JVM runs out of heap memory and crashes:

💥 **`java.lang.OutOfMemoryError: Java heap space`**.

And across your 200 microservices, every repository has a copy-pasted, 350-line `Jenkinsfile` that nobody fully understands.

**This is Jenkins done wrong.**

Jenkins isn't outdated—**unmanaged, snowflake Jenkins is outdated**.

When paired with **Configuration as Code (JCasC)**, **ephemeral Kubernetes agents**, and **Jenkins Shared Libraries**, Jenkins becomes an ultra-fast, cost-effective, and rock-solid enterprise CI/CD engine.

Here is the clean mental model to modernize your Jenkins platform.

## Controller and ephemeral agents

Why do legacy Jenkins controllers crash so often?

Because teams treat the controller like a cargo plane, loading it up with heavy compiler jobs, Docker daemons, and unit test suites.

**The Jenkins Controller is an Airport Control Tower. It coordinates traffic; it does NOT carry passengers.**

![The modern Jenkins cloud architecture](assets/jenkins-medium-article/illustration-01.png)

*Figure 1. The modern Jenkins cloud architecture.*

### The #1 SRE Rule of Jenkins

> **Set the Controller's "# of executors" to ZERO.**

The controller should only schedule jobs, manage credentials, and render UI dashboards. All compilation, containerization, and testing must happen inside **ephemeral Kubernetes pods** that spin up in 5 seconds and are destroyed the instant the build finishes.

## Jenkins Shared Libraries

The single biggest maintenance headache in enterprise CI/CD is **Jenkinsfile duplication**.

If 100 repositories each have a 350-line pipeline, changing a security scanner requires opening 100 Pull Requests.

With a **Jenkins Shared Library (JSL)**, you encapsulate standard security scans, container builds, quality gates, and notifications into a centralized Git repository.

### What the Application Developer Writes:
```groovy
// Jenkinsfile in the microservice repository
@Library('enterprise-shared-library@v2.4.0') _

standardMicroservicePipeline {
    appName      = 'payment-service'
    language     = 'java'
    jdkVersion   = '17'
    sonarQube    = true
    slackChannel = '#payments-ci'
}
```

That’s it. **Five lines.**

The developer specifies *what* they are building. The platform team's shared library governs *how* it gets built, tested, scanned, and deployed.

![What the Application Developer Writes](assets/jenkins-medium-article/illustration-02.png)

*Figure 2. What the Application Developer Writes.*

If you need to update a security scanner tomorrow, you make **one commit** in your shared library repo, and every microservice in your company is instantly protected.

## Jenkins Configuration as Code

Why click through 85 web pages to configure Jenkins when you can declare the entire server in a single YAML file?

With **JCasC**, your security matrix, credentials, Kubernetes cloud templates, and system settings live in version control:

```yaml
# jenkins.yaml (Configuration as Code)
jenkins:
  systemMessage: "PRODUCTION CI CONTROLLER - FULLY AUTOMATED VIA JCASC"
  numExecutors: 0
  mode: EXCLUSIVE

  # Define dynamic Kubernetes agent templates
  clouds:
    - kubernetes:
        name: "kubernetes"
        serverUrl: "https://kubernetes.default.svc"
        templates:
          - name: "maven-agent"
            label: "maven-agent"
            containers:
              - name: "maven"
                image: "maven:3.9-eclipse-temurin-17"
                command: "sleep"
                args: "99d"

# Automatically load the global shared library
unclassified:
  globalLibraries:
    libraries:
      - name: "enterprise-shared-library"
        defaultVersion: "main"
        retriever:
          modernSCM:
            scm:
              git:
                remote: "https://github.com/company/jenkins-shared-library.git"
```

If your Jenkins controller VM crashes or gets deleted, you spin up a brand-new container, point it to `jenkins.yaml`, and your entire CI/CD infrastructure is fully restored in **under 60 seconds**.

## Building images without Docker-in-Docker

For years, engineers built Docker images inside Jenkins by mounting the host Docker socket (`/var/run/docker.sock`) or running privileged Docker-in-Docker (DinD).

This is a massive security risk: any malicious build script can escape the container and take over the underlying host node.

**The Modern Cloud-Native Standard: Kaniko**

```groovy
container('kaniko') {
    sh '''
    /kaniko/executor \
      --context=dir://. \
      --destination=my-registry.com/app:${BUILD_NUMBER} \
      --cache=true
    '''
}
```

Kaniko builds container images **inside standard user-space containers without requiring root privileges or a Docker daemon**. It’s secure, fast, and purpose-built for Kubernetes.

## Jenkins operations checklist

1. **Zero Executors on Controller:** Never run builds on the controller. Always delegate to ephemeral Kubernetes build pods.
2. **Always set `timeout()` and `buildDiscarder()`:** Prevent zombie jobs from hanging indefinitely and clean up old build logs so disks don't fill up.
   ```groovy
   options {
       timeout(time: 1, unit: 'HOURS')
       buildDiscarder(logRotator(numToKeepStr: '30'))
   }
   ```

3. **Use `@NonCPS` for Heavy Groovy Logic:** In Shared Libraries, mark pure algorithmic methods with `@NonCPS` to avoid pipeline serialization overhead and `NotSerializableException` errors.
4. **Enforce Least-Privilege RBAC:** Enforce the Role-Based Authorization Strategy plugin; eliminate anonymous or shared user accounts.

## Key takeaways

Jenkins doesn't have to be a fragile snowflake.

When you treat your CI/CD platform with the same software engineering standards as your applications:

* Controllers become **stateless and disposable**.
* Build environments become **ephemeral and reproducible**.
* Microservice pipelines collapse from hundreds of messy lines into clean, governed, single-line calls.

*What’s the craziest legacy Jenkins setup you’ve ever had to modernize? Are you running Jenkins on Kubernetes today? Let me know in the comments!*
