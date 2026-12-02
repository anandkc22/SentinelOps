export interface SeededRunbook {
  id: number;
  code: string;
  title: string;
  service_name: string;
  content: string;
}

export const SEEDED_RUNBOOKS: SeededRunbook[] = [
  {
    id: 1,
    code: 'RB-001',
    title: 'DB Connection Pool Exhaustion Recovery',
    service_name: 'checkout-api',
    content: `## Symptoms
- HikariCP or PgBouncer logs: "Connection is not available, request timed out after 30000ms"
- HTTP 500 spikes on /checkout endpoint; p99 latency > 10 s.
- Active connection count pinned at max_pool_size (default 20).

## Root Cause Checklist
1. Long-running transactions holding connections (check pg_stat_activity for idle-in-transaction > 60 s).
2. Missing connection release in a try/finally block after ORM session usage.
3. Sudden traffic spike exceeding pool headroom.

## Remediation Steps
1. Immediately terminate idle-in-transaction sessions:
   SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE state = 'idle in transaction' AND query_start < now() - interval '2 minutes';
2. Increase pool size to 50 in env var DB_POOL_MAX_SIZE and restart pods.
3. Add statement_timeout = '30s' to postgresql.conf to prevent future leaks.
4. Deploy code fix wrapping all ORM calls in \`async with session.begin():\`.`,
  },
  {
    id: 2,
    code: 'RB-002',
    title: 'Auth Service NullPointerException Runbook',
    service_name: 'auth-service',
    content: `## Symptoms
- java.lang.NullPointerException in AuthTokenValidator.validate() at line 87.
- 401 Unauthorized responses for all users; login page shows "Service Unavailable".
- Error burst starts exactly after a deployment (check last CI/CD run).

## Root Cause Checklist
1. Missing environment variable \`JWT_PUBLIC_KEY_PATH\` after infra migration.
2. Key rotation cron job ran but the new PEM file was not mounted into the container.
3. Race condition: service starts accepting requests before key store is initialized.

## Remediation Steps
1. Verify env var: kubectl exec deploy/auth-service -- printenv | grep JWT_PUBLIC_KEY_PATH.
2. If missing, patch deployment: kubectl set env deploy/auth-service JWT_PUBLIC_KEY_PATH=/etc/keys/pub.pem.
3. If PEM missing, re-run key rotation job: kubectl create job --from=cronjob/key-rotator manual-rotate.
4. Add a readiness probe that checks key store initialization before marking pod Ready.`,
  },
  {
    id: 3,
    code: 'RB-003',
    title: 'Redis Cache Timeout Troubleshooting',
    service_name: 'session-service',
    content: `## Symptoms
- redis.exceptions.TimeoutError: Timeout reading from socket after 1.0 seconds.
- User sessions lost; "Please log in again" errors across all services.
- Redis INFO shows used_memory > maxmemory; eviction policy is noeviction.

## Root Cause Checklist
1. Memory pressure: large session payloads (> 5 KB each) combined with user growth.
2. Slow Lua scripts blocking the event loop (SLOWLOG GET 10).
3. Network partition between app pods and Redis Sentinel.

## Remediation Steps
1. Flush expired keys: redis-cli --scan --pattern 'sess:*' | head -1000 | xargs redis-cli DEL.
2. Set eviction policy to allkeys-lru: CONFIG SET maxmemory-policy allkeys-lru.
3. Increase maxmemory to 512mb: CONFIG SET maxmemory 512mb && CONFIG REWRITE.
4. Compress session payloads (switch serializer from JSON to msgpack).
5. Investigate Lua scripts: SLOWLOG GET 10 and optimize or remove.`,
  },
  {
    id: 4,
    code: 'RB-004',
    title: 'Kafka Consumer Lag Remediation',
    service_name: 'order-processor',
    content: `## Symptoms
- Consumer group 'order-processor-cg' lag > 500 000 messages on partition 0-5.
- Order fulfillment delayed by 15+ minutes; SLA breach on order confirmation emails.
- Consumer logs: "CommitFailedException: Commit cannot be completed since the group has already rebalanced".

## Root Cause Checklist
1. Consumer processing time exceeds max.poll.interval.ms (default 300 s).
2. Partition rebalancing storm caused by frequent pod restarts (OOMKilled).
3. Upstream producer burst (flash sale) overwhelmed consumer throughput.

## Remediation Steps
1. Scale consumer group horizontally: kubectl scale deploy/order-processor --replicas=6.
2. Increase max.poll.interval.ms to 600000 and max.poll.records to 100.
3. If OOMKilled: raise memory limit to 1Gi in deployment spec.
4. Add a dead-letter topic for repeatedly failing messages to prevent poison-pill blocking.
5. Post-incident: implement backpressure with a rate-limiting sidecar.`,
  },
  {
    id: 5,
    code: 'RB-005',
    title: 'TLS Certificate Expiry Emergency Response',
    service_name: 'api-gateway',
    content: `## Symptoms
- NET::ERR_CERT_DATE_INVALID in browser; curl: "SSL certificate problem: certificate has expired".
- All HTTPS traffic fails; health-check probes return connection-refused.
- cert-manager logs: "Failed to renew certificate: ACME challenge timed out".

## Root Cause Checklist
1. cert-manager ClusterIssuer DNS01 challenge failed (DNS provider API key expired).
2. Let's Encrypt rate limit hit (> 50 certs per registered domain per week).
3. Ingress annotation mismatch after Helm chart upgrade dropped tls-secret reference.

## Remediation Steps
1. Emergency: manually upload a valid cert: kubectl create secret tls gw-tls --cert=fullchain.pem --key=privkey.pem -n ingress.
2. Patch ingress to reference new secret: kubectl annotate ingress api-gw nginx.ingress.kubernetes.io/ssl-redirect="true" --overwrite.
3. Fix cert-manager issuer: update DNS provider API key in Secret and re-trigger: kubectl delete certificate api-gw-cert (cert-manager recreates it).
4. Add a PagerDuty alert for certs expiring within 14 days: x509-certificate-exporter Helm chart.`,
  },
];
