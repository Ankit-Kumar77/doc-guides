# VictoriaMetrics and vmagent: Operating a Metrics Pipeline at Scale

*Follow metrics from scrapers through storage and query components, and examine buffering, cardinality, and MetricsQL.*

![VictoriaMetrics — A metrics ingestion pipeline. Scrape targets → vmagent queue → Metrics storage.](assets/victoriametrics-medium-article/cover.png)

A single high-cardinality label can create a large number of time series after a deployment.

It’s 3:00 PM on a Tuesday. A development team rolls out a new microservice release. Unbeknownst to them, someone accidentally added `user_id` or `order_uuid` as a metric label.

Within 4 minutes, the number of active time-series skyrockets from 200,000 to 12,000,000.

Prometheus hits a **High Cardinality Explosion**.

Its memory usage climbs from 8 GB to 64 GB, hitting the node limit.

💥 **`OOMKilled`**.

Then comes the real insult: When the container restarts, Prometheus has to replay hours of Write-Ahead Logs (WAL) before it can serve a single query. Your dashboards are completely blind for the next 45 minutes while your team scrambles in an incident room.

This is the scaling wall of vanilla Prometheus.

Enter **VictoriaMetrics and `vmagent`**: the high-performance, drop-in replacement that has quietly become the gold standard for high-throughput metric platforms.

Here is why platform teams are making the switch.

## VictoriaMetrics cluster architecture

Think of Prometheus like a massive, heavy **Cargo Ship**:

* It does everything itself (scrapes targets, stores metrics, computes queries, manages alerts).
* Because it holds the entire active index in RAM, unexpected label spikes cause it to take on water and sink.

**VictoriaMetrics is a decoupled Bullet Train with specialized cars:**

![The VictoriaMetrics cluster mental model](assets/victoriametrics-medium-article/illustration-01.png)

*Figure 1. The VictoriaMetrics cluster mental model.*

1. **`vmagent`** handles scraping and edge buffering with a tiny memory footprint.
2. **`vminsert`** routes incoming datapoints statelessly.
3. **`vmstorage`** writes compressed data to disk using LSM-tree principles.
4. **`vmselect`** executes lightning-fast PromQL/MetricsQL queries across all storage nodes.

Each component scales independently. If query volume spikes, scale `vmselect`. If ingestion doubles, scale `vminsert`.

## Scraping and disk-backed buffering with vmagent

If your central metric database goes down for maintenance or experiences a network partition, what happens to your metrics?

With standard Prometheus, they are dropped into the void.

With **`vmagent`**, something magical happens:

![Scraping and disk-backed buffering with vmagent](assets/victoriametrics-medium-article/illustration-02.png)

*Figure 2. Scraping and disk-backed buffering with vmagent.*

`vmagent` automatically spools metrics to a persistent local disk queue (`-remoteWrite.tmpDataPath`). The moment the central database comes back online, `vmagent` drains the buffer and streams every missing datapoint seamlessly.

**Zero metric gaps. Zero missed alerts.**

## Managing high-cardinality metrics

Why doesn't VictoriaMetrics OOM when someone dumps 50,000,000 series into it?

Three architectural reasons:

1. **Per-Day Inverted Indexing:** Unlike Prometheus, which keeps long-lived indexes in memory, VictoriaMetrics indexes data per day. Queries for recent data only touch today's lean index.
2. **TSID Lookups:** Every metric series is mapped to a 64-bit integer ID (`TSID`). Internal storage and caching operate purely on integers, bypassing expensive string comparisons during write surges.
3. **Zstandard (ZSTD) Compression:** VictoriaMetrics compresses metrics down to **0.4 to 1.5 bytes per datapoint** (compared to 2–3 bytes in Prometheus). That’s an immediate **70%–80% reduction in disk storage costs**.

## PromQL and MetricsQL

VictoriaMetrics is 100% compatible with standard PromQL. You can point Grafana directly to it, and every dashboard works out of the box.

But it also introduces **MetricsQL**, which fixes historical PromQL headaches:

```promql
# Standard PromQL subquery (Slow, heavy, cumbersome syntax)
histogram_quantile(0.95, sum(rate(http_duration_seconds_bucket[5m])) by (le))[1d:1h]

# Clean MetricsQL (Smooth, fast windowed aggregation)
histogram_quantile(0.95, sum(rate(http_duration_seconds_bucket[1d])) by (le))
```

MetricsQL also adds powerful helper functions like `running_sum()`, `integrate()`, and smooth `rate()` windowing that doesn't drop spikes at step boundaries.

## Running a local VictoriaMetrics instance

You don't need a 20-node Kubernetes cluster to try it. You can run VictoriaMetrics locally with Docker Compose:

```yaml
version: '3.8'

services:
  # The Database Engine (Single-Node)
  victoriametrics:
    image: victoriametrics/victoria-metrics:v1.95.1
    ports:
      - "8428:8428"
    volumes:
      - vmdata:/victoria-metrics-data

  # The Lightweight Scraper
  vmagent:
    image: victoriametrics/vmagent:v1.95.1
    ports:
      - "8429:8429"
    volumes:
      - ./vmagent.yml:/etc/vmagent.yml
      - vmbuffer:/vmagent-buffer
    command:
      - "-promscrape.config=/etc/vmagent.yml"
      - "-remoteWrite.url=http://victoriametrics:8428/api/v1/write"
      - "-remoteWrite.tmpDataPath=/vmagent-buffer"

volumes:
  vmdata:
  vmbuffer:
```

Spin it up:
```bash
docker compose up -d
```
Navigate to `http://localhost:8428/vmui` to enjoy the fast built-in Web UI!

## Metrics operations checklist

1. **Always configure `-remoteWrite.tmpDataPath` on `vmagent`:** Never run without a local disk buffer. It’s your insurance policy against network partitions.
2. **Enable Deduplication for HA Pairs:** If you run redundant scrapers for high availability, pass `-dedup.minScrapeInterval=30s` to prevent duplicate metric storage.
3. **Lock `-memory.allowedPercent=60`:** Leave breathing room for the operating system page cache to maximize disk read performance.
4. **Use `vmbackup` for Disaster Recovery:** Don't rely on raw disk snapshots. `vmbackup` generates consistent point-in-time backups to AWS S3 without stopping the database.

## Key takeaways

Observability shouldn't require a dedicated team of five engineers just to keep the monitoring database from running out of RAM.

When you switch to VictoriaMetrics:

* Your memory footprint drops by up to **80%**.
* Your storage bill shrinks by up to **75%**.
* Your scrapers survive network drops with zero data loss.
* Your Prometheus dashboards just work—only faster.

*What’s the worst Prometheus OOM incident you’ve had to debug? Are you running VictoriaMetrics single-node or cluster? Let’s chat in the comments!*
