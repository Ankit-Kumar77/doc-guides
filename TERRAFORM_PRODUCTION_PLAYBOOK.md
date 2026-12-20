# Operating Terraform and OpenTofu with Remote State, Environment Isolation, and CI

- **Audience** — Platform Engineers, SREs, Cloud Architects, DevOps Engineers, Security Engineers
- **Target Engine** — Terraform v1.5+ / OpenTofu v1.6+ (HCL2 Specification)
- **Suggested Confluence location** — Infrastructure Architecture / Platform Engineering / Infrastructure as Code (IaC)

## Executive summary

Terraform (and its open-source fork OpenTofu) is the enterprise industry standard for declarative **Infrastructure as Code (IaC)**. By compiling human-readable HashiCorp Configuration Language (HCL) into a directed acyclic graph (DAG), Terraform calculates strict differential execution plans (`terraform plan`) and synchronizes real-world cloud APIs (AWS, Azure, GCP, Kubernetes) against a cryptographically verified state file.

## 1. Executive Overview

### The "ClickOps" Catastrophe

In the absence of codified infrastructure, engineering organizations rely on "ClickOps"—manually provisioning resources through cloud provider web consoles (AWS Console, Azure Portal, GCP Console).

ClickOps inevitably results in:

1. **Unchecked Configuration Drift:** Cloud environments diverge silently. Staging never truly matches Production.
2. **Zero Auditability:** Impossible to determine who provisioned a public S3 bucket, when security group rules were opened, or why an unattached EBS volume costs $5,000/month.
3. **Disaster Recovery Paralysis:** Rebuilding an entire multi-region cloud estate following a catastrophic outage or security breach takes weeks of manual reconstruction.
4. **Human Error at Scale:** A single accidental click can delete production VPC routing tables or wipe managed databases.

![The ClickOps Catastrophe (flow diagram). Shows The Chaos of ClickOps (Manual Web Console); Engineer A (Clicks AWS Console); Production Cloud Environment; Engineer B (Edits Security Group).](assets/terraform-enterprise-guide/diagram-01.png)

*Figure 1. The ClickOps Catastrophe (flow diagram).*

### Core Problems Solved by Terraform

- **Declarative Desired State:** You describe *what* infrastructure should exist, not the imperative API steps required to build it.
- **Deterministic Pre-Execution Visibility (`plan`):** Predicts every addition (`+`), modification (`~`), and destruction (`-`) before touching live infrastructure.
- **Dependency Graph Resolution:** Automatically discovers resource relationships and provisions independent resources concurrently via multi-threaded worker pools.
- **Immutability & Reusability:** Standardizes infrastructure into parameterized, versioned, reusable enterprise modules.

## 2. IaC Fundamentals & Declarative State

| DIMENSION | IMPERATIVE (AWS CLI, Bash, Python) | DECLARATIVE (Terraform, OpenTofu) |
| --- | --- | --- |
| Execution Focus | *How* to achieve the state (steps) | *What* the end state should look like |
| State Awareness | Blind to existing infrastructure | Aware of real-world state via statefile |
| Repeat Execution | Creates duplicate resources or errors | Identifies zero changes (idempotent) |
| Dependency Handling | Explicit manual waits and sleep loops | Implicit automatic dependency graphing |

### Day 0, Day 1, and Day 2 Operations

- **Day 0 (Design & Architecture):** Defining modular standards, choosing cloud regions, establishing network CIDR boundaries, and configuring remote state backends.
- **Day 1 (Provisioning & Bootstrap):** Executing initial `terraform apply` runs to spin up VPCs, transit gateways, subnets, database clusters, and Kubernetes worker nodes.
- **Day 2 (Lifecycle & Maintenance):** Managing resource resizing, zero-downtime rolling upgrades, blue-green resource replacements, state refactoring (`moved` blocks), and continuous drift detection.

## 3. Architecture & Core Engine Deep Dive

Terraform’s architecture is split cleanly into two distinct layers communicating over high-speed RPC (Remote Procedure Call): **Terraform Core** and **Terraform Plugins (Providers)**.

![Architecture & Core Engine Deep Dive (flow diagram). Shows Terraform Core (Compiled Go Engine); HCL Configuration Parser; State Management Engine; Directed Acyclic Graph (DAG) Engine.](assets/terraform-enterprise-guide/diagram-02.png)

*Figure 2. Architecture & Core Engine Deep Dive (flow diagram).*

### 1. Directed Acyclic Graph (DAG) Execution

Terraform evaluates resource dependencies to construct a mathematical DAG.

- If Resource B references `aws_vpc.main.id`, Resource B depends on Resource A.
- If Resource C and Resource D have no mutual dependencies, Terraform provisions them **concurrently in parallel** across worker threads (default `parallelism = 10`).

![Directed Acyclic Graph (DAG) Execution (flow diagram). Shows aws_vpc.main; aws_internet_gateway.gw; aws_subnet.public_a; aws_subnet.public_b.](assets/terraform-enterprise-guide/diagram-03.png)

*Figure 3. Directed Acyclic Graph (DAG) Execution (flow diagram).*

## 4. State Management & Remote Locking

The `terraform.tfstate` file is the **single source of truth** mapping declarative HCL resources to real-world cloud IDs, metadata, and resource attributes.

> [!CAUTION]
> **CRITICAL SRE WARNING: Never Store State Files in Git!**
> 1. State files contain sensitive plain-text attributes (database passwords, private keys, initial tokens).
> 2. Git cannot provide atomic write-locking; two engineers running `apply` at the same time will corrupt the state file permanently.

### Production Remote Backend Architecture (S3 + DynamoDB)

![Production Remote Backend Architecture (S3 + DynamoDB) (sequence)](assets/terraform-enterprise-guide/diagram-04.png)

*Figure 4. Production Remote Backend Architecture (S3 + DynamoDB) (sequence).*

### Production Backend Configuration
```hcl
terraform {
  required_version = ">= 1.5.0"

  backend "s3" {
    bucket         = "enterprise-tfstate-production-us-east-1"
    key            = "networking/vpc/terraform.tfstate"
    region         = "us-east-1"
    encrypt        = true
    dynamodb_table = "enterprise-tfstate-locks"
    kms_key_id     = "arn:aws:kms:us-east-1:123456789012:key/tfstate-key-uuid"
  }
}
```

## 5. The Terraform Execution Lifecycle

A disciplined workflow separates planning from execution:

![The Terraform Execution Lifecycle (flow diagram). Shows 1. terraform init\n(Downloads providers & modules); 2. terraform plan -out=tfplan\n(Computes state diff & saves binary plan); 3. Peer Review / Policy Gate\n(OPA / Checkov / Infracost); 4. terraform apply tfplan\n(Applies exact saved binary plan).](assets/terraform-enterprise-guide/diagram-05.png)

*Figure 5. The Terraform Execution Lifecycle (flow diagram).*

### The SRE Golden Rule: The Saved Plan File

Never execute naked `terraform apply` in automated pipelines. Always output a plan file and execute that exact plan:

```bash
# 1. Initialize working directory
terraform init

# 2. Output deterministic binary plan
terraform plan -out=production.tfplan -input=false

# 3. Apply the exact plan without re-evaluating
terraform apply -input=false production.tfplan
```

## 6. Providers, Plugins & Lockfiles

Providers are distributed independently of Terraform Core. When you declare `aws`, Terraform fetches the binary plugin from the public Terraform Registry.

### The Dependency Lockfile: `.terraform.lock.hcl`

To ensure reproducible builds across CI/CD runners and developer laptops, Terraform generates a lockfile recording exact provider versions and cryptographic checksums:

```hcl
# .terraform.lock.hcl
provider "registry.terraform.io/hashicorp/aws" {
  version     = "5.30.0"
  constraints = "~> 5.30"
  hashes = [
    "h1:130iE3U23y...=",
    "zh:2948293482...=",
  ]
}
```

> [!IMPORTANT]
> **Commit `.terraform.lock.hcl` to Git!** This guarantees that all team members and CI runners execute identical provider binaries, preventing silent breaking changes.

## 7. HCL (HashiCorp Configuration Language) Syntax & Mechanics

HCL combines declarative configuration with functional expressions:

```hcl
locals {
  environment = "production"
  common_tags = {
    Environment = local.environment
    ManagedBy   = "Terraform"
    Project     = "CoreInfrastructure"
  }
}

# Dynamic resource generation with for_each
resource "aws_subnet" "private" {
  for_each = {
    "us-east-1a" = "10.0.1.0/24"
    "us-east-1b" = "10.0.2.0/24"
    "us-east-1c" = "10.0.3.0/24"
  }

  vpc_id            = aws_vpc.main.id
  cidr_block        = each.value
  availability_zone = each.key

  tags = merge(local.common_tags, {
    Name = "private-subnet-${each.key}"
  })
}
```

### Count vs. For_Each

- **`count` (Legacy/Index-Based):** Creates resources based on array index (`aws_subnet.private[0]`). If an item is deleted from the middle of the list, Terraform destroys and re-creates every subsequent resource!
- **`for_each` (Production Standard/Map-Based):** Binds resource identity to a unique string key (`aws_subnet.private["us-east-1a"]`). Deleting one item affects **only** that specific resource, leaving the rest untouched.

## 8. Modules & Enterprise DRY Patterns

An enterprise Terraform module is a self-contained, versioned architectural building block.

```
terraform-aws-vpc/
├── versions.tf      # Minimum Terraform and provider version constraints
├── variables.tf     # Typed inputs with clear descriptions and validation
├── main.tf          # Core resource definitions (VPC, Subnets, Gateways)
├── outputs.tf       # Exported resource attributes for downstream modules
└── README.md        # Documentation generated via terraform-docs
```

### Module Calling Pattern
```hcl
module "production_vpc" {
  source  = "git::https://github.com/company-org/terraform-aws-vpc.git?ref=v2.4.0"

  vpc_cidr             = "10.100.0.0/16"
  availability_zones   = ["us-east-1a", "us-east-1b", "us-east-1c"]
  enable_nat_gateway   = true
  single_nat_gateway   = false # Multi-AZ redundancy for HA

  tags = {
    CostCenter = "PlatformEngineering"
  }
}
```

## 9. Complete Production Infrastructure Manifest

Below is a complete, enterprise-grade production manifest deploying a hardened, multi-AZ AWS network perimeter with VPC, public/private subnets, internet gateways, NAT gateways, route tables, and strict validations.

```hcl
terraform {
  required_version = ">= 1.5.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.30"
    }
  }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Environment = var.environment
      ManagedBy   = "Terraform"
      Repository  = "infra-core-network"
    }
  }
}

# -----------------------------------------------------------------------------
# VARIABLES WITH STRICT VALIDATION
# -----------------------------------------------------------------------------
variable "aws_region" {
  type        = string
  description = "Target AWS deployment region"
  default     = "us-east-1"
}

variable "environment" {
  type        = string
  description = "Deployment lifecycle environment"
  default     = "production"

  validation {
    condition     = contains(["development", "staging", "production"], var.environment)
    fail_message = "Environment must be one of: development, staging, production."
  }
}

variable "vpc_cidr" {
  type        = string
  description = "Primary IPv4 CIDR block for the VPC"
  default     = "10.0.0.0/16"
}

variable "availability_zones" {
  type        = list(string)
  description = "List of target availability zones"
  default     = ["us-east-1a", "us-east-1b"]
}

# -----------------------------------------------------------------------------
# CORE NETWORKING RESOURCES
# -----------------------------------------------------------------------------
resource "aws_vpc" "main" {
  cidr_block           = var.vpc_cidr
  enable_dns_hostnames = true
  enable_dns_support   = true

  tags = {
    Name = "${var.environment}-primary-vpc"
  }
}

resource "aws_internet_gateway" "gw" {
  vpc_id = aws_vpc.main.id

  tags = {
    Name = "${var.environment}-internet-gw"
  }
}

# Public Subnets (NAT Gateway & Ingress Load Balancers)
resource "aws_subnet" "public" {
  for_each = { for idx, az in var.availability_zones : az => cidrsubnet(var.vpc_cidr, 8, idx) }

  vpc_id                  = aws_vpc.main.id
  cidr_block              = each.value
  availability_zone       = each.key
  map_public_ip_on_launch = true

  tags = {
    Name = "${var.environment}-public-${each.key}"
    Tier = "Public"
  }
}

# Private Subnets (Application Workloads & Databases)
resource "aws_subnet" "private" {
  for_each = { for idx, az in var.availability_zones : az => cidrsubnet(var.vpc_cidr, 8, idx + 10) }

  vpc_id                  = aws_vpc.main.id
  cidr_block              = each.value
  availability_zone       = each.key
  map_public_ip_on_launch = false

  tags = {
    Name = "${var.environment}-private-${each.key}"
    Tier = "Private"
  }
}

# Elastic IPs for NAT Gateways
resource "aws_eip" "nat" {
  for_each   = aws_subnet.public
  domain     = "vpc"
  depends_on = [aws_internet_gateway.gw]

  tags = {
    Name = "${var.environment}-nat-eip-${each.key}"
  }
}

# High-Availability NAT Gateways (One per AZ)
resource "aws_nat_gateway" "nat" {
  for_each      = aws_subnet.public
  allocation_id = aws_eip.nat[each.key].id
  subnet_id     = each.value.id

  tags = {
    Name = "${var.environment}-nat-gw-${each.key}"
  }
}

# -----------------------------------------------------------------------------
# ROUTE TABLES & ASSOCIATIONS
# -----------------------------------------------------------------------------
resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.gw.id
  }

  tags = {
    Name = "${var.environment}-public-rt"
  }
}

resource "aws_route_table_association" "public" {
  for_each       = aws_subnet.public
  subnet_id      = each.value.id
  route_table_id = aws_route_table.public.id
}

resource "aws_route_table" "private" {
  for_each = aws_subnet.private
  vpc_id   = aws_vpc.main.id

  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.nat[each.key].id
  }

  tags = {
    Name = "${var.environment}-private-rt-${each.key}"
  }
}

resource "aws_route_table_association" "private" {
  for_each       = aws_subnet.private
  subnet_id      = each.value.id
  route_table_id = aws_route_table.private[each.key].id
}

# -----------------------------------------------------------------------------
# OUTPUTS
# -----------------------------------------------------------------------------
output "vpc_id" {
  description = "The ID of the provisioned VPC"
  value       = aws_vpc.main.id
}

output "private_subnet_ids" {
  description = "List of IDs of private subnets for application workloads"
  value       = [for s in aws_subnet.private : s.id]
}
```

## 10. Hands-On Implementation Lab

This hands-on lab provisions a local infrastructure stack using Docker containers as target resources, allowing you to test state initialization, planning, execution, drift detection, and state manipulation without needing a live cloud account.

### Step 1: Lab Manifest (`lab-docker.tf`)
```hcl
terraform {
  required_providers {
    docker = {
      source  = "kreuzwerker/docker"
      version = "~> 3.0.2"
    }
  }
}

provider "docker" {}

# Pull lightweight NGINX image
resource "docker_image" "nginx" {
  name         = "nginx:alpine"
  keep_locally = false
}

# Provision local isolated web container
resource "docker_container" "web" {
  image = docker_image.nginx.image_id
  name  = "sre-lab-webserver"

  ports {
    internal = 80
    external = 8088
  }
}

output "container_url" {
  value = "http://localhost:8088"
}
```

### Step 2: Initialize and Apply
```bash
# Initialize provider plugins
terraform init

# Plan and apply
terraform plan -out=lab.tfplan
terraform apply lab.tfplan

# Verify live container
curl http://localhost:8088
```

### Step 3: Simulate and Detect Out-of-Band Drift

Manually alter the live resource behind Terraform's back:
```bash
# Stop and rename container manually (Simulate ClickOps out-of-band change)
docker stop sre-lab-webserver

# Interrogate reality vs. statefile
terraform plan
```
*Terraform will immediately detect that the container is missing or stopped and propose recreating it to restore the declared state.*

### Step 4: Cleanup
```bash
terraform destroy -auto-approve
```

## 11. Secrets Management & State Security

![Secrets Management & State Security (flow diagram). Shows HashiCorp Vault / AWS Secrets Manager; Terraform Core Engine; Encrypted State File (S3 AES-256 / KMS); Provisioned RDS Database.](assets/terraform-enterprise-guide/diagram-06.png)

*Figure 6. Secrets Management & State Security (flow diagram).*

### Best Practices for Secrets in Terraform

1. **Never Hardcode Secrets in `.tf` Files:** Use external data sources (`aws_secretsmanager_secret_version` or Vault provider).
2. **Flag Outputs as `sensitive = true`:** Prevents secrets from printing in clear text to stdout in CI logs.
3. **Strict S3 Bucket Policies:** Enforce KMS encryption at rest (`aws:kms`), TLS 1.2 in transit (`aws:SecureTransport`), and restrict IAM access strictly to CI service roles.

## 12. Advanced Lifecycle & Metarguments

Control resource recreation behavior during updates:

```hcl
resource "aws_instance" "app" {
  ami           = "ami-0c55b159cbfafe1f0"
  instance_type = "t3.medium"

  lifecycle {
    # Spin up replacement instance BEFORE terminating old instance (Zero-Downtime)
    create_before_destroy = true

    # Prevent accidental destruction of stateful resources (e.g. Production RDS)
    prevent_destroy = true

    # Ignore changes made by external autoscaling engines
    ignore_changes = [
      tags["LastScanned"],
      desired_capacity,
    ]
  }
}
```

## 13. Enterprise Workspaces & Multi-Environment Topologies

| PATTERN | PROS | CONS & SRE RISKS |
| --- | --- | --- |
| **Workspaces** | Single shared codebase | High blast radius: typo in code impacts |
| (`terraform | Quick to spin up ephemeral dev envs | production state; complex logic branches |
| workspace select`) |  | for environment differences. |
| **Directory-Per- | Absolute blast radius isolation; | Minor code duplication (mitigated via |
| Environment** | separate IAM roles; distinct state | shared reusable modules and Terragrunt). |
| *(Recommended)* | backends; safe production deployments. |  |

### Recommended Enterprise Directory Layout
```
infrastructure-live/
├── modules/               # Internal reusable modules
│   └── service-tier/
├── environments/
│   ├── dev/
│   │   ├── backend.tf     # Separate S3 state key: dev/terraform.tfstate
│   │   └── main.tf
│   ├── staging/
│   │   ├── backend.tf     # Separate S3 state key: staging/terraform.tfstate
│   │   └── main.tf
│   └── production/
│       ├── backend.tf     # Separate S3 state key: prod/terraform.tfstate (Locked IAM)
│       └── main.tf
```

## 14. Security, Policy as Code & Compliance

Before any `apply` occurs in production, automated static analysis and policy engines must scan the execution plan.

![Security Policy as Code & Compliance (flow diagram). Shows Developer Submits PR; 1. Static Analysis\n(trivy / tfsec / checkov); 2. Cost Estimation\n(Infracost); 3. Policy as Code Gate\n(Open Policy Agent / Sentinel).](assets/terraform-enterprise-guide/diagram-07.png)

*Figure 7. Security Policy as Code & Compliance (flow diagram).*

### Example OPA / Conftest Rule (Block Unencrypted Disks)
```rego
package terraform.security

deny[msg] {
    resource := input.resource_changes[_]
    resource.type == "aws_ebs_volume"
    resource.change.after.encrypted == false

    msg := sprintf("EBS volume '%v' must have encryption enabled!", [resource.address])
}
```

## 15. GitOps Automation Pipelines & Atlantis

At scale, running Terraform from individual laptops is an operational hazard. Production teams use **Atlantis** or **Terraform Cloud** for GitOps workflows:

![GitOps Automation Pipelines & Atlantis (sequence)](assets/terraform-enterprise-guide/diagram-08.png)

*Figure 8. GitOps Automation Pipelines & Atlantis (sequence).*

## 16. Troubleshooting & Incident Response Runbook

### Incident Decision Tree

![Incident Decision Tree (flow diagram). Shows Terraform Execution Fails; Error: Error acquiring the state lock\nFix: force-unlock with LockID; Error: Cycle found\nFix: Break circular reference with data source; Error: 429 Too Many Requests\nFix: Lower -parallelism or add retry backoff.](assets/terraform-enterprise-guide/diagram-09.png)

*Figure 9. Incident Decision Tree (flow diagram).*

### Emergency Troubleshooting Commands
```bash
# 1. Clear stuck state lock after crashed CI runner
terraform force-unlock <LOCK-ID>

# 2. Import an existing out-of-band cloud resource into state
terraform import aws_vpc.main vpc-0a1b2c3d4e5f

# 3. Rename or move a resource in state without destroying it
terraform state mv aws_instance.old_name aws_instance.new_name

# 4. Remove a resource from state without deleting it from cloud
terraform state rm aws_s3_bucket.legacy_data

# 5. Enable deep debugging logs
export TF_LOG=DEBUG
export TF_LOG_PATH=/tmp/terraform-debug.log
```

## 17. High Performance & Scale Tuning

When state files grow to manage 1,000+ resources, `terraform plan` can slow down to 10+ minutes.

### 1. Optimize Parallelism
```bash
# Increase worker threads from default 10 to 30 for high-core CI runners
terraform apply -parallelism=30
```

### 2. Bypass Global Refresh on Targeted Operations
```bash
# Avoid querying every single resource in the cloud when you only need to update one
terraform plan -refresh=false -target=aws_security_group_rule.allow_https
```

### 3. Decompose Monolithic State Files

Never build a single state file containing VPC, Kubernetes, Databases, and Applications. Decompose into isolated architectural layers:

- `01-networking/` (changes once a quarter)
- `02-security/` (changes once a month)
- `03-compute/` (changes daily)

## 18. Enterprise Control Planes

| Capability | CLI / Open Source | Atlantis | HCP Terraform / Spacelift |
| :--- | :--- | :--- | :--- |
| **Execution Model** | Local Laptop / CI runner | Self-hosted GitOps server | Managed Cloud SaaS / Private Agents |
| **State Locking** | DynamoDB / Native backend | Automated per PR branch | Fully managed multi-workspace locking |
| **Policy as Code** | Manual (CLI OPA/Checkov) | Pre-workflow hooks | Native Sentinel / OPA engine gates |
| **Drift Detection** | Manual cron job | Scheduled webhooks | Continuous automated drift alerting |

## 19. Common Mistakes & Anti-Patterns

| Anti-Pattern | Operational Risk | Architectural Fix |
| :--- | :--- | :--- |
| **Monolithic State Files** | Massive blast radius; a failure in an app deploy corrupts VPC state; slow plans. | Decompose state files by architectural lifecycle (Network, DB, App). |
| **Hardcoding IDs & CIDRs** | Makes configurations non-reusable across regions/accounts. | Use dynamic `data` sources and parameterized module inputs. |
| **Running `apply` from Laptops** | Unsynced local provider versions; unaccountable drift; lost logs. | Enforce GitOps execution strictly via Atlantis or CI/CD pipelines. |
| **Overusing `-target`** | Skips dependency graph evaluation, creating ghost state drift. | Use `-target` strictly for emergency disaster recovery operations. |
| **Ignoring `.terraform.lock.hcl`** | Provider updates break CI builds unexpectedly. | Always commit the dependency lockfile to version control. |

## 20. SRE Production Readiness Checklist

Before applying any Terraform configuration to production, verify every gate:

### 1. State & Storage Resilience

- [ ] Remote backend is configured in S3/GCS with AES-256 encryption and versioning enabled.
- [ ] Distributed state locking is active (DynamoDB or native cloud backend).
- [ ] State file access is restricted by IAM least-privilege policies.

### 2. Code Quality & Modularity

- [ ] Code passes `terraform fmt -check` and `terraform validate`.
- [ ] Dependency lockfile (`.terraform.lock.hcl`) is committed to Git.
- [ ] All inputs have explicit `type`, `description`, and validation constraints.
- [ ] Stateful resources (Databases, S3 buckets) declare `lifecycle { prevent_destroy = true }`.

### 3. Security & Policy Enforcement

- [ ] Automated security scan (`checkov` / `trivy`) passes with zero critical findings.
- [ ] Zero cleartext passwords exist in variables; outputs with secrets declare `sensitive = true`.
- [ ] Policy-as-Code checks (OPA/Sentinel) pass without manual override.

### 4. Operations & CI/CD

- [ ] Execution plan is reviewed via GitOps PR comment before apply.
- [ ] Plans are saved and executed using binary plan files (`terraform apply tfplan`).
- [ ] Multi-AZ redundancy is enabled for all critical networking components (NAT Gateways, ALBs).
