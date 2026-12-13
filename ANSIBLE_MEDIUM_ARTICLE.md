# Ansible in Practice: Agentless Automation and Idempotent Playbooks

*Use inventories, modules, handlers, and Vault to build repeatable infrastructure automation.*

![Ansible — Repeatable server automation. Control node → SSH transport → Managed hosts.](assets/ansible-medium-article/cover.png)

A shell script that works on three servers can become difficult to rerun safely as the fleet grows.

For example, a script that appends to a configuration file and restarts the service will repeat both operations every time unless you write explicit state checks.

**Ansible modules can describe a desired state.** Idempotent modules compare that state with the current configuration and apply changes when needed.

## Agentless execution

The control node connects to managed systems using a connection plugin. A typical Linux setup uses SSH and runs Ansible modules with the target’s Python interpreter.

![Agent-based (Puppet/Chef) vs. Ansible](assets/ansible-medium-article/illustration-01.png)

*Figure 1. Agent-based (Puppet/Chef) vs. Ansible.*

With Ansible, you don't install an agent daemon on your servers. You don’t have to update background services or worry about daemon crashes.

If your target machine has **SSH** and **Python 3** installed (which virtually every modern Linux distro has out of the box), you are ready to automate.

## How a playbook runs

Ansible coordinates module execution from the control node. The sequence below describes a typical SSH-based run with a Python module.

When you run a playbook, Ansible:

1. **Generates Code:** Synthesizes a dedicated, standalone Python script for each task on your local control machine.
2. **Uploads Over SSH:** Copies that script into a temporary sandbox folder on the target node (`~/.ansible/tmp/`).
3. **Executes & Captures:** Runs the script using the target’s local Python interpreter, captures standard output as structured JSON (`changed: true/false`), and returns the result.
4. **Self-Cleans:** Instantly deletes the temporary files.

![How a playbook runs](assets/ansible-medium-article/illustration-02.png)

*Figure 2. How a playbook runs.*

Because of this design, Ansible runs fast, leaves zero residual bloat on your systems, and provides consistent, structured execution feedback.

## Idempotency and handlers

In mathematics and computer science, an operation is **idempotent** if applying it multiple times produces the exact same result as applying it once.

![Idempotency and handlers](assets/ansible-medium-article/illustration-03.png)

*Figure 3. Idempotency and handlers.*

### Restarting a service with a handler

What if you only want to restart your web server when the configuration file actually changes?

In Bash, you'd write fragile `diff` commands or blindly restart the service every single time. In Ansible, you use a **Handler**:

```yaml
tasks:
  - name: Deploy hardened NGINX configuration
    ansible.builtin.template:
      src: nginx.conf.j2
      dest: /etc/nginx/nginx.conf
    notify: Restart NGINX

handlers:
  - name: Restart NGINX
    ansible.builtin.systemd:
      name: nginx
      state: restarted
```

The template task notifies the handler when it reports a change. If it reports `ok`, this task does not trigger a restart.

## Anatomy of a production playbook

This playbook shows how to apply configuration changes in batches.

```yaml
---
- name: Configure Secure Production Edge Nodes
  hosts: webservers
  become: true             # Escalate to root via sudo
  serial: "50%"            # Upgrade 50% of the fleet at a time (Rolling deployment!)

  vars:
    http_port: 80
    max_clients: 4096

  tasks:
    # 1. Always use Fully Qualified Collection Names (FQCN)
    - name: Ensure NGINX and security packages are installed
      ansible.builtin.package:
        name:
          - nginx
          - ufw
        state: present

    # 2. Safety Net: Validate configuration before copying it live!
    - name: Template production NGINX configuration
      ansible.builtin.template:
        src: nginx.conf.j2
        dest: /etc/nginx/nginx.conf
        validate: "nginx -t -c %s"    # Rejects bad syntax before it breaks production
      notify: Reload NGINX

    # 3. Ensure the service is enabled on boot and running
    - name: Ensure NGINX is running
      ansible.builtin.systemd:
        name: nginx
        state: started
        enabled: true

  handlers:
    - name: Reload NGINX
      ansible.builtin.systemd:
        name: nginx
        state: reloaded
```

### Three Rules to Level Up Your Playbooks:

1. **Never use generic module names:** Use `ansible.builtin.package` instead of `apt` or `yum`. It makes your playbooks portable across Debian, Ubuntu, Rocky Linux, and Fedora.
2. **Always use `validate:`:** For services like NGINX, Apache, or `sshd`, the `validate:` parameter checks your syntax in a temp file *before* overwriting the live file. A broken syntax error will abort the task cleanly instead of taking down your live server!
3. **Batch your rollouts with `serial:`:** Don't hit 100 servers at the exact same second. Use `serial: "25%"` to roll updates out in safe waves.

## Managing secrets with Ansible Vault

Never, ever commit passwords, private keys, or API tokens into a Git repository.

Ansible provides **Ansible Vault**, an integrated AES-256 encryption engine:

```bash
# Encrypt an individual sensitive string directly into your YAML
ansible-vault encrypt_string 'MySuperSecretDBPassword!' --name 'db_password'
```

Output:
```yaml
db_password: !vault |
          $ANSIBLE_VAULT;1.1;AES256
          3664656166316238643864383132646237626131333734616263383461323334
          6538393963663738396531383561343763363363346261313363323061326630
```

You can commit this encrypted block safely to GitHub. When running the playbook, just provide the vault password or hook it up to AWS Secrets Manager or HashiCorp Vault.

## Tuning SSH connections and parallelism

If you think Ansible is slow, chances are your configuration is running on 2015 defaults.

Add these three lines to your `ansible.cfg` to supercharge performance:

```ini
[defaults]
forks = 30           # Run 30 parallel connections instead of the default 5!

[ssh_connection]
pipelining = True    # Stream Python code directly to memory; eliminate multi-hop SSH
ssh_args = -o ControlMaster=auto -o ControlPersist=60m
```

- **`ControlMaster`:** Reuses the same background SSH connection socket across all tasks instead of tearing down and negotiating new handshakes.
- **`pipelining = True`:** Cuts the number of network roundtrips per task from 4 down to 1.

## Key takeaways

Ansible isn’t just a tool; it’s a discipline that eliminates manual toil:

* **Treat configuration as code:** Store your playbooks in Git, lint them with `ansible-lint`, and test them in CI with Molecule.
* **Embrace idempotency:** If running your playbook twice produces red or yellow changes on the second run, investigate why.
* **Keep it simple:** Avoid over-engineering complex bash one-liners inside `shell:` tasks when dedicated Ansible modules already exist.

*What’s the craziest configuration drift bug you've ever had to troubleshoot in production? Let me know in the comments!*
