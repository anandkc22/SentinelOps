import {
  createInitialNodes,
  LANGGRAPH_NODE_ORDER,
} from '@/src/data/mockIncidents';
import type {
  AgentNodeId,
  ApprovalLifecycleState,
  ExecutionOutcome,
  ExtractedLogEvidence,
  IncidentRecord,
  IncidentStatus,
  IncidentWsEvent,
  InjectionEvidenceItem,
  LiveWsFrame,
  RelatedCommit,
  RootCauseBrief,
  RunbookSnippet,
  ScenarioDefinition,
  Severity,
} from '@/src/types/incident';

export type QueueFilter = 'all' | 'active' | 'resolved';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PRESET_TITLES: Record<string, string> = {
  db_pool: 'DB Connection Pool Exhaustion',
  auth_npe: 'Auth Service NPE',
  redis_timeout: 'Redis Cache Timeout',
  log_injection: 'Log Injection Attack',
};

export function formatShortIncidentId(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) return 'INC-0000';
  if (UUID_RE.test(trimmed)) {
    return `INC-${trimmed.replace(/-/g, '').slice(0, 4).toUpperCase()}`;
  }
  return trimmed;
}

export function createIncidentFromScenario(
  id: string,
  scenario: ScenarioDefinition,
  createdAt: string = new Date().toISOString(),
  threadId: string = `thr_${id.toLowerCase().replace(/[^a-z0-9]/g, '_')}`
): IncidentRecord {
  return {
    id,
    threadId,
    scenarioId: scenario.id,
    title: scenario.label,
    serviceName: scenario.serviceName,
    environment: scenario.environment,
    severity: scenario.severity,
    status: 'investigating',
    createdAt,
    resolvedAt: null,
    rawStackTrace: scenario.rawStackTrace,
    nodes: createInitialNodes(),
    brief: null,
    humanDecision: 'PENDING',
    outcome: null,
    retryCount: 0,
  };
}

export function applyIncidentEvent(
  incident: IncidentRecord,
  event: IncidentWsEvent
): IncidentRecord {
  if (event.incidentId !== incident.id) {
    return incident;
  }

  switch (event.type) {
    case 'node_started': {
      return {
        ...incident,
        nodes: incident.nodes.map((node) =>
          node.id === event.nodeId
            ? {
                ...node,
                status: event.attempt > 1 ? 'retrying' : 'running',
                startedAt: node.startedAt ?? event.timestamp,
              }
            : node
        ),
      };
    }

    case 'node_completed': {
      const triggeredRetry = Boolean(event.triggeredRetry);
      const nextRetryCount = triggeredRetry
        ? incident.retryCount + 1
        : incident.retryCount;

      return {
        ...incident,
        retryCount: nextRetryCount,
        nodes: incident.nodes.map((node) => {
          if (node.id !== event.nodeId) return node;
          const attemptRecord = {
            attempt: event.attempt,
            latencyMs: event.latencyMs,
            completedAt: event.timestamp,
            summary: event.summary,
            payload: event.payload,
            runbookSnippets: event.runbookSnippets,
            relatedCommits: event.relatedCommits,
            triggeredRetry: event.triggeredRetry,
            rewrittenQuery: event.rewrittenQuery,
          };

          const isDuplicateAttempt = node.attempts.some(
            (a) =>
              a.attempt === event.attempt &&
              a.completedAt === event.timestamp
          );
          if (isDuplicateAttempt) {
            return node;
          }

          return {
            ...node,
            status: 'completed',
            latencyMs: event.latencyMs,
            completedAt: event.timestamp,
            summary: event.summary,
            payload: event.payload,
            runbookSnippets: event.runbookSnippets ?? node.runbookSnippets,
            relatedCommits: event.relatedCommits ?? node.relatedCommits,
            retryCount: triggeredRetry ? node.retryCount + 1 : node.retryCount,
            triggeredRetry: node.triggeredRetry || triggeredRetry,
            attempts: [...node.attempts, attemptRecord],
          };
        }),
      };
    }

    case 'node_failed': {
      return {
        ...incident,
        status: 'failed',
        approvalError: event.summary,
        nodes: incident.nodes.map((node) =>
          node.id === event.nodeId
            ? {
                ...node,
                status: 'failed',
                latencyMs: event.latencyMs,
                completedAt: event.timestamp,
                summary: event.summary,
                payload: event.payload,
                attempts: [
                  ...node.attempts,
                  {
                    attempt: node.attempts.length + 1,
                    latencyMs: event.latencyMs,
                    completedAt: event.timestamp,
                    summary: event.summary,
                    payload: event.payload,
                  },
                ],
              }
            : node
        ),
      };
    }

    case 'hitl_paused': {
      const logParserPayload = asRecord(
        incident.nodes.find((n) => n.id === 'log_parser')?.payload
      );
      const parsedErrObj = asRecord(logParserPayload.parsed_error);
      const criticPayload = asRecord(
        incident.nodes.find((n) => n.id === 'root_cause_critic')?.payload
      );
      const criticRca = asRecord(criticPayload.root_cause_analysis);
      const rawCitedIds = Array.isArray(criticRca.cited_runbook_ids)
        ? criticRca.cited_runbook_ids.map((id) => String(id))
        : [];
      const fallbackExtracted: ExtractedLogEvidence | null =
        Object.keys(parsedErrObj).length > 0
          ? {
              serviceName: asString(parsedErrObj.service_name) || undefined,
              errorType: asString(parsedErrObj.error_type) || undefined,
              stackTraceSummary:
                asString(parsedErrObj.stack_trace_summary) || undefined,
              searchQuery: asString(parsedErrObj.search_query) || undefined,
              incidentCategory:
                asString(parsedErrObj.incident_category) || undefined,
              environment: asString(parsedErrObj.environment) || undefined,
            }
          : null;
      const ragNode = incident.nodes.find((n) => n.id === 'runbook_rag');
      const ragSnippets = ragNode?.runbookSnippets ?? [];
      const briefRetrieved =
        event.brief.retrievedRunbooks && event.brief.retrievedRunbooks.length > 0
          ? event.brief.retrievedRunbooks
          : ragSnippets;
      const rawNodeEvidence = Array.isArray(logParserPayload.injection_evidence)
        ? logParserPayload.injection_evidence
            .map((item) => {
              const r = asRecord(item);
              const pattern_name = asString(r.pattern_name);
              const matched_excerpt = asString(r.matched_excerpt);
              return pattern_name || matched_excerpt
                ? {
                    pattern_name: pattern_name || 'prompt_injection',
                    matched_excerpt: matched_excerpt || pattern_name,
                  }
                : null;
            })
            .filter((x): x is InjectionEvidenceItem => x !== null)
        : [];
      const mergedBrief: RootCauseBrief = {
        ...event.brief,
        extractedLogEvidence:
          event.brief.extractedLogEvidence ?? fallbackExtracted,
        citedRunbookIds:
          event.brief.citedRunbookIds && event.brief.citedRunbookIds.length > 0
            ? event.brief.citedRunbookIds
            : rawCitedIds,
        retrievedRunbooks: briefRetrieved,
        noRelevantRunbooks:
          event.brief.noRelevantRunbooks ??
          (briefRetrieved.length > 0
            ? !briefRetrieved.some(
                (s) => s.meetsThreshold !== false && s.similarityScore >= 0.65
              )
            : false),
        injectionDetected:
          event.brief.injectionDetected ??
          Boolean(logParserPayload.injection_detected),
        injectionEvidence:
          event.brief.injectionEvidence &&
          event.brief.injectionEvidence.length > 0
            ? event.brief.injectionEvidence
            : rawNodeEvidence,
        secretsRedacted:
          event.brief.secretsRedacted ??
          Boolean(logParserPayload.secrets_redacted),
        redactedSecretTypes:
          event.brief.redactedSecretTypes &&
          event.brief.redactedSecretTypes.length > 0
            ? event.brief.redactedSecretTypes
            : Array.isArray(logParserPayload.redacted_secret_types)
              ? logParserPayload.redacted_secret_types.map((t) => String(t))
              : [],
      };
      return {
        ...incident,
        status: 'waiting_approval',
        brief: mergedBrief,
        nodes: incident.nodes.map((node) =>
          node.id === 'execute_remediation'
            ? {
                ...node,
                status: 'paused',
                summary: 'Paused at approval gate. Awaiting operator sign-off.',
              }
            : node
        ),
      };
    }

    case 'incident_resolved': {
      return {
        ...incident,
        status: 'resolved',
        humanDecision: 'APPROVED',
        resolvedAt: event.timestamp,
        outcome: event.outcome,
        nodes: incident.nodes.map((node) =>
          node.id === 'execute_remediation'
            ? {
                ...node,
                status: 'completed',
                latencyMs: event.latencyMs,
                completedAt: event.timestamp,
                summary: event.summary,
                payload: event.payload,
                attempts:
                  node.attempts.length > 0 && node.status === 'completed'
                    ? node.attempts
                    : [
                        ...node.attempts,
                        {
                          attempt: 1,
                          latencyMs: event.latencyMs,
                          completedAt: event.timestamp,
                          summary: event.summary,
                          payload: event.payload,
                        },
                      ],
              }
            : node
        ),
      };
    }

    case 'incident_rejected': {
      return {
        ...incident,
        status: 'rejected',
        humanDecision: 'REJECTED',
        resolvedAt: event.timestamp,
        outcome: event.outcome,
        nodes: incident.nodes.map((node) =>
          node.id === 'execute_remediation'
            ? {
                ...node,
                status: 'rejected',
                completedAt: event.timestamp,
                summary:
                  'Execution aborted by human operator. Escalated to on-call engineering tier-2.',
                payload: {
                  human_decision: 'REJECTED',
                  ticket_id: event.outcome.ticketId,
                  feedback: event.outcome.feedback || 'No feedback provided',
                },
              }
            : node
        ),
      };
    }
  }
}

export function isAgentNodeId(value: string): value is AgentNodeId {
  return (LANGGRAPH_NODE_ORDER as string[]).includes(value);
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim().length > 0
    ? value
    : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizeRunbookSnippet(
  raw: unknown,
  index: number
): RunbookSnippet | null {
  if (typeof raw === 'string' && raw.trim()) {
    return {
      id: `RB-${String(index + 1).padStart(3, '0')}`,
      title: 'Retrieved Runbook Snippet',
      service: 'production',
      similarityScore: 0.9,
      meetsThreshold: true,
      section: 'Matched Section',
      excerpt: raw,
    };
  }
  const obj = asRecord(raw);
  const excerpt = asString(
    obj.supporting_passage ?? obj.excerpt ?? obj.content ?? obj.text ?? obj.snippet
  );
  if (!excerpt && !asString(obj.title)) return null;
  const similarityScore = asNumber(
    obj.similarityScore ?? obj.similarity_score ?? obj.score,
    0.9
  );
  const cosineDistance =
    typeof obj.cosine_distance === 'number'
      ? obj.cosine_distance
      : typeof obj.cosineDistance === 'number'
        ? obj.cosineDistance
        : undefined;
  const meetsThreshold =
    typeof obj.meets_threshold === 'boolean'
      ? obj.meets_threshold
      : typeof obj.meetsThreshold === 'boolean'
        ? obj.meetsThreshold
        : similarityScore >= 0.65;
  return {
    id: asString(obj.id ?? obj.runbook_id, `RB-${String(index + 1).padStart(3, '0')}`),
    title: asString(obj.title ?? obj.name, 'Operational Runbook'),
    service: asString(obj.service ?? obj.service_name, 'production'),
    similarityScore,
    cosineDistance,
    meetsThreshold,
    category: asString(obj.category) || undefined,
    environment: asString(obj.environment) || undefined,
    isSynthetic:
      typeof obj.is_synthetic === 'boolean'
        ? obj.is_synthetic
        : typeof obj.isSynthetic === 'boolean'
          ? obj.isSynthetic
          : undefined,
    section: asString(obj.section, 'Matched Excerpt'),
    excerpt: excerpt || asString(obj.title),
  };
}

function normalizeCommit(raw: unknown): RelatedCommit | null {
  const obj = asRecord(raw);
  const hash = asString(obj.hash ?? obj.commit_hash);
  const message = asString(obj.message);
  if (!hash && !message) return null;
  return {
    hash: hash || 'unknown',
    service: asString(obj.service ?? obj.service_name, 'production'),
    author: asString(obj.author, 'unknown'),
    committedAt: asString(
      obj.committedAt ?? obj.committed_at,
      new Date().toISOString()
    ),
    message: message || 'Recent service change',
    diffSummary: asString(obj.diffSummary ?? obj.diff_summary),
  };
}

export function extractBriefFromPayload(
  payload: Record<string, unknown>,
  fallbackThreadId: string
): RootCauseBrief {
  const snippetsRaw =
    payload.retrieved_runbooks ??
    payload.runbook_snippets ??
    (payload.cited_runbook ? [payload.cited_runbook] : []);
  const snippets = Array.isArray(snippetsRaw)
    ? snippetsRaw
        .map((item, idx) => normalizeRunbookSnippet(item, idx))
        .filter((s): s is RunbookSnippet => s !== null)
    : [];

  const commitsRaw =
    payload.related_commits ??
    (payload.related_commit ? [payload.related_commit] : []);
  const commits = Array.isArray(commitsRaw)
    ? commitsRaw
        .map((item) => normalizeCommit(item))
        .filter((c): c is RelatedCommit => c !== null)
    : [];

  const rawConfidence = asNumber(
    payload.confidence_score ?? payload.confidence,
    0.88
  );
  const normalizedConfidence =
    rawConfidence > 1 ? Math.min(1, rawConfidence / 100) : Math.max(0, rawConfidence);

  const actionType = asString(payload.action_type) || undefined;
  const citationVerified =
    typeof payload.citation_verified === 'boolean'
      ? payload.citation_verified
      : undefined;
  const injectionDetected = Boolean(
    payload.injection_detected || actionType === 'block_injection'
  );
  const rawEvidence = Array.isArray(payload.injection_evidence)
    ? payload.injection_evidence
    : [];
  const injectionEvidence: InjectionEvidenceItem[] = rawEvidence
    .map((item) => {
      const r = asRecord(item);
      const pattern_name = asString(r.pattern_name);
      const matched_excerpt = asString(r.matched_excerpt);
      return pattern_name || matched_excerpt
        ? {
            pattern_name: pattern_name || 'prompt_injection',
            matched_excerpt: matched_excerpt || pattern_name,
          }
        : null;
    })
    .filter((x): x is InjectionEvidenceItem => x !== null);

  const noRelevantRunbooks =
    typeof payload.no_relevant_runbooks === 'boolean'
      ? payload.no_relevant_runbooks
      : typeof payload.noRelevantRunbooks === 'boolean'
        ? payload.noRelevantRunbooks
        : snippets.length > 0
          ? !snippets.some(
              (s) => s.meetsThreshold !== false && s.similarityScore >= 0.65
            )
          : false;

  const citedCandidate =
    snippets.find((s) => s.meetsThreshold !== false && s.similarityScore >= 0.65) ??
    (noRelevantRunbooks ? null : snippets[0] ?? null);

  const extractedRaw = asRecord(payload.extracted_log_evidence);
  const extractedLogEvidence: ExtractedLogEvidence | null =
    Object.keys(extractedRaw).length > 0
      ? {
          serviceName: asString(extractedRaw.service_name) || undefined,
          errorType: asString(extractedRaw.error_type) || undefined,
          stackTraceSummary:
            asString(extractedRaw.stack_trace_summary) || undefined,
          searchQuery: asString(extractedRaw.search_query) || undefined,
          incidentCategory:
            asString(extractedRaw.incident_category) || undefined,
          environment: asString(extractedRaw.environment) || undefined,
        }
      : null;

  const citedRunbookIds = Array.isArray(payload.cited_runbook_ids)
    ? payload.cited_runbook_ids.map((id) => String(id))
    : [];
  const targetService = asString(payload.target_service) || undefined;
  const actionParameters =
    payload.parameters && typeof payload.parameters === 'object'
      ? (payload.parameters as Record<string, unknown>)
      : undefined;

  return {
    headline: asString(
      payload.headline ??
        payload.root_cause_title ??
        payload.root_cause_hypothesis ??
        payload.root_cause,
      'Root cause identified'
    ),
    summary: asString(
      payload.summary ?? payload.root_cause ?? payload.root_cause_hypothesis,
      'Review the retrieved runbook snippets and agent execution payload before authorizing remediation.'
    ),
    affectedModule: asString(
      payload.affected_module ?? payload.affectedModule ?? payload.service_name,
      'production-service'
    ),
    exceptionType: asString(
      payload.exception_type ?? payload.error_type,
      'ProductionException'
    ),
    extractedLogEvidence,
    confidenceScore: normalizedConfidence,
    citationVerified,
    citedRunbookIds,
    actionType,
    targetService,
    actionParameters,
    injectionDetected,
    injectionEvidence,
    secretsRedacted: Boolean(payload.secrets_redacted),
    redactedSecretTypes: Array.isArray(payload.redacted_secret_types)
      ? payload.redacted_secret_types.map((t) => String(t))
      : [],
    citedRunbook: citedCandidate,
    retrievedRunbooks: snippets,
    noRelevantRunbooks,
    relatedCommit: commits[0] ?? null,
    proposedAction: asString(
      payload.proposed_action ?? payload.proposed_fix,
      'Execute proposed remediation plan.'
    ),
    proposedCommand: asString(
      payload.proposed_command ?? payload.command ?? payload.proposed_action,
      '# Review remediation action before executing'
    ),
    riskAssessment: asString(
      payload.risk_assessment,
      'Awaiting operator verification prior to production execution.'
    ).replace(/^Risk:\s*/i, ''),
    checkpointId: asString(
      payload.checkpoint_id ?? payload.thread_id,
      fallbackThreadId
    ),
  };
}

/**
 * Translates a Live API WebSocket frame:
 * `{ node, status, payload, latency_ms, timestamp }`
 * into typed internal reducer events.
 */
export function translateLiveWsFrame(
  incidentId: string,
  frame: LiveWsFrame,
  attemptByNode: Record<string, number> = {},
  threadId = ''
): IncidentWsEvent[] {
  const payload = asRecord(frame.payload);
  const nodeId: AgentNodeId = isAgentNodeId(frame.node)
    ? frame.node
    : 'propose_remediation';
  const timestamp = frame.timestamp || new Date().toISOString();
  const latencyMs = asNumber(frame.latency_ms, 0);

  if (frame.status === 'running') {
    const nextAttempt = (attemptByNode[nodeId] ?? 0) + 1;
    return [
      {
        type: 'node_started',
        incidentId,
        nodeId,
        attempt: nextAttempt,
        timestamp,
      },
    ];
  }

  if (frame.status === 'rejected') {
    const remObj = asRecord(payload.remediation_result ?? payload);
    const actionObj = asRecord(remObj.action ?? payload.action);
    return [
      {
        type: 'incident_rejected',
        incidentId,
        outcome: {
          decision: 'REJECTED',
          decidedAt: timestamp,
          feedback: asString(payload.feedback ?? remObj.feedback),
          actionType:
            asString(actionObj.action_type ?? payload.action_type) || undefined,
          executedCommand:
            asString(actionObj.preview_command ?? payload.preview_command) ||
            undefined,
          resultSummary: asString(
            remObj.summary ?? payload.summary,
            'Rejected by operator — incident escalated to senior on-call.'
          ),
          ticketId: asString(
            remObj.ticket_id ?? payload.ticket_id,
            formatShortIncidentId(incidentId)
          ),
        },
        timestamp,
      },
    ];
  }

  if (frame.status === 'failed') {
    return [
      {
        type: 'node_failed',
        incidentId,
        nodeId,
        latencyMs,
        summary: asString(
          payload.error ?? payload.message ?? payload.summary,
          `Node ${nodeId} failed during execution.`
        ),
        payload,
        timestamp,
      },
    ];
  }

  const snippetsRaw = payload.runbook_snippets ?? payload.retrieved_runbooks;
  const runbookSnippets = Array.isArray(snippetsRaw)
    ? snippetsRaw
        .map((item, idx) => normalizeRunbookSnippet(item, idx))
        .filter((s): s is RunbookSnippet => s !== null)
    : undefined;

  const commitsRaw = payload.related_commits;
  const relatedCommits = Array.isArray(commitsRaw)
    ? commitsRaw
        .map((item) => normalizeCommit(item))
        .filter((c): c is RelatedCommit => c !== null)
    : undefined;

  const triggeredRetry = Boolean(
    payload.triggered_retry ||
      payload.retry_triggered ||
      payload.verdict === 'RETRY_REQUIRED' ||
      payload.next_edge === 'runbook_rag'
  );
  const rewrittenQuery = asString(payload.rewritten_query) || undefined;
  const currentAttempt = Math.max(1, attemptByNode[nodeId] ?? 1);

  const parsedError = asRecord(payload.parsed_error);
  const rcaObj = asRecord(payload.root_cause_analysis);
  const proposedActionObj = asRecord(payload.proposed_action);

  const summary = asString(
    payload.summary ??
      payload.message ??
      payload.critique ??
      payload.root_cause_hypothesis ??
      rcaObj.root_cause ??
      parsedError.stack_trace_summary ??
      proposedActionObj.risk_summary,
    `Completed ${nodeId} in ${latencyMs} ms.`
  );

  if (frame.status === 'waiting_approval') {
    const events: IncidentWsEvent[] = [];
    if (nodeId !== 'execute_remediation') {
      events.push({
        type: 'node_completed',
        incidentId,
        nodeId,
        attempt: currentAttempt,
        latencyMs,
        summary,
        payload,
        runbookSnippets,
        relatedCommits,
        triggeredRetry,
        rewrittenQuery,
        timestamp,
      });
    }
    events.push({
      type: 'hitl_paused',
      incidentId,
      brief: extractBriefFromPayload(payload, threadId || incidentId),
      timestamp,
    });
    return events;
  }

  // status === 'completed'
  if (nodeId === 'execute_remediation') {
    const remObj = asRecord(payload.remediation_result);
    const actionObj = asRecord(payload.action ?? remObj.action);
    const actionType =
      asString(actionObj.action_type ?? payload.action_type ?? remObj.action_type) ||
      undefined;
    const executedCommand =
      asString(
        payload.executed_command ??
          remObj.executed_command ??
          actionObj.preview_command ??
          payload.command
      ) || undefined;
    const outcome: ExecutionOutcome = {
      decision: 'APPROVED',
      decidedAt: timestamp,
      feedback: asString(payload.operator_feedback ?? payload.feedback),
      actionType,
      executedCommand,
      resultSummary: asString(
        payload.result_summary ?? payload.summary ?? remObj.summary ?? payload.message,
        'Remediation executed and incident resolved.'
      ),
      ticketId: asString(
        payload.ticket_id ?? remObj.ticket_id ?? payload.incident_ticket,
        formatShortIncidentId(incidentId)
      ),
    };
    return [
      {
        type: 'incident_resolved',
        incidentId,
        nodeId: 'execute_remediation',
        latencyMs,
        summary,
        payload,
        outcome,
        timestamp,
      },
    ];
  }

  return [
    {
      type: 'node_completed',
      incidentId,
      nodeId,
      attempt: currentAttempt,
      latencyMs,
      summary,
      payload,
      runbookSnippets,
      relatedCommits,
      triggeredRetry,
      rewrittenQuery,
      timestamp,
    },
  ];
}

function normalizeStatus(rawStatus: unknown): IncidentStatus {
  const s = String(rawStatus ?? '').toLowerCase();
  if (s === 'waiting_approval' || s === 'awaiting_approval') {
    return 'waiting_approval';
  }
  if (s === 'resolved' || s === 'completed') {
    return 'resolved';
  }
  if (s === 'escalated') {
    return 'escalated';
  }
  if (s === 'rejected') {
    return 'rejected';
  }
  if (s === 'failed') {
    return 'failed';
  }
  return 'investigating';
}

export function deriveApprovalState(
  incident: IncidentRecord,
  submittingAction: 'approve' | 'reject' | null = null,
  approvalError: string | null = null
): ApprovalLifecycleState | null {
  if (incident.status === 'failed' || approvalError || incident.approvalError) {
    return 'failed';
  }
  if (incident.status === 'resolved') {
    return 'completed';
  }
  if (incident.status === 'rejected' || incident.status === 'escalated') {
    return 'rejected';
  }
  if (incident.status === 'waiting_approval') {
    const execNode = incident.nodes.find((n) => n.id === 'execute_remediation');
    if (submittingAction === 'approve' || execNode?.status === 'running') {
      return 'executing';
    }
    if (submittingAction === 'reject') {
      return 'rejected';
    }
    return 'waiting_approval';
  }
  if (incident.humanDecision === 'APPROVED') {
    return 'approved';
  }
  return null;
}

export function formatApprovalStateLabel(state: ApprovalLifecycleState): string {
  switch (state) {
    case 'waiting_approval':
      return 'Waiting for approval';
    case 'approved':
      return 'Approved';
    case 'rejected':
      return 'Rejected';
    case 'executing':
      return 'Executing';
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
  }
}

function normalizeSeverity(rawSeverity: unknown): Severity {
  return String(rawSeverity ?? '').toUpperCase().includes('2')
    ? 'SEV-2'
    : 'SEV-1';
}

/**
 * Normalizes a FastAPI `GET /api/incidents` item into the UI's `IncidentRecord`.
 * Accepts both snake_case backend schemas and pre-normalized camelCase objects.
 */
export function normalizeBackendIncident(raw: unknown): IncidentRecord {
  const obj = asRecord(raw);
  const id = asString(obj.incident_id ?? obj.id, `INC-${Date.now()}`);
  const threadId = asString(
    obj.thread_id ?? obj.threadId ?? obj.checkpoint_id,
    id
  );
  const serviceName = asString(
    obj.service_name ?? obj.serviceName,
    'production-service'
  );
  const status = normalizeStatus(obj.status);
  const createdAt = asString(
    obj.created_at ?? obj.createdAt,
    new Date().toISOString()
  );
  const resolvedAt =
    asString(obj.resolved_at ?? obj.resolvedAt) || null;

  const rawLogVal = obj.raw_stack_trace ?? obj.rawStackTrace ?? obj.raw_log;
  const rawStackTrace =
    typeof rawLogVal === 'string'
      ? rawLogVal
      : rawLogVal
        ? JSON.stringify(rawLogVal, null, 2)
        : 'No raw stack trace captured.';

  const nodes = Array.isArray(obj.nodes) && obj.nodes.length === 5
    ? (obj.nodes as IncidentRecord['nodes'])
    : createInitialNodes();

  let brief: RootCauseBrief | null = null;
  if (obj.brief && typeof obj.brief === 'object') {
    brief = obj.brief as RootCauseBrief;
  } else if (obj.root_cause || obj.root_cause_hypothesis || obj.proposed_fix) {
    brief = extractBriefFromPayload(obj, threadId);
  }

  let outcome: ExecutionOutcome | null = null;
  if (obj.outcome && typeof obj.outcome === 'object') {
    outcome = obj.outcome as ExecutionOutcome;
  } else if (status === 'resolved' || status === 'escalated' || status === 'rejected') {
    const rem = asRecord(obj.remediation_result);
    const remAction = asRecord(rem.action);
    outcome = {
      decision: status === 'resolved' ? 'APPROVED' : 'REJECTED',
      decidedAt: resolvedAt ?? createdAt,
      feedback: asString(obj.feedback ?? rem.feedback),
      actionType:
        asString(
          remAction.action_type ??
            rem.action_type ??
            obj.action_type ??
            brief?.actionType
        ) || undefined,
      executedCommand:
        asString(
          rem.executed_command ??
            rem.command ??
            remAction.preview_command ??
            obj.preview_command ??
            obj.proposed_command ??
            brief?.proposedCommand
        ) || undefined,
      resultSummary: asString(
        rem.result_summary ?? rem.summary ?? obj.resolution_summary,
        status === 'resolved'
          ? 'Remediation executed and incident resolved.'
          : status === 'escalated'
            ? 'Incident escalated to on-call / SecOps.'
            : 'Remediation rejected and escalated.'
      ),
      ticketId: asString(
        rem.ticket_id ?? obj.ticket_id,
        formatShortIncidentId(id)
      ),
    };
  }

  const presetId = asString(obj.preset_id);
  const rawTitle = asString(obj.title);
  const isGenericTitle =
    !rawTitle || rawTitle === `${serviceName} Incident`;
  const derivedTitle = !isGenericTitle
    ? rawTitle
    : PRESET_TITLES[presetId] ??
      (brief?.headline && brief.headline !== 'Root cause identified'
        ? brief.headline
        : `${serviceName} Triage`);

  let record: IncidentRecord = {
    id,
    threadId,
    scenarioId: 'live',
    title: derivedTitle,
    serviceName,
    environment: asString(obj.environment, 'production'),
    severity: normalizeSeverity(obj.severity),
    status,
    createdAt,
    resolvedAt,
    rawStackTrace,
    nodes,
    brief,
    humanDecision:
      status === 'resolved'
        ? 'APPROVED'
        : status === 'escalated' || status === 'rejected'
          ? 'REJECTED'
          : 'PENDING',
    outcome,
    retryCount: asNumber(obj.retry_count ?? obj.retryCount, 0),
  };

  // Replay backend audit_logs or agent_events array if supplied
  const historicalEvents = Array.isArray(obj.audit_logs)
    ? obj.audit_logs
    : Array.isArray(obj.agent_events)
      ? obj.agent_events
      : null;

  if (historicalEvents) {
    const attempts: Record<string, number> = {};
    const sawRunning: Record<string, boolean> = {};
    for (const rawEv of historicalEvents) {
      const evObj = asRecord(rawEv);
      const node = asString(evObj.node ?? evObj.node_name);
      if (!node) continue;
      const rawEvStatus = asString(evObj.status ?? evObj.event_type, 'completed');
      const payloadObj = asRecord(evObj.payload);
      const timestamp = asString(evObj.created_at ?? evObj.timestamp, createdAt);
      const latencyMs = asNumber(evObj.latency_ms, 0);

      if (rawEvStatus === 'running') {
        sawRunning[node] = true;
        attempts[node] = (attempts[node] ?? 0) + 1;
      } else if (!sawRunning[node]) {
        attempts[node] = (attempts[node] ?? 0) + 1;
      } else {
        sawRunning[node] = false;
      }

      if (
        node === 'execute_remediation' &&
        (rawEvStatus === 'rejected' ||
          status === 'rejected' ||
          status === 'escalated')
      ) {
        const rem = asRecord(payloadObj.remediation_result ?? payloadObj);
        const remAction = asRecord(rem.action);
        const preservedStatus = status === 'escalated' ? 'escalated' : 'rejected';
        record = {
          ...record,
          status: preservedStatus,
          humanDecision: 'REJECTED',
          nodes: record.nodes.map((n) =>
            n.id === 'execute_remediation'
              ? {
                  ...n,
                  status: 'rejected',
                  latencyMs,
                  completedAt: timestamp,
                  summary: asString(
                    rem.summary ?? payloadObj.summary,
                    'Execution aborted by human operator. Escalated to on-call engineering tier-2.'
                  ),
                  payload: payloadObj,
                  attempts: [
                    ...n.attempts,
                    {
                      attempt: attempts[node] ?? n.attempts.length + 1,
                      latencyMs,
                      completedAt: timestamp,
                      summary: asString(
                        rem.summary ?? payloadObj.summary,
                        'Remediation rejected and escalated.'
                      ),
                      payload: payloadObj,
                    },
                  ],
                }
              : n
          ),
          outcome: record.outcome ?? {
            decision: 'REJECTED',
            decidedAt: timestamp,
            feedback: asString(rem.feedback ?? payloadObj.feedback),
            actionType:
              asString(remAction.action_type ?? brief?.actionType) || undefined,
            executedCommand:
              asString(remAction.preview_command ?? brief?.proposedCommand) ||
              undefined,
            resultSummary: asString(
              rem.summary ?? payloadObj.summary,
              'Remediation rejected and escalated.'
            ),
            ticketId: asString(rem.ticket_id, formatShortIncidentId(id)),
          },
        };
        continue;
      }

      const frame: LiveWsFrame = {
        node,
        status: (rawEvStatus === 'rejected' ? 'completed' : rawEvStatus) as LiveWsFrame['status'],
        payload: payloadObj,
        latency_ms: latencyMs,
        timestamp,
      };
      const events = translateLiveWsFrame(id, frame, attempts, threadId);
      for (const mapped of events) {
        record = applyIncidentEvent(record, mapped);
      }
      // Preserve authoritative outcome fields (actionType / executedCommand) if backend provided them
      if (node === 'execute_remediation' && outcome) {
        record = {
          ...record,
          outcome: {
            ...outcome,
            ...(record.outcome ?? {}),
            actionType: record.outcome?.actionType ?? outcome.actionType,
            executedCommand:
              record.outcome?.executedCommand ?? outcome.executedCommand,
            ticketId: record.outcome?.ticketId ?? outcome.ticketId,
          },
        };
      }
    }

    if (status === 'waiting_approval') {
      record = {
        ...record,
        nodes: record.nodes.map((n) =>
          n.id === 'execute_remediation' && n.status === 'pending'
            ? {
                ...n,
                status: 'paused',
                summary: 'Paused at approval gate. Awaiting operator sign-off.',
              }
            : n
        ),
      };
    }
  }

  return record;
}

export function hasSelfCorrectionRetry(incident: IncidentRecord): boolean {
  const critic = incident.nodes.find((n) => n.id === 'root_cause_critic');
  return Boolean(critic?.triggeredRetry || incident.retryCount > 0);
}

export function computeTotalLatencyMs(incident: IncidentRecord): number {
  return incident.nodes.reduce((acc, node) => {
    if (node.attempts.length > 0) {
      return (
        acc + node.attempts.reduce((sum, attempt) => sum + attempt.latencyMs, 0)
      );
    }
    return acc + (node.latencyMs ?? 0);
  }, 0);
}

export function filterIncidents(
  incidents: IncidentRecord[],
  filter: QueueFilter
): IncidentRecord[] {
  if (filter === 'active') {
    return incidents.filter(
      (i) => i.status === 'investigating' || i.status === 'waiting_approval'
    );
  }
  if (filter === 'resolved') {
    return incidents.filter(
      (i) =>
        i.status === 'resolved' ||
        i.status === 'escalated' ||
        i.status === 'rejected'
    );
  }
  return incidents;
}

export function formatIncidentStatusLabel(
  status: IncidentRecord['status']
): string {
  switch (status) {
    case 'investigating':
      return 'Investigating';
    case 'waiting_approval':
      return 'Awaiting Approval';
    case 'resolved':
      return 'Resolved';
    case 'escalated':
      return 'Escalated';
    case 'rejected':
      return 'Rejected';
    case 'failed':
      return 'Failed';
  }
}

export function buildPostMortemMarkdown(incident: IncidentRecord): string {
  const totalLatency = computeTotalLatencyMs(incident);
  const confidencePct = incident.brief
    ? `${Math.round(incident.brief.confidenceScore * 100)}%`
    : 'N/A';

  const lines: string[] = [
    `# Incident Post-Mortem: ${formatShortIncidentId(incident.id)}`,
    '',
    `- **Title:** ${incident.title}`,
    `- **Service:** ${incident.serviceName} (${incident.environment})`,
    `- **Severity:** ${incident.severity}`,
    `- **Status:** ${formatIncidentStatusLabel(incident.status)}`,
    `- **Thread ID:** ${incident.threadId}`,
    `- **Created At:** ${incident.createdAt}`,
    `- **Resolved At:** ${incident.resolvedAt ?? 'In Progress'}`,
    `- **Total Agent Latency:** ${totalLatency} ms`,
    `- **Self-Correction Retries:** ${incident.retryCount}`,
    '',
    '## Root Cause Analysis',
    incident.brief
      ? `**${incident.brief.headline}** (Confidence: ${confidencePct})\n\n${incident.brief.summary}`
      : 'Investigation in progress.',
    '',
  ];

  if (incident.brief?.citedRunbook) {
    lines.push(
      '## Cited Runbook',
      `- **${incident.brief.citedRunbook.id} — ${incident.brief.citedRunbook.title}** (${incident.brief.citedRunbook.section})`,
      `> ${incident.brief.citedRunbook.excerpt}`,
      ''
    );
  }

  if (incident.brief?.relatedCommit) {
    lines.push(
      '## Related Commit',
      `- \`#${incident.brief.relatedCommit.hash}\` by ${incident.brief.relatedCommit.author}: ${incident.brief.relatedCommit.message}`,
      `- Diff Summary: ${incident.brief.relatedCommit.diffSummary}`,
      ''
    );
  }

  if (incident.outcome) {
    lines.push(
      '## Human-in-the-Loop Decision & Outcome',
      `- **Decision:** ${incident.outcome.decision}`,
      `- **Ticket ID:** ${incident.outcome.ticketId}`,
      `- **Decided At:** ${incident.outcome.decidedAt}`,
      `- **Operator Feedback:** ${incident.outcome.feedback || 'None'}`,
      `- **Result:** ${incident.outcome.resultSummary}`,
      ''
    );
    if (incident.outcome.executedCommand) {
      lines.push(
        '### Executed Command',
        '```bash',
        incident.outcome.executedCommand,
        '```',
        ''
      );
    }
  }

  lines.push(
    '## Raw Stack Trace',
    '```text',
    incident.rawStackTrace,
    '```',
    ''
  );

  return lines.join('\n');
}
