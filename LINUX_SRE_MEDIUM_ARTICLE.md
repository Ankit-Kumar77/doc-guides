# The 60-Second Linux Triage: How Principal SREs Debug Production Outages

### Why high load average doesn't always mean high CPU, how to catch phantom deleted files, and the 10 commands to run when production goes down.

---

It’s 3:15 AM. Your phone rings with a PagerDuty alert:

> **CRITICAL: Production API Node unresponsive. Response time > 10,000ms.**

You SSH into the box. Your adrenaline is pumping. 

Junior engineers often panic and do one of two things:
1. They blindly run `sudo systemctl restart everything` (which wipes out the in-memory core dump and destroys forensic evidence).
2. Or they type `top`, stare blankly at numbers dancing across the terminal, and start guessing.

**Senior Site Reliability Engineers don't guess.**

They treat the Linux operating system like a medical patient in an emergency room. They follow a deterministic, non-invasive methodology called the **USE Method** (Utilization, Saturation, Errors) to isolate the bottleneck in under 60 seconds.

Here is the exact mental model and command toolkit you need to triage Linux like a Principal SRE.

---

## 1. The Mystery of Load Average: Why Load Is 25 on a 4-Core CPU

You type `uptime` and see this:
```
load average: 24.12, 18.05, 12.30
```
On a 4-core machine, that looks catastrophic! You assume CPU usage is pegged at 100%.

You open `top`, and to your shock, **CPU utilization is only 8%**.

What is happening?

```
+-------------------------------------------------------------------------+
|                    THE LINUX LOAD AVERAGE FORMULA                       |
+-------------------------------------------------------------------------+
  Load = Processes in 'R' (Running on CPU) 
       + Processes in 'D' (Uninterruptible Sleep waiting on Disk / NFS)
```

In Linux, **Load Average does NOT just measure CPU**. It also counts processes in the **Uninterruptible Sleep (`D`) state**—usually threads blocked waiting on slow NVMe disk I/O, corrupted network storage (NFS), or lock contention.

If your load is 25 but CPU is 8%, **stop debugging your code**. Your storage subsystem or disk controller is saturated!

---

## 2. The Inode Ghost: "No Space Left on Device" (When df says 90% Free!)

Here is an incident that has stumped thousands of engineers:

Your database or application crashes with:
```
Error: No space left on device
```
You immediately run `df -h`, and the disk reports:
```
Filesystem      Size  Used Avail Use% Mounted on
/dev/nvme0n1p1  100G   15G   85G  15% /
```
You have 85 Gigabytes of free disk space! Why is it throwing an error?

### The Answer: Inode Exhaustion
Every single file on Linux requires an **Inode** (metadata index). 

If an application generates millions of tiny zero-byte files (temporary sessions, unrotated logs), **you run out of Inodes before you run out of disk space.**

```bash
# The Lifesaver Command: Check Inode utilization
df -i
```
If `IUse%` is **100%**, your disk is full, even if you have 500 GB of free space!

---

## 3. The Phantom Disk Consumer: Deleted Files Held by Open Processes

Another classic production trap:

Your disk reaches 100%. You find a massive 40 GB log file:
```bash
sudo rm /var/log/bloated_app.log
```
You run `df -h` expecting 40 GB to be freed. **Nothing changes! The disk is still 100% full!**

Why?
In Linux, deleting a file with `rm` merely removes its directory entry. If a running process still holds an open file handle to that log, the kernel **keeps the blocks allocated on disk** until the process terminates!

```bash
# Find phantom deleted files still consuming space:
lsof +L1
```

### The SRE Fix:
Never `rm` active log files! Instead, **truncate them in place**:
```bash
# Frees disk space immediately without killing the process
sudo truncate -s 0 /var/log/bloated_app.log
```

---

## 4. Brendan Gregg's 60-Second Linux Triage Routine

When an incident starts, execute these commands in sequence to diagnose CPU, memory, storage, and networking:

```bash
# 1. Check Load Average & Uptime (CPU vs Disk saturation)
uptime

# 2. Check Kernel Ring Buffer for hardware faults or OOM crashes
dmesg -T | tail -n 30

# 3. Check CPU, wait time, and swap activity every 1 second
vmstat 1 5
# Look at 'r' (run queue), 'si/so' (swapping), and 'wa' (I/O wait)

# 4. Check per-core CPU utilization (Identify single-thread bottlenecks)
mpstat -P ALL 1 1

# 5. Check which specific processes are eating CPU
pidstat 1 3

# 6. Check Disk Latency & Saturation (Crucial!)
iostat -xz 1 3
# If %util > 90% or await > 15ms, disk is your bottleneck!

# 7. Check Real Memory (Look at 'available', not 'free')
free -h

# 8. Check Disk Capacity AND Inodes
df -h
df -i

# 9. Check Network Interface Packet Drops
ip -s link

# 10. Check Socket Connection States
ss -s
```

---

## 5. Why `kill -9` Is a Production Sin

When a process is unresponsive, junior engineers immediately reach for:
```bash
kill -9 <PID>  # SIGKILL
```

`kill -9` sends an uncatchable `SIGKILL` directly to the Linux kernel. The application gets **zero milliseconds to clean up**:
* Database connection pools aren't closed.
* In-flight socket writes are truncated.
* State files are corrupted.

### The Professional SRE Order:
1. Always send **`kill -15 <PID>` (`SIGTERM`)** first. This politely asks the process to finish active requests and shut down gracefully.
2. Wait 10 seconds.
3. Only if the process is completely deadlocked, escalate to `kill -9`.

---

## 6. The 4 SRE Commandments of Linux Operations

1. **Never Trust `free` RAM; Look at `available`:** Linux aggressively uses unused RAM for read-ahead **Page Cache**. That memory is instantly reclaimable when applications request it.
2. **Never Run Unconstrained `strace` on Production APIs:** Running `strace -p <PID>` can slow down high-throughput processes by 50x–100x. Use lightweight **eBPF tools** (`bpftrace`) instead.
3. **Always Separate `/var/log` on Its Own Partition:** Never let a runaway application log file fill up the root `/` partition. If `/` fills to 100%, system daemons and SSH logins fail.
4. **Tune Socket Limits in `sysctl.conf`:** By default, Linux limits socket listen backlogs (`somaxconn`) to 128 or 4096. For high-traffic web servers, tune it to 65,535.

---

## Summary: Calm Under Fire

Production outages are stressful, but operating systems are deterministic machines.

When you master kernel primitives:
* You stop guessing and start measuring.
* You isolate bottlenecks in 60 seconds.
* You solve incidents with surgical precision.

---

*What’s the strangest Linux kernel bug or production outage you've ever had to debug? Let me know in the comments!*
