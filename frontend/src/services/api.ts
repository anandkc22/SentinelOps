import {
  SIMULATION_SCENARIOS,
  createInitialNodes,
} from '@/src/data/mockIncidents';
import {
  createIncidentFromScenario,
  formatShortIncidentId,
  normalizeBackendIncident,
  translateLiveWsFrame,
} from '@/src/lib/incidentReducer';
import type {
  DecisionRequestPayload,
  DecisionResponsePayload,
  IncidentRecord,
  IncidentWsEvent,
  LiveWsFrame,
  SimulationScenarioId,
  TriggerIncidentResponse,
  WsConnectionStatus,
} from '@/src/types/incident';

declare global {
  interface ImportMeta {
    readonly env?: {
      readonly VITE_API_URL?: string;
    };
  }
}

const envViteApiUrl =
  typeof import.meta !== 'undefined' && import.meta.env
    ? import.meta.env.VITE_API_URL
    : undefined;

export const API_BASE = (
  envViteApiUrl ||
  process.env.NEXT_PUBLIC_API_URL ||
  'http://localhost:8000'
).replace(/\/+$/, '');

/**
 * Automatically derives WebSocket base URL from HTTP(S) API base URL:
 * `http://...` -> `ws://...`, `https://...` -> `wss://...`.
 */
export function deriveWsBase(apiBase: string): string {
  const normalized = apiBase.trim().replace(/\/+$/, '');
  if (normalized.startsWith('https://')) {
    return normalized.replace(/^https:\/\//, 'wss://');
  }
  if (normalized.startsWith('http://')) {
    return normalized.replace(/^http:\/\//, 'ws://');
  }
  if (normalized.startsWith('wss://') || normalized.startsWith('ws://')) {
    return normalized;
  }
  return `ws://${normalized}`;
}

export const WS_BASE = deriveWsBase(API_BASE);

export interface ApiNotification {
  variant: 'error' | 'warning' | 'success' | 'info';
  title: string;
  message: string;
  backendUnreachable?: boolean;
}

export interface CopilotClientConfig {
  apiBaseUrl?: string;
  reconnectBaseDelayMs?: number;
  maxReconnectAttempts?: number;
  onEvent?: (event: IncidentWsEvent) => void;
  onStatusChange?: (status: WsConnectionStatus, detail?: string) => void;
  onNotification?: (notification: ApiNotification) => void;
  onSlowRequest?: (isSlow: boolean) => void;
}

interface LiveSocketEntry {
  incidentId: string;
  threadId: string;
  socket: WebSocket | null;
  intentionalClose: boolean;
  reconnectAttempts: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  attemptByNode: Record<string, number>;
  isTerminal: boolean;
}

function isNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    err.name === 'TypeError' ||
    msg.includes('failed to fetch') ||
    msg.includes('network') ||
    msg.includes('econnrefused') ||
    msg.includes('load failed')
  );
}

/**
 * API & WebSocket client for SentinelOps FastAPI backend:
 * - `GET  /api/incidents` -> past incidents list
 * - `POST /api/incidents/trigger` -> `{ preset_id }` or `{ custom_logs, service_name? }` -> `{ incident_id, thread_id, status }`
 * - `WS   /ws/incidents/{incident_id}` -> `{ node, status, payload, latency_ms, timestamp }`
 * - `POST /api/incidents/{incident_id}/decision` -> `{ thread_id, action, feedback? }` -> `{ status, remediation_result }`
 */
export class IncidentCopilotClient {
  private apiBase: string;
  private wsBase: string;
  private reconnectBaseDelayMs: number;
  private maxReconnectAttempts: number;
  private onEvent?: (event: IncidentWsEvent) => void;
  private onStatusChange?: (status: WsConnectionStatus, detail?: string) => void;
  private onNotification?: (notification: ApiNotification) => void;
  private onSlowRequest?: (isSlow: boolean) => void;
  private activeSlowRequests = 0;

  private liveSockets = new Map<string, LiveSocketEntry>();

  constructor(config: CopilotClientConfig = {}) {
    this.apiBase = (config.apiBaseUrl ?? API_BASE).replace(/\/+$/, '');
    this.wsBase = deriveWsBase(this.apiBase);
    this.reconnectBaseDelayMs = config.reconnectBaseDelayMs ?? 1000;
    this.maxReconnectAttempts = config.maxReconnectAttempts ?? 5;
    this.onEvent = config.onEvent;
    this.onStatusChange = config.onStatusChange;
    this.onNotification = config.onNotification;
    this.onSlowRequest = config.onSlowRequest;
  }

  private async fetchWithColdStart(
    input: string,
    init?: RequestInit
  ): Promise<Response> {
    let markedSlow = false;
    const timer = setTimeout(() => {
      markedSlow = true;
      this.activeSlowRequests += 1;
      if (this.activeSlowRequests === 1) {
        this.onSlowRequest?.(true);
      }
    }, 3000);

    try {
      return await fetch(input, init);
    } finally {
      clearTimeout(timer);
      if (markedSlow) {
        this.activeSlowRequests = Math.max(0, this.activeSlowRequests - 1);
        if (this.activeSlowRequests === 0) {
          this.onSlowRequest?.(false);
        }
      }
    }
  }

  public getApiBaseUrl(): string {
    return this.apiBase;
  }

  public getWsBaseUrl(): string {
    return this.wsBase;
  }

  /**
   * `GET /api/incidents` -> populates the sidebar queue on load.
   */
  public async fetchInitialIncidents(): Promise<IncidentRecord[]> {
    this.emitStatus('connecting');
    try {
      const response = await this.fetchWithColdStart(`${this.apiBase}/api/incidents`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} from GET /api/incidents`);
      }

      const rawList = (await response.json()) as unknown;
      const items = Array.isArray(rawList)
        ? rawList.map((item) => normalizeBackendIncident(item))
        : [];

      this.emitStatus('connected');
      return items;
    } catch (err) {
      const unreachable = isNetworkError(err);
      const detail =
        err instanceof Error ? err.message : 'Unable to reach SentinelOps API';
      this.emitStatus('error', 'Backend unreachable');
      this.onNotification?.({
        variant: 'error',
        title: 'Backend Unreachable',
        message: unreachable
          ? 'Could not connect to the SentinelOps API server. Verify the backend service is running.'
          : `Failed to load incidents: ${detail}`,
        backendUnreachable: true,
      });
      return [];
    }
  }

  /**
   * `GET /api/incidents/{incident_id}` -> hydrates full incident detail + AuditLog trace.
   */
  public async fetchIncidentDetail(
    incidentId: string
  ): Promise<IncidentRecord | null> {
    try {
      const response = await this.fetchWithColdStart(
        `${this.apiBase}/api/incidents/${encodeURIComponent(incidentId)}`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
        }
      );

      if (!response.ok) {
        return null;
      }

      const raw = (await response.json()) as unknown;
      return normalizeBackendIncident(raw);
    } catch {
      return null;
    }
  }

  /**
   * `POST /api/incidents/trigger` -> `{ preset_id }` -> `{ incident_id, thread_id, status }`
   */
  public async triggerSimulatedIncident(
    presetId: SimulationScenarioId
  ): Promise<IncidentRecord> {
    const scenario = SIMULATION_SCENARIOS.find((s) => s.id === presetId);
    if (!scenario) {
      throw new Error(`Unknown incident preset: ${presetId}`);
    }

    this.emitStatus('connecting');
    try {
      const response = await this.fetchWithColdStart(`${this.apiBase}/api/incidents/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preset_id: presetId }),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} from POST /api/incidents/trigger`);
      }

      const data = (await response.json()) as TriggerIncidentResponse;
      const incidentId = data.incident_id;
      const threadId = data.thread_id;

      const record = createIncidentFromScenario(
        incidentId,
        scenario,
        new Date().toISOString(),
        threadId
      );

      this.connectLiveWebSocket(incidentId, threadId);
      return record;
    } catch (err) {
      const unreachable = isNetworkError(err);
      const detail =
        err instanceof Error ? err.message : 'Failed to trigger incident';
      this.emitStatus('error', 'Trigger failed');
      this.onNotification?.({
        variant: 'error',
        title: unreachable ? 'Backend Unreachable' : 'Incident Trigger Failed',
        message: unreachable
          ? 'Cannot reach the SentinelOps API server. Start the backend service to trigger incidents.'
          : detail,
        backendUnreachable: unreachable,
      });
      throw err;
    }
  }

  /**
   * `POST /api/incidents/trigger` with `{ custom_logs, service_name? }`
   */
  public async triggerCustomIncident(
    customLogs: string,
    serviceName?: string
  ): Promise<IncidentRecord> {
    const trimmedLogs = customLogs.trim();
    const cleanService = serviceName?.trim() || 'custom-service';

    this.emitStatus('connecting');
    try {
      const response = await this.fetchWithColdStart(`${this.apiBase}/api/incidents/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          custom_logs: trimmedLogs,
          ...(serviceName?.trim() ? { service_name: serviceName.trim() } : {}),
        }),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} from POST /api/incidents/trigger`);
      }

      const data = (await response.json()) as TriggerIncidentResponse;
      const incidentId = data.incident_id;
      const threadId = data.thread_id;

      const record: IncidentRecord = {
        id: incidentId,
        threadId,
        scenarioId: 'live',
        title: `${cleanService} Custom Triage`,
        serviceName: cleanService,
        environment: 'production',
        severity: 'SEV-1',
        status: 'investigating',
        createdAt: new Date().toISOString(),
        resolvedAt: null,
        rawStackTrace: trimmedLogs,
        nodes: createInitialNodes(),
        brief: null,
        humanDecision: 'PENDING',
        outcome: null,
        retryCount: 0,
      };

      this.connectLiveWebSocket(incidentId, threadId);
      return record;
    } catch (err) {
      const unreachable = isNetworkError(err);
      const detail =
        err instanceof Error ? err.message : 'Failed to trigger custom incident';
      this.emitStatus('error', 'Trigger failed');
      this.onNotification?.({
        variant: 'error',
        title: unreachable ? 'Backend Unreachable' : 'Custom Triage Failed',
        message: unreachable
          ? 'Cannot reach the SentinelOps API server. Start the backend service to run triage.'
          : detail,
        backendUnreachable: unreachable,
      });
      throw err;
    }
  }

  /**
   * `POST /api/incidents/{incident_id}/decision`
   * Body: `{ thread_id, action: "approve" | "reject", feedback? }`
   * Response: `{ status, remediation_result }`
   */
  public async submitHumanDecision(
    incidentId: string,
    threadId: string,
    decision: 'APPROVED' | 'REJECTED',
    feedback: string = '',
    editedCommand?: string
  ): Promise<DecisionResponsePayload | null> {
    const action: DecisionRequestPayload['action'] =
      decision === 'APPROVED' ? 'approve' : 'reject';

    const requestBody: DecisionRequestPayload = {
      thread_id: threadId,
      action,
      ...(feedback.trim().length > 0 ? { feedback: feedback.trim() } : {}),
    };

    try {
      const response = await this.fetchWithColdStart(
        `${this.apiBase}/api/incidents/${encodeURIComponent(incidentId)}/decision`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody),
        }
      );

      if (!response.ok) {
        throw new Error(
          `HTTP ${response.status} from POST /api/incidents/${incidentId}/decision`
        );
      }

      const data = (await response.json()) as DecisionResponsePayload;
      const timestamp = new Date().toISOString();
      const result = data.remediation_result ?? {};

      const socketEntry = this.liveSockets.get(incidentId);
      if (socketEntry) {
        socketEntry.isTerminal = true;
      }

      const resultAction =
        result.action && typeof result.action === 'object'
          ? (result.action as Record<string, unknown>)
          : {};
      const actionType =
        typeof resultAction.action_type === 'string'
          ? resultAction.action_type
          : undefined;
      const previewCommand =
        typeof resultAction.preview_command === 'string'
          ? resultAction.preview_command
          : undefined;

      if (action === 'approve') {
        const resultSummary =
          typeof result.summary === 'string'
            ? result.summary
            : typeof result.message === 'string'
              ? result.message
              : `Remediation executed (${data.status}).`;

        this.onEvent?.({
          type: 'incident_resolved',
          incidentId,
          nodeId: 'execute_remediation',
          latencyMs:
            typeof result.latency_ms === 'number' ? result.latency_ms : 0,
          summary: resultSummary,
          payload: result,
          outcome: {
            decision: 'APPROVED',
            decidedAt: timestamp,
            feedback: feedback.trim(),
            actionType,
            executedCommand:
              typeof result.executed_command === 'string'
                ? result.executed_command
                : previewCommand ?? editedCommand,
            resultSummary,
            ticketId:
              typeof result.ticket_id === 'string'
                ? result.ticket_id
                : formatShortIncidentId(incidentId),
          },
          timestamp,
        });
      } else {
        const resultSummary =
          typeof result.summary === 'string'
            ? result.summary
            : typeof result.message === 'string'
              ? result.message
              : 'Remediation rejected and escalated to on-call engineering.';

        this.onEvent?.({
          type: 'incident_rejected',
          incidentId,
          outcome: {
            decision: 'REJECTED',
            decidedAt: timestamp,
            feedback: feedback.trim(),
            actionType,
            executedCommand: previewCommand,
            resultSummary,
            ticketId:
              typeof result.ticket_id === 'string'
                ? result.ticket_id
                : formatShortIncidentId(incidentId),
          },
          timestamp,
        });
      }

      this.emitStatus('connected');
      return data;
    } catch (err) {
      const unreachable = isNetworkError(err);
      const detail =
        err instanceof Error ? err.message : 'Failed to submit decision';
      this.emitStatus('error', 'Decision request failed');
      this.onNotification?.({
        variant: 'error',
        title: unreachable ? 'Backend Unreachable' : 'Decision Submission Failed',
        message: unreachable
          ? 'Could not reach the SentinelOps API server to submit operator decision.'
          : detail,
        backendUnreachable: unreachable,
      });
      throw err;
    }
  }

  /**
   * Explicitly connects (or reattaches) to an incident's WebSocket stream.
   */
  public connectLiveWebSocket(incidentId: string, threadId: string): void {
    const existing = this.liveSockets.get(incidentId);
    if (existing) {
      existing.intentionalClose = true;
      if (existing.reconnectTimer) {
        clearTimeout(existing.reconnectTimer);
      }
      try {
        existing.socket?.close();
      } catch {
        // Ignore teardown close error
      }
      this.liveSockets.delete(incidentId);
    }

    const entry: LiveSocketEntry = {
      incidentId,
      threadId,
      socket: null,
      intentionalClose: false,
      reconnectAttempts: 0,
      reconnectTimer: null,
      attemptByNode: {},
      isTerminal: false,
    };

    this.liveSockets.set(incidentId, entry);
    this.openLiveSocket(entry);
  }

  public disconnectAll(): void {
    for (const entry of this.liveSockets.values()) {
      entry.intentionalClose = true;
      if (entry.reconnectTimer) {
        clearTimeout(entry.reconnectTimer);
        entry.reconnectTimer = null;
      }
      try {
        entry.socket?.close();
      } catch {
        // Ignore close errors during teardown
      }
    }
    this.liveSockets.clear();
  }

  private emitStatus(status: WsConnectionStatus, detail?: string): void {
    this.onStatusChange?.(status, detail);
  }

  private openLiveSocket(entry: LiveSocketEntry): void {
    const wsUrl = `${this.wsBase}/ws/incidents/${encodeURIComponent(entry.incidentId)}`;

    try {
      const socket = new WebSocket(wsUrl);
      entry.socket = socket;

      socket.onopen = () => {
        const hadDropped = entry.reconnectAttempts > 0;
        entry.reconnectAttempts = 0;
        this.emitStatus('streaming');
        if (hadDropped) {
          this.onNotification?.({
            variant: 'success',
            title: 'WebSocket Reconnected',
            message: `Resumed live execution stream for ${entry.incidentId}.`,
          });
        }
      };

      socket.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(String(msg.data)) as LiveWsFrame;
          if (!parsed || typeof parsed.node !== 'string') return;

          if (parsed.status === 'running') {
            entry.attemptByNode[parsed.node] =
              (entry.attemptByNode[parsed.node] ?? 0) + 1;
          }

          const mappedEvents = translateLiveWsFrame(
            entry.incidentId,
            parsed,
            entry.attemptByNode,
            entry.threadId
          );

          for (const event of mappedEvents) {
            this.onEvent?.(event);
            if (event.type === 'hitl_paused') {
              this.emitStatus('connected');
            }
            if (
              event.type === 'incident_resolved' ||
              event.type === 'incident_rejected'
            ) {
              entry.isTerminal = true;
              this.emitStatus('connected');
            }
          }
        } catch {
          // Ignore malformed keepalive frames
        }
      };

      socket.onerror = () => {
        if (entry.reconnectAttempts === 0 && !entry.intentionalClose) {
          this.emitStatus('reconnecting', 'Stream interrupted');
        }
      };

      socket.onclose = () => {
        entry.socket = null;
        if (entry.intentionalClose || entry.isTerminal) {
          if (this.liveSockets.size <= 1) {
            this.emitStatus(entry.isTerminal ? 'connected' : 'disconnected');
          }
          return;
        }

        this.scheduleReconnect(entry);
      };
    } catch (err) {
      const detail =
        err instanceof Error ? err.message : 'Unable to initialize WebSocket';
      this.emitStatus('error', 'WebSocket failed');
      this.onNotification?.({
        variant: 'error',
        title: 'WebSocket Connection Failed',
        message: `Could not open stream: ${detail}`,
        backendUnreachable: true,
      });
    }
  }

  private scheduleReconnect(entry: LiveSocketEntry): void {
    if (entry.reconnectAttempts >= this.maxReconnectAttempts) {
      this.emitStatus('error', 'Reconnect failed');
      this.onNotification?.({
        variant: 'error',
        title: 'Live Stream Disconnected',
        message: `WebSocket for ${entry.incidentId} dropped after ${this.maxReconnectAttempts} reconnect attempts.`,
        backendUnreachable: true,
      });
      return;
    }

    entry.reconnectAttempts += 1;
    const attempt = entry.reconnectAttempts;
    const delayMs = Math.min(
      10000,
      this.reconnectBaseDelayMs * Math.pow(2, attempt - 1)
    );

    this.emitStatus(
      'reconnecting',
      `Retry ${attempt}/${this.maxReconnectAttempts}`
    );

    if (attempt === 1) {
      this.onNotification?.({
        variant: 'warning',
        title: 'WebSocket Dropped',
        message: `Connection to ${entry.incidentId} lost. Attempting automatic reconnect...`,
      });
    }

    entry.reconnectTimer = setTimeout(() => {
      entry.reconnectTimer = null;
      if (entry.intentionalClose || entry.isTerminal) {
        return;
      }
      this.openLiveSocket(entry);
    }, delayMs);
  }
}
