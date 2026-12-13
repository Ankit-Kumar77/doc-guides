# How Kubernetes Works: Reconciliation, Workloads, and Health Probes

*Follow the control loop from desired state to running Pods and learn how to diagnose common workload failures.*

![Kubernetes — The reconciliation loop. Desired state → Controller compares → Workload changes.](assets/kubernetes-core-medium-article/cover.png)

The first time you encounter Kubernetes, it feels like an overwhelming sea of enterprise acronyms:

*CNI, CSI, CRI, HPA, PDB, OOMKilled, CrashLoopBackOff, etcd, kubelet, EndpointSlices.*

You read tutorials that throw 50-line YAML manifests at you before explaining what a "Pod" actually is. You run a deployment, something goes wrong, and your pod enters a mysterious state called `CrashLoopBackOff`.

You wonder: *"Why did we abandon simple Docker containers for this complicated beast?"*

We abandoned simple containers because **containers don't heal themselves**.

If a physical server dies at 3:00 AM on a Saturday, a plain Docker container dies with it. Nobody is there to notice, nobody is there to provision a new server, and nobody is there to reroute network traffic.

**Kubernetes is the autonomous operating system for cloud compute.**

Here is the clean mental model that makes Kubernetes click—once and for all.

## Control plane and worker nodes

Think of a Kubernetes cluster like a world-class **Symphony Orchestra**:

![The Kubernetes orchestra mental model](assets/kubernetes-core-medium-article/illustration-01.png)

*Figure 1. The Kubernetes orchestra mental model.*

1. **`etcd` is the Sheet Music:** A distributed, bulletproof ledger that records exactly what notes should be played (e.g., *"There must be 5 replicas of the API running"*).
2. **`kube-apiserver` is the Conductor:** Every musician and stagehand watches the Conductor. Nobody talks directly to each other; all communication goes through the API server.
3. **`kube-scheduler` is the Stage Manager:** Decides which musician sits in which chair based on space, lighting, and instrument size.
4. **`kubelet` is the Musician on Stage:** The agent running on every physical node. It receives instructions from the conductor and makes sure the container instruments are playing smoothly.

## Declarative reconciliation

In traditional scripting, you write **Imperative** commands: *"Start container A, wait 5 seconds, mount disk B."* If step 2 fails, the script crashes, leaving half-built zombie infrastructure.

Kubernetes operates on **Declarative Desired State**:

> **"I don't care how you do it. Just ensure that 3 healthy replicas of my app are always running."**

![The reconciliation loop (every second)](assets/kubernetes-core-medium-article/illustration-02.png)

*Figure 2. The reconciliation loop (every second).*

Controllers run this loop continuously. If a hardware node catches fire, the controller detects that the live count is less than the desired count, and **instantly schedules replacement pods on healthy nodes**.

Self-healing isn't magic—it’s an infinite `while(true)` loop reconciling reality against `etcd`.

## Four common Pod failure states

When something breaks, Kubernetes outputs four distinct error states. Here is the translation guide:

![Kubernetes failure translator](assets/kubernetes-core-medium-article/illustration-03.png)

*Figure 3. Kubernetes failure translator.*

## Choosing startup, readiness, and liveness probes

Here is a classic production disaster:

Your application experiences a massive traffic spike. The database gets slow, so your app takes 8 seconds to respond to queries instead of 200ms.

If you configured your **`livenessProbe`** incorrectly, Kubernetes will assume the application is dead and **kill the container**!

Now, the remaining containers must absorb even more traffic, so they slow down too. Kubernetes kills them next.

**You just triggered a self-inflicted Cascading Outage.**

![Choosing startup readiness and liveness probes (flow diagram). Shows Health Probes; LivenessProbe: 'Are you deadlocked?'\nAction on Failure: KILL & RESTART; ReadinessProbe: 'Are you ready for traffic?'\nAction on Failure: TEMPORARILY REMOVE FROM SERVICE.](assets/kubernetes-core-medium-article/diagram-01.png)

*Figure 4. Choosing startup readiness and liveness probes (flow diagram).*

### When to use each probe

* **Use `readinessProbe` to control traffic:** If your app is busy warming up caches or database queries, readiness fails. Kubernetes stops sending traffic until it recovers—**without killing the container!**
* **Use `livenessProbe` strictly for deadlocks:** Only trigger a restart if a background thread is permanently frozen.

## Anatomy of a workload manifest

Here is what production-grade Kubernetes YAML looks like:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: payment-api
spec:
  replicas: 3
  strategy:
    rollingUpdate:
      maxSurge: 25%
      maxUnavailable: 0     # Guarantees ZERO downtime during rolling deploys!
  template:
    spec:
      containers:
        - name: app
          image: my-registry.com/payment:v1.2
          ports:
            - containerPort: 8080

          # Guaranteed Quality of Service (QoS)
          resources:
            requests:
              cpu: "250m"
              memory: "512Mi"
            limits:
              cpu: "500m"
              memory: "512Mi"

          # Probe configuration
          readinessProbe:
            httpGet:
              path: /ready
              port: 8080
            periodSeconds: 5

          livenessProbe:
            httpGet:
              path: /live
              port: 8080
            periodSeconds: 10
```

## Workload operations checklist

1. **Never Deploy 1 Replica in Production:** A single node drain or restart will take your service offline. Always run at least 3 replicas paired with a **PodDisruptionBudget (PDB)**.
2. **Always Define Resource Requests and Limits:** If you don't declare requests, the scheduler places pods blindly, leading to noisy neighbors starving critical services.
3. **Run as Non-Root (`runAsNonRoot: true`):** Never allow container processes to run with root UID 0 inside production clusters.
4. **Use Topology Spread Constraints:** Ensure your pods are distributed evenly across separate physical Availability Zones so a single cloud datacenter outage doesn't take down your app.

## Key takeaways

Kubernetes has a steep learning curve because it solves hard problems: distributed consensus, high availability, dynamic networking, and self-healing.

Once the mental model clicks:

* Infrastructure becomes **disposable**.
* Deployments become **predictable**.
* You sleep peacefully through 3:00 AM hardware failures.

*What was the hardest Kubernetes concept for you to master? What error gives you the most headaches? Let me know in the comments!*
