import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyIncidentEvent,
  buildPostMortemMarkdown,
  computeTotalLatencyMs,
  createIncidentFromScenario,
  deriveApprovalState,
  filterIncidents,
  formatApprovalStateLabel,
  formatShortIncidentId,
  hasSelfCorrectionRetry,
  normalizeBackendIncident,
  translateLiveWsFrame,
} from './incidentReducer';
import { SIMULATION_SCENARIOS } from '../data/mockIncidents';
import {
  deriveWsBase,
  IncidentCopilotClient,
  type ApiNotification,
} from '../services/api';
import type {
  IncidentRecord,
  IncidentWsEvent,
  WsConnectionStatus,
} from '../types/incident';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('deriveWsBase converts http to ws and https to wss', () => {
  assert.equal(deriveWsBase('http://localhost:8000'), 'ws://localhost:8000');
  assert.equal(deriveWsBase('http://localhost:8000/'), 'ws://localhost:8000');
  assert.equal(
    deriveWsBase('https://sentinelops.onrender.com/'),
    'wss://sentinelops.onrender.com'
  );
});

test('createIncidentFromScenario initializes 5 LangGraph nodes and threadId', () => {
  const incident = createIncidentFromScenario(
    'INC-9001',
    SIMULATION_SCENARIOS[0],
    '2026-11-29T15:00:00Z',
    'thr_9001'
  );

  assert.equal(incident.id, 'INC-9001');
  assert.equal(incident.threadId, 'thr_9001');
  assert.equal(incident.status, 'investigating');
  assert.equal(incident.nodes.length, 5);
  assert.deepEqual(
    incident.nodes.map((n) => n.id),
    [
      'log_parser',
      'runbook_rag',
      'root_cause_critic',
      'propose_remediation',
      'execute_remediation',
    ]
  );
  assert.equal(hasSelfCorrectionRetry(incident), false);
});

test('applyIncidentEvent tracks self-correction retry loops, failed nodes, and total latency', () => {
  let incident = createIncidentFromScenario(
    'INC-9002',
    SIMULATION_SCENARIOS[0],
    '2026-11-29T15:00:00Z'
  );

  incident = applyIncidentEvent(incident, {
    type: 'node_completed',
    incidentId: 'INC-9002',
    nodeId: 'log_parser',
    attempt: 1,
    latencyMs: 300,
    summary: 'Parsed error',
    payload: { ok: true },
    timestamp: '2026-11-29T15:00:01Z',
  });

  incident = applyIncidentEvent(incident, {
    type: 'node_completed',
    incidentId: 'INC-9002',
    nodeId: 'root_cause_critic',
    attempt: 1,
    latencyMs: 350,
    summary: 'Low confidence retry',
    payload: { confidence_score: 0.6 },
    triggeredRetry: true,
    rewrittenQuery: 'refined query',
    timestamp: '2026-11-29T15:00:02Z',
  });

  incident = applyIncidentEvent(incident, {
    type: 'node_completed',
    incidentId: 'INC-9002',
    nodeId: 'root_cause_critic',
    attempt: 2,
    latencyMs: 320,
    summary: 'High confidence pass',
    payload: { confidence_score: 0.94 },
    triggeredRetry: false,
    timestamp: '2026-11-29T15:00:03Z',
  });

  assert.equal(hasSelfCorrectionRetry(incident), true);
  assert.equal(incident.retryCount, 1);
  assert.equal(computeTotalLatencyMs(incident), 970);
  const critic = incident.nodes.find((n) => n.id === 'root_cause_critic');
  assert.equal(critic?.attempts.length, 2);

  incident = applyIncidentEvent(incident, {
    type: 'node_failed',
    incidentId: 'INC-9002',
    nodeId: 'propose_remediation',
    latencyMs: 110,
    summary: 'LLM quota exceeded',
    payload: { error: '429' },
    timestamp: '2026-11-29T15:00:04Z',
  });
  const propose = incident.nodes.find((n) => n.id === 'propose_remediation');
  assert.equal(propose?.status, 'failed');
});

test('translateLiveWsFrame maps FastAPI WebSocket contract frames accurately', () => {
  const runningEvents = translateLiveWsFrame(
    'inc-42',
    {
      node: 'runbook_rag',
      status: 'running',
      payload: {},
      latency_ms: 0,
      timestamp: '2026-11-29T15:10:00Z',
    },
    {},
    'thr-42'
  );
  assert.equal(runningEvents[0]?.type, 'node_started');

  const hitlEvents = translateLiveWsFrame(
    'inc-42',
    {
      node: 'propose_remediation',
      status: 'waiting_approval',
      payload: {
        root_cause_hypothesis: 'Leaked async DB session',
        confidence_score: 0.92,
        proposed_action: 'Rollback commit #7e3b91a',
        command: 'argocd app rollback checkout-api',
      },
      latency_ms: 280,
      timestamp: '2026-11-29T15:10:05Z',
    },
    { propose_remediation: 1 },
    'thr-42'
  );
  assert.equal(hitlEvents.length, 2);
  assert.equal(hitlEvents[0]?.type, 'node_completed');
  assert.equal(hitlEvents[1]?.type, 'hitl_paused');
  if (hitlEvents[1]?.type === 'hitl_paused') {
    assert.equal(hitlEvents[1].brief.confidenceScore, 0.92);
    assert.equal(hitlEvents[1].brief.checkpointId, 'thr-42');
  }

  const failedEvents = translateLiveWsFrame(
    'inc-42',
    {
      node: 'log_parser',
      status: 'failed',
      payload: { error: 'Malformed JSON log' },
      latency_ms: 45,
      timestamp: '2026-11-29T15:10:06Z',
    },
    {},
    'thr-42'
  );
  assert.equal(failedEvents[0]?.type, 'node_failed');
});

test('normalizeBackendIncident converts FastAPI snake_case DTO into IncidentRecord', () => {
  const normalized = normalizeBackendIncident({
    incident_id: 'inc-live-1',
    thread_id: 'thr-live-1',
    title: 'Checkout Pool Exhaustion',
    service_name: 'checkout-api',
    severity: 'SEV-1',
    status: 'AWAITING_APPROVAL',
    root_cause: 'Connection leak inside Stripe retry block',
    confidence_score: 0.91,
    proposed_fix: 'Increase DB_POOL_SIZE to 50',
    created_at: '2026-11-29T15:00:00Z',
  });

  assert.equal(normalized.id, 'inc-live-1');
  assert.equal(normalized.threadId, 'thr-live-1');
  assert.equal(normalized.status, 'waiting_approval');
  assert.equal(normalized.brief?.confidenceScore, 0.91);
});

test('filterIncidents partitions active vs resolved/rejected correctly', () => {
  const activeInc = createIncidentFromScenario('INC-9100', SIMULATION_SCENARIOS[1]);
  const resolvedInc: IncidentRecord = {
    ...createIncidentFromScenario('INC-9101', SIMULATION_SCENARIOS[0]),
    status: 'resolved',
    resolvedAt: '2026-11-29T15:05:00Z',
  };
  const rejectedInc: IncidentRecord = {
    ...createIncidentFromScenario('INC-9102', SIMULATION_SCENARIOS[2]),
    status: 'rejected',
    resolvedAt: '2026-11-29T15:06:00Z',
  };
  const combined = [activeInc, resolvedInc, rejectedInc];

  assert.equal(filterIncidents(combined, 'all').length, 3);
  assert.equal(filterIncidents(combined, 'active').length, 1);
  assert.equal(filterIncidents(combined, 'resolved').length, 2);
});

test('buildPostMortemMarkdown includes root cause, confidence, commit, and outcome', () => {
  const base = createIncidentFromScenario('INC-2407', SIMULATION_SCENARIOS[0]);
  const completed: IncidentRecord = {
    ...base,
    status: 'resolved',
    resolvedAt: '2026-11-29T11:44:58Z',
    humanDecision: 'APPROVED',
    brief: {
      headline: 'DB connection pool exhausted',
      summary: 'Idle transactions pinned HikariPool.',
      affectedModule: 'checkout-api',
      exceptionType: 'TimeoutError',
      confidenceScore: 0.93,
      citedRunbook: {
        id: 'RB-001',
        title: 'DB Connection Pool Exhaustion Recovery',
        service: 'checkout-api',
        similarityScore: 0.93,
        section: 'Symptoms',
        excerpt: 'Active connections pinned at max_pool_size.',
      },
      relatedCommit: {
        hash: 'c38d10e',
        service: 'checkout-api',
        author: 'sre@sentinelops.io',
        committedAt: '2026-11-29T11:00:00Z',
        message: 'feat: add checkout transaction',
        diffSummary: 'orders.py (+12/-2)',
      },
      proposedAction: 'Terminate idle transactions',
      proposedCommand: 'SELECT pg_terminate_backend(pid);',
      riskAssessment: 'LOW',
      checkpointId: 'thr_2407',
    },
    outcome: {
      decision: 'APPROVED',
      decidedAt: '2026-11-29T11:44:58Z',
      feedback: 'LGTM',
      executedCommand: 'SELECT pg_terminate_backend(pid);',
      resultSummary: 'Pool recovered.',
      ticketId: 'OPS-4812',
    },
  };
  const md = buildPostMortemMarkdown(completed);
  assert.match(md, /# Incident Post-Mortem: INC-2407/);
  assert.match(md, /Confidence: 93%/);
  assert.match(md, /RB-001/);
  assert.match(md, /#c38d10e/);
  assert.match(md, /OPS-4812/);
});

test('IncidentCopilotClient enforces FastAPI contract and auto-reconnects dropped WebSockets', async () => {
  const originalFetch = globalThis.fetch;
  const originalWebSocket = globalThis.WebSocket;

  const fetchCalls: Array<{ url: string; method?: string; body?: string }> = [];
  const createdSockets: FakeWebSocket[] = [];

  class FakeWebSocket {
    public url: string;
    public onopen: (() => void) | null = null;
    public onmessage: ((ev: { data: string }) => void) | null = null;
    public onerror: (() => void) | null = null;
    public onclose: (() => void) | null = null;

    constructor(url: string) {
      this.url = url;
      createdSockets.push(this);
      setTimeout(() => this.onopen?.(), 5);
    }

    public close() {
      this.onclose?.();
    }

    public simulateDrop() {
      this.onerror?.();
      this.onclose?.();
    }

    public simulateFrame(frame: Record<string, unknown>) {
      this.onmessage?.({ data: JSON.stringify(frame) });
    }
  }

  globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    fetchCalls.push({
      url,
      method: init?.method,
      body: typeof init?.body === 'string' ? init.body : undefined,
    });

    if (url.endsWith('/api/incidents')) {
      return new Response(
        JSON.stringify([
          {
            incident_id: 'INC-LIVE-10',
            thread_id: 'thr-10',
            title: 'Past Live Incident',
            service_name: 'checkout-api',
            severity: 'SEV-2',
            status: 'resolved',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.endsWith('/api/incidents/trigger')) {
      return new Response(
        JSON.stringify({
          incident_id: 'INC-LIVE-11',
          thread_id: 'thr-live-11',
          status: 'investigating',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.endsWith('/api/incidents/INC-LIVE-11/decision')) {
      return new Response(
        JSON.stringify({
          status: 'resolved',
          remediation_result: {
            summary: 'Live rollback completed cleanly',
            ticket_id: 'OPS-9901',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  try {
    let activeRecord: IncidentRecord | null = null;
    const statuses: WsConnectionStatus[] = [];
    const notifications: ApiNotification[] = [];

    const client = new IncidentCopilotClient({
      apiBaseUrl: 'https://api.sentinelops.dev',
      reconnectBaseDelayMs: 20,
      maxReconnectAttempts: 3,
      onEvent: (event) => {
        if (activeRecord) {
          activeRecord = applyIncidentEvent(activeRecord, event);
        }
      },
      onStatusChange: (status) => statuses.push(status),
      onNotification: (n) => notifications.push(n),
    });

    assert.equal(client.getWsBaseUrl(), 'wss://api.sentinelops.dev');

    // 1. GET /api/incidents
    const list = await client.fetchInitialIncidents();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, 'INC-LIVE-10');

    // 2. POST /api/incidents/trigger -> { preset_id }
    activeRecord = await client.triggerSimulatedIncident('db_pool');
    assert.equal(activeRecord.id, 'INC-LIVE-11');
    assert.equal(activeRecord.threadId, 'thr-live-11');
    assert.equal(fetchCalls[1].url, 'https://api.sentinelops.dev/api/incidents/trigger');
    assert.deepEqual(JSON.parse(fetchCalls[1].body!), { preset_id: 'db_pool' });

    await wait(15);
    assert.equal(createdSockets.length, 1);
    assert.equal(
      createdSockets[0].url,
      'wss://api.sentinelops.dev/ws/incidents/INC-LIVE-11'
    );

    // 3. Simulate unexpected WebSocket drop -> verify automatic reconnect!
    createdSockets[0].simulateDrop();
    assert.ok(statuses.includes('reconnecting'));
    await wait(45);
    assert.equal(createdSockets.length, 2);
    assert.ok(
      notifications.some((n) => n.title === 'WebSocket Reconnected')
    );

    // 4. Receive waiting_approval frame on reconnected socket
    createdSockets[1].simulateFrame({
      node: 'propose_remediation',
      status: 'waiting_approval',
      payload: {
        root_cause_hypothesis: 'Pool exhausted',
        confidence_score: 0.95,
        proposed_action: 'Rollback deployment',
      },
      latency_ms: 210,
      timestamp: '2026-11-29T16:00:00Z',
    });
    assert.equal(activeRecord.status, 'waiting_approval');

    // 5. POST /api/incidents/{id}/decision -> { thread_id, action, feedback }
    const decisionRes = await client.submitHumanDecision(
      'INC-LIVE-11',
      'thr-live-11',
      'APPROVED',
      'Ship it'
    );
    assert.equal(decisionRes?.status, 'resolved');
    assert.equal(
      fetchCalls[2].url,
      'https://api.sentinelops.dev/api/incidents/INC-LIVE-11/decision'
    );
    assert.deepEqual(JSON.parse(fetchCalls[2].body!), {
      thread_id: 'thr-live-11',
      action: 'approve',
      feedback: 'Ship it',
    });
    assert.equal(activeRecord.status, 'resolved');
    assert.equal(activeRecord.outcome?.ticketId, 'OPS-9901');

    client.disconnectAll();
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalWebSocket;
  }
});

test('formatShortIncidentId formats 36-char UUIDs as INC-XXXX and preserves short IDs', () => {
  assert.equal(
    formatShortIncidentId('d48c1234-5678-4abc-9def-1234567890ab'),
    'INC-D48C'
  );
  assert.equal(formatShortIncidentId('INC-2407'), 'INC-2407');
});

test('normalizeBackendIncident hydrates historical audit_logs, total latency, and resolved action details', () => {
  const hydrated = normalizeBackendIncident({
    id: 'd48c1234-5678-4abc-9def-1234567890ab',
    thread_id: 'thread_d48c1234',
    preset_id: 'redis_timeout',
    service_name: 'session-service',
    severity: 'SEV2',
    status: 'RESOLVED',
    root_cause: 'Redis memory pressure caused eviction stalls.',
    summary: 'RB-003 confirms maxmemory=512mb with noeviction causes timeouts.',
    confidence_score: 0.94,
    action_type: 'update_env_var',
    preview_command: 'kubectl set env deployment/session-service REDIS_MAXMEMORY_POLICY=allkeys-lru',
    created_at: '2026-12-01T10:00:00Z',
    audit_logs: [
      {
        id: 1,
        node_name: 'log_parser',
        status: 'completed',
        latency_ms: 300,
        payload: { parsed_error: { stack_trace_summary: 'Timeout reading from Redis socket' } },
        created_at: '2026-12-01T10:00:01Z',
      },
      {
        id: 2,
        node_name: 'runbook_rag',
        status: 'completed',
        latency_ms: 250,
        payload: { retrieved_runbooks: [] },
        created_at: '2026-12-01T10:00:02Z',
      },
      {
        id: 3,
        node_name: 'root_cause_critic',
        status: 'completed',
        latency_ms: 400,
        payload: { root_cause_analysis: { root_cause: 'Redis memory pressure' } },
        created_at: '2026-12-01T10:00:03Z',
      },
      {
        id: 4,
        node_name: 'propose_remediation',
        status: 'completed',
        latency_ms: 200,
        payload: { proposed_action: { risk_summary: 'Set allkeys-lru eviction policy' } },
        created_at: '2026-12-01T10:00:04Z',
      },
      {
        id: 5,
        node_name: 'execute_remediation',
        status: 'completed',
        latency_ms: 150,
        payload: {
          remediation_result: {
            status: 'executed',
            ticket_id: 'INC-D48C',
            action: {
              action_type: 'update_env_var',
              preview_command: 'kubectl set env deployment/session-service REDIS_MAXMEMORY_POLICY=allkeys-lru',
            },
            executed_command: 'kubectl set env deployment/session-service REDIS_MAXMEMORY_POLICY=allkeys-lru',
            summary: 'Allowlisted remediation executed successfully.',
          },
        },
        created_at: '2026-12-01T10:00:05Z',
      },
    ],
  });

  assert.equal(hydrated.title, 'Redis Cache Timeout');
  assert.equal(computeTotalLatencyMs(hydrated), 1300);
  assert.ok(hydrated.nodes.every((n) => n.status === 'completed'));
  assert.equal(hydrated.outcome?.ticketId, 'INC-D48C');
  assert.equal(hydrated.outcome?.actionType, 'update_env_var');
  assert.equal(
    hydrated.outcome?.executedCommand,
    'kubectl set env deployment/session-service REDIS_MAXMEMORY_POLICY=allkeys-lru'
  );
});

test('normalizeBackendIncident preserves retrievedRunbooks, supporting_passage, and noRelevantRunbooks', () => {
  const lowMatch = normalizeBackendIncident({
    id: 'e1e2e3e4-5678-4abc-9def-1234567890ab',
    thread_id: 'thread_e1e2e3e4',
    service_name: 'ml-inference-gpu',
    severity: 'SEV1',
    status: 'AWAITING_APPROVAL',
    raw_log: 'CUDA out of memory',
    root_cause: 'No matching runbook found for GPU OOM.',
    confidence_score: 0.45,
    citation_verified: false,
    no_relevant_runbooks: true,
    retrieved_runbooks: [
      {
        id: 'RB-006',
        title: '[Synthetic] Kubernetes Pod CrashLoopBackOff & OOMKilled Triage',
        service_name: 'inventory-service',
        category: 'compute',
        environment: 'production',
        is_synthetic: true,
        section: 'Symptoms',
        supporting_passage: 'Memory cgroup out of memory: Killed process',
        cosine_distance: 0.58,
        similarity_score: 0.42,
        meets_threshold: false,
      },
    ],
  });

  assert.equal(lowMatch.brief?.noRelevantRunbooks, true);
  assert.equal(lowMatch.brief?.citedRunbook, null);
  assert.equal(lowMatch.brief?.retrievedRunbooks?.length, 1);
  assert.equal(lowMatch.brief?.retrievedRunbooks?.[0].meetsThreshold, false);
  assert.equal(
    lowMatch.brief?.retrievedRunbooks?.[0].excerpt,
    'Memory cgroup out of memory: Killed process'
  );
  assert.equal(lowMatch.brief?.retrievedRunbooks?.[0].cosineDistance, 0.58);
});

test('deriveApprovalState covers waiting_approval, executing, completed, rejected, approved, and failed', () => {
  const base = createIncidentFromScenario(
    'INC-7001',
    SIMULATION_SCENARIOS[0],
    '2026-12-01T10:00:00Z',
    'thr_7001'
  );
  const waiting: IncidentRecord = { ...base, status: 'waiting_approval' };
  assert.equal(deriveApprovalState(waiting, null, null), 'waiting_approval');
  assert.equal(formatApprovalStateLabel('waiting_approval'), 'Waiting for approval');

  assert.equal(deriveApprovalState(waiting, 'approve', null), 'executing');
  assert.equal(formatApprovalStateLabel('executing'), 'Executing');

  assert.equal(deriveApprovalState(waiting, 'reject', null), 'rejected');
  assert.equal(deriveApprovalState(waiting, null, 'HTTP 409'), 'failed');

  assert.equal(
    deriveApprovalState({ ...base, status: 'resolved', humanDecision: 'APPROVED' }, null, null),
    'completed'
  );
  assert.equal(
    deriveApprovalState({ ...base, status: 'investigating', humanDecision: 'APPROVED' }, null, null),
    'approved'
  );
  assert.equal(
    deriveApprovalState({ ...base, status: 'failed' }, null, null),
    'failed'
  );

  const rejEvents = translateLiveWsFrame(
    'INC-7001',
    {
      node: 'execute_remediation',
      status: 'rejected',
      payload: { ticket_id: 'INC-7001', summary: 'Rejected by operator' },
      latency_ms: 12,
      timestamp: '2026-12-01T10:01:00Z',
    },
    {},
    'thr_7001'
  );
  assert.equal(rejEvents[0].type, 'incident_rejected');
});
