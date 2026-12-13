# Terraform and OpenTofu in Practice: Plans, State, and Resource Identity

*Understand how declarative configuration, dependency graphs, and remote state shape reliable infrastructure changes.*

![Terraform and OpenTofu — The infrastructure change cycle. Configuration → Plan and review → Apply and record state.](assets/terraform-medium-article/cover.png)

Picture this: It's 2:15 AM on a Saturday.

A production incident is in full swing. Someone accidentally deleted a security group rule in the AWS Console, or maybe a subnet was modified during an emergency hotfix.

You log into the cloud web console. There are 45 VPCs, 120 security groups, and hundreds of un-tagged EC2 instances.

Who changed it? When was it changed? What did it look like before?

**Nobody knows.**

This is the nightmare of **ClickOps**—managing cloud infrastructure by manually clicking buttons in web consoles. It’s slow, un-auditable, and prone to human error.

Enter **Terraform (and OpenTofu)**: the declarative superpower that allows you to define your entire multi-cloud architecture as clean, version-controlled code.

Here is the straightforward mental model you need to master Terraform in modern engineering environments.

## Declarative infrastructure as code

If you remember only one concept, make it this:

> **You are not writing a script that builds servers. You are writing an architectural blueprint that describes the final building.**

![Imperative scripting vs. declarative IaC](assets/terraform-medium-article/illustration-01.png)

*Figure 1. Imperative scripting vs. declarative IaC.*

When you run Terraform, it doesn’t blindly fire off API commands. It compares three realities:

1. **Your Code:** What you declared in `.tf` files.
2. **The State File:** What Terraform *thinks* exists based on the last run.
3. **The Real World:** What actually exists right now in AWS, Azure, or GCP.

Then, it computes the exact mathematical difference (the **Diff**) and only touches what needs to change.

## Resource dependencies and the graph

How does Terraform know what order to build things in without you writing manual sleep commands?

Behind the scenes, Terraform compiles your code into a **Directed Acyclic Graph (DAG)**:

![Resource dependencies and the graph](assets/terraform-medium-article/illustration-02.png)

*Figure 2. Resource dependencies and the graph.*

Because Subnet A and Subnet B only depend on the VPC—not on each other—Terraform provisions them **in parallel across concurrent threads**.

It automatically builds independent resources simultaneously and waits only when strict dependencies exist.

## Remote state and locking

The most critical artifact in Terraform is `terraform.tfstate`. It maps your code names (`aws_vpc.main`) to real-world cloud IDs (`vpc-0a812fbc982`).

![Remote state and locking (sequence)](assets/terraform-medium-article/diagram-01.png)

*Figure 3. Remote state and locking (sequence).*

### Keeping state out of version control

1. **Secrets Exposure:** State files contain plaintext sensitive attributes (database passwords, private keys, initial API tokens).
2. **Race Conditions:** Git cannot provide distributed write-locking. If two engineers or CI pipelines run `terraform apply` simultaneously, your state file will be corrupted.

**The Production Fix:** Always use a remote backend like **AWS S3 + DynamoDB**, Google Cloud Storage, or HCP Terraform with encryption and distributed locking enabled.

## Stable resource addresses with for_each

Here is a classic disaster waiting to happen for junior engineers:

```hcl
# ❌ DANGEROUS: Using count with a list
variable "subnets" {
  default = ["subnet-a", "subnet-b", "subnet-c"]
}

resource "aws_subnet" "bad" {
  count      = length(var.subnets)
  cidr_block = "10.0.${count.index}.0/24"
}
```

What happens if you delete `"subnet-b"` from the middle of the list?

- Index `0` stays `subnet-a`.
- Index `1` now becomes `subnet-c`!
- Terraform will **destroy** `subnet-c` and recreate it to match the new index, causing a completely unnecessary outage!

### The Production Standard: Use `for_each`
```hcl
# ✅ SAFE: Using for_each with a map
resource "aws_subnet" "good" {
  for_each = {
    "us-east-1a" = "10.0.1.0/24"
    "us-east-1b" = "10.0.2.0/24"
  }

  availability_zone = each.key
  cidr_block        = each.value
}
```
Now, removing one subnet touches **only that specific subnet**. The rest of your infrastructure remains untouched.

## Anatomy of a multi-environment configuration

Here is what clean, modern HCL2 looks like:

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
  region = "us-east-1"
  default_tags {
    tags = {
      Environment = "production"
      ManagedBy   = "Terraform"
    }
  }
}

resource "aws_vpc" "main" {
  cidr_block           = "10.0.0.0/16"
  enable_dns_hostnames = true

  tags = {
    Name = "prod-vpc"
  }
}

resource "aws_subnet" "public" {
  for_each = {
    "us-east-1a" = "10.0.1.0/24"
    "us-east-1b" = "10.0.2.0/24"
  }

  vpc_id            = aws_vpc.main.id
  cidr_block        = each.value
  availability_zone = each.key

  tags = {
    Tier = "Public"
  }
}
```

## Infrastructure operations checklist

1. **Always save and apply binary plans:** In CI/CD, run `terraform plan -out=tfplan` and then `terraform apply tfplan`. Never let `apply` calculate a new plan on the fly.
2. **Commit `.terraform.lock.hcl`:** This file locks exact provider checksums across your entire team.
3. **Use `prevent_destroy` on stateful resources:** Add `lifecycle { prevent_destroy = true }` to production databases and storage buckets.
4. **Decompose your state files:** Don't put your VPC, Kubernetes cluster, and database into one giant 5,000-line state file. Split them into smaller, independent directories to reduce blast radius.

## Key takeaways

When you treat infrastructure as software:

* Every change goes through a **Pull Request**.
* Junior engineers can’t accidentally delete a database in a web console.
* You can rebuild your entire cloud infrastructure in a brand-new region with a single command.

*What was your biggest "aha!" moment when learning Terraform? Have you ever had to rescue a corrupted state file? Let me know in the comments!*
