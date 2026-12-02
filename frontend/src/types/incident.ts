export type Severity = 'SEV-1' | 'SEV-2';

export type IncidentStatus =
  | 'investigating'
  | 'waiting_approval'
  | 'resolved'
  | 'escalated'
  | 'rejected'
  | 'failed';

export type ApprovalLifecycleState =
  | 'waiting_approval'
  | 'approved'
  | 'rejected'
  | 'executing'
  | 'completed'
  | 'failed';

export type SimulationScenarioId =
  | 'db_pool'
  | 'auth_npe'
  | 'redis_timeout'
  | 'log_injection';

export type AgentNodeId =
  | 'log_parser'
  | 'runbook_rag'
  | 'root_cause_critic'
  | 'propose_remediation'
  | 'execute_remediation';

export type NodeExecutionStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'paused'
  | 'retrying'
  | 'skipped'
  | 'rejected'
  | 'failed';

export type HumanDecision = 'PENDING' | 'APPROVED' | 'REJECTED';

export type ConnectionMode = 'mock' | 'live';

export type WsConnectionStatus =
  | 'connected'
  | 'streaming'
  | 'connecting'
  | 'reconnecting'
  | 'disconnected'
  | 'error';

export interface LiveWsFrame {
  node: string;
  status: 'running' | 'completed' | 'waiting_approval' | 'rejected' | 'failed';
  payload: Record<string, unknown>;
  latency_ms: number;
  timestamp: string;
}

export interface TriggerIncidentResponse {
  incident_id: string;
  thread_id: string;
  status: string;
}

export interface DecisionRequestPayload {
  thread_id: string;
  action: 'approve' | 'reject';
  feedback?: string;
}

export interface DecisionResponsePayload {
  status: string;
  remediation_result: Record<string, unknown>;
}

export interface RunbookSnippet {
  id: string;
  title: string;
  service: string;
  similarityScore: number;
  cosineDistance?: number;
  meetsThreshold?: boolean;
  category?: string;
  environment?: string;
  isSynthetic?: boolean;
  section: string;
  excerpt: string;
}

export interface RelatedCommit {
  hash: string;
  service: string;
  author: string;
  committedAt: string;
  message: string;
  diffSummary: string;
}

export interface NodeAttemptRecord {
  attempt: number;
  latencyMs: number;
  completedAt: string;
  summary: string;
  payload: Record<string, unknown>;
  runbookSnippets?: RunbookSnippet[];
  relatedCommits?: RelatedCommit[];
  triggeredRetry?: boolean;
  rewrittenQuery?: string;
}

export interface AgentNodeState {
  id: AgentNodeId;
  label: string;
  description: string;
  status: NodeExecutionStatus;
  latencyMs: number | null;
  startedAt: string | null;
  completedAt: string | null;
  summary: string | null;
  payload: Record<string, unknown> | null;
  runbookSnippets: RunbookSnippet[];
  relatedCommits: RelatedCommit[];
  retryCount: number;
  triggeredRetry: boolean;
  attempts: NodeAttemptRecord[];
}

export interface InjectionEvidenceItem {
  pattern_name: string;
  matched_excerpt: string;
}

export interface ExtractedLogEvidence {
  serviceName?: string;
  errorType?: string;
  stackTraceSummary?: string;
  searchQuery?: string;
  incidentCategory?: string;
  environment?: string;
}

export interface RootCauseBrief {
  headline: string;
  summary: string;
  affectedModule: string;
  exceptionType: string;
  extractedLogEvidence?: ExtractedLogEvidence | null;
  confidenceScore: number; // heuristic 0.0 to 1.0 (not calibrated probability)
  citationVerified?: boolean;
  citedRunbookIds?: string[];
  actionType?: string;
  targetService?: string;
  actionParameters?: Record<string, unknown>;
  injectionDetected?: boolean;
  injectionEvidence?: InjectionEvidenceItem[];
  secretsRedacted?: boolean;
  redactedSecretTypes?: string[];
  citedRunbook: RunbookSnippet | null;
  retrievedRunbooks?: RunbookSnippet[];
  noRelevantRunbooks?: boolean;
  relatedCommit: RelatedCommit | null;
  proposedAction: string;
  proposedCommand: string;
  riskAssessment: string;
  checkpointId: string;
}

export interface ExecutionOutcome {
  decision: 'APPROVED' | 'REJECTED';
  decidedAt: string;
  feedback: string;
  actionType?: string;
  executedCommand?: string;
  resultSummary: string;
  ticketId: string;
}

export interface IncidentRecord {
  id: string;
  threadId: string;
  scenarioId: SimulationScenarioId | 'seeded' | 'live';
  title: string;
  serviceName: string;
  environment: string;
  severity: Severity;
  status: IncidentStatus;
  createdAt: string;
  resolvedAt: string | null;
  rawStackTrace: string;
  nodes: AgentNodeState[];
  brief: RootCauseBrief | null;
  humanDecision: HumanDecision;
  approvalError?: string | null;
  outcome: ExecutionOutcome | null;
  retryCount: number;
}

export interface ScenarioDefinition {
  id: SimulationScenarioId;
  label: string;
  shortTitle: string;
  serviceName: string;
  severity: Severity;
  environment: string;
  rawStackTrace: string;
}

export type IncidentWsEvent =
  | {
      type: 'node_started';
      incidentId: string;
      nodeId: AgentNodeId;
      attempt: number;
      timestamp: string;
    }
  | {
      type: 'node_completed';
      incidentId: string;
      nodeId: AgentNodeId;
      attempt: number;
      latencyMs: number;
      summary: string;
      payload: Record<string, unknown>;
      runbookSnippets?: RunbookSnippet[];
      relatedCommits?: RelatedCommit[];
      triggeredRetry?: boolean;
      rewrittenQuery?: string;
      briefPatch?: Partial<RootCauseBrief>;
      timestamp: string;
    }
  | {
      type: 'node_failed';
      incidentId: string;
      nodeId: AgentNodeId;
      latencyMs: number;
      summary: string;
      payload: Record<string, unknown>;
      timestamp: string;
    }
  | {
      type: 'hitl_paused';
      incidentId: string;
      brief: RootCauseBrief;
      timestamp: string;
    }
  | {
      type: 'incident_resolved';
      incidentId: string;
      nodeId: 'execute_remediation';
      latencyMs: number;
      summary: string;
      payload: Record<string, unknown>;
      outcome: ExecutionOutcome;
      timestamp: string;
    }
  | {
      type: 'incident_rejected';
      incidentId: string;
      outcome: ExecutionOutcome;
      timestamp: string;
    };
