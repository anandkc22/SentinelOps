'use client';

import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Loader2 } from 'lucide-react';
import { ExecutionTrace } from '@/components/ExecutionTrace';
import { IncidentBrief } from '@/components/IncidentBrief';
import { Sidebar } from '@/components/Sidebar';
import { ToastViewport, type ToastItem } from '@/components/ToastViewport';
import { TopBar } from '@/components/TopBar';
import { useAppTheme } from '@/src/context/ThemeContext';
import {
  applyIncidentEvent,
  formatIncidentStatusLabel,
  formatShortIncidentId,
  hasSelfCorrectionRetry,
  type QueueFilter,
} from '@/src/lib/incidentReducer';
import {
  IncidentCopilotClient,
  type ApiNotification,
} from '@/src/services/api';
import type {
  IncidentRecord,
  SimulationScenarioId,
  WsConnectionStatus,
} from '@/src/types/incident';

function formatShortTimestamp(iso: string): string {
  try {
    const date = new Date(iso);
    return date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  } catch {
    return iso;
  }
}

function getStatusDotColor(status: IncidentRecord['status']): string {
  switch (status) {
    case 'resolved':
      return 'bg-[var(--status-ok)]';
    case 'escalated':
      return 'bg-[var(--status-warn)]';
    case 'rejected':
      return 'bg-[var(--status-danger)]';
    case 'waiting_approval':
      return 'bg-[var(--accent)]';
    default:
      return 'bg-[var(--status-warn)]';
  }
}

function FlatIncidentHeader({ incident }: { incident: IncidentRecord }) {
  const statusLabel = formatIncidentStatusLabel(incident.status);
  const retried = hasSelfCorrectionRetry(incident);

  return (
    <div className="shrink-0 border-b border-[var(--border-hairline)] bg-[var(--bg-paper)] px-4 py-4 sm:px-8">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[12px] text-[var(--ink-muted)]">
        <span title={incident.id} className="tabular-nums">
          {formatShortIncidentId(incident.id)}
        </span>
        <span aria-hidden="true" className="text-[var(--border-strong)]">
          ·
        </span>
        <span
          className={`font-medium tabular-nums ${
            incident.severity === 'SEV-1'
              ? 'text-[var(--status-danger)]'
              : 'text-[var(--status-warn)]'
          }`}
        >
          {incident.severity}
        </span>
        <span aria-hidden="true" className="text-[var(--border-strong)]">
          ·
        </span>
        <span className="text-[var(--ink-secondary)]">
          {incident.serviceName}
        </span>
        <span aria-hidden="true" className="text-[var(--border-strong)]">
          ·
        </span>
        <span className="tabular-nums">
          {formatShortTimestamp(incident.createdAt)}
        </span>

        {retried && (
          <>
            <span aria-hidden="true" className="text-[var(--border-strong)]">
              ·
            </span>
            <span className="text-[var(--status-warn)]">
              Retry loop ({incident.retryCount || 1})
            </span>
          </>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-[22px] font-medium leading-[1.2] tracking-[-0.02em] text-[var(--ink-primary)] sm:text-[24px]">
          {incident.title}
        </h1>

        <div className="flex items-center gap-2 font-mono text-[12px] font-medium text-[var(--ink-primary)]">
          <span
            className={`h-2 w-2 rounded-full ${getStatusDotColor(
              incident.status
            )}`}
            aria-hidden="true"
          />
          <span>{statusLabel}</span>
        </div>
      </div>
    </div>
  );
}

export function SentinelOpsDashboard() {
  const {
    theme,
    toggleTheme: handleThemeToggle,
    apiBaseUrl,
  } = useAppTheme();

  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('connecting');
  const [wsStatusDetail, setWsStatusDetail] = useState<string | undefined>(
    undefined
  );
  const [incidents, setIncidents] = useState<IncidentRecord[]>([]);
  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(
    null
  );
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');
  const [isLoadingIncidents, setIsLoadingIncidents] = useState(true);
  const [isTriggering, setIsTriggering] = useState<
    SimulationScenarioId | 'custom' | null
  >(null);
  const [isColdStarting, setIsColdStarting] = useState(false);
  const [customModalOpen, setCustomModalOpen] = useState(false);
  const [customLogsInput, setCustomLogsInput] = useState('');
  const [customServiceInput, setCustomServiceInput] = useState('');
  const [submittingByIncident, setSubmittingByIncident] = useState<
    Record<string, 'approve' | 'reject'>
  >({});
  const [approvalErrorByIncident, setApprovalErrorByIncident] = useState<
    Record<string, string>
  >({});
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const clientRef = useRef<IncidentCopilotClient | null>(null);
  const initialApiBaseRef = useRef(apiBaseUrl);
  const hydratedIdsRef = useRef<Set<string>>(new Set());
  const inFlightDecisionsRef = useRef<Set<string>>(new Set());
  const toastTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  );

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback(
    (notification: ApiNotification) => {
      const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => {
        const filtered = prev.filter(
          (item) =>
            !(
              item.title === notification.title &&
              item.message === notification.message
            )
        );
        return [...filtered.slice(-2), { ...notification, id }];
      });

      const durationMs = notification.backendUnreachable ? 12000 : 6000;
      const timer = setTimeout(() => {
        dismissToast(id);
      }, durationMs);
      toastTimersRef.current.set(id, timer);
    },
    [dismissToast]
  );

  const hydrateIncidentDetail = useCallback(async (incidentId: string) => {
    const client = clientRef.current;
    if (!client || hydratedIdsRef.current.has(incidentId)) return;

    const detail = await client.fetchIncidentDetail(incidentId);
    if (!detail) return;

    hydratedIdsRef.current.add(incidentId);
    setIncidents((prev) =>
      prev.map((inc) => {
        if (inc.id !== incidentId) return inc;
        const hasLiveNodes = inc.nodes.some((n) => n.status !== 'pending');
        const detailHasNodes = detail.nodes.some((n) => n.status !== 'pending');
        if (hasLiveNodes && !detailHasNodes) {
          return inc;
        }
        return detail;
      })
    );
  }, []);

  const handleSelectIncident = useCallback(
    (id: string) => {
      setSelectedIncidentId(id);
      void hydrateIncidentDetail(id);
    },
    [hydrateIncidentDetail]
  );

  const loadIncidentsFromClient = useCallback(
    async (client: IncidentCopilotClient) => {
      setIsLoadingIncidents(true);
      try {
        const fetched = await client.fetchInitialIncidents();
        hydratedIdsRef.current.clear();
        setIncidents(fetched);
        const firstId = fetched[0]?.id ?? null;
        setSelectedIncidentId(firstId);

        if (firstId && fetched[0]?.status !== 'investigating') {
          void hydrateIncidentDetail(firstId);
        }

        const active = fetched.find(
          (inc) =>
            inc.status === 'investigating' ||
            inc.status === 'waiting_approval'
        );
        if (active) {
          client.connectLiveWebSocket(active.id, active.threadId);
        }
      } finally {
        setIsLoadingIncidents(false);
      }
    },
    [hydrateIncidentDetail]
  );

  useEffect(() => {
    const timersMap = toastTimersRef.current;
    const client = new IncidentCopilotClient({
      apiBaseUrl: initialApiBaseRef.current,
      onEvent: (event) => {
        setIncidents((prev) =>
          prev.map((inc) =>
            inc.id === event.incidentId ? applyIncidentEvent(inc, event) : inc
          )
        );
        if (
          event.type === 'incident_resolved' ||
          event.type === 'incident_rejected'
        ) {
          inFlightDecisionsRef.current.delete(event.incidentId);
          setSubmittingByIncident((prev) => {
            if (!(event.incidentId in prev)) return prev;
            const next = { ...prev };
            delete next[event.incidentId];
            return next;
          });
          setApprovalErrorByIncident((prev) => {
            if (!(event.incidentId in prev)) return prev;
            const next = { ...prev };
            delete next[event.incidentId];
            return next;
          });
        }
      },
      onStatusChange: (status, detail) => {
        setWsStatus(status);
        setWsStatusDetail(detail);
      },
      onNotification: (notification) => {
        pushToast(notification);
        if (notification.variant === 'error') {
          setIsTriggering(null);
        }
      },
      onSlowRequest: (isSlow) => {
        setIsColdStarting(isSlow);
      },
    });

    clientRef.current = client;
    void loadIncidentsFromClient(client);

    return () => {
      client.disconnectAll();
      clientRef.current = null;
      for (const timer of timersMap.values()) {
        clearTimeout(timer);
      }
      timersMap.clear();
    };
  }, [pushToast, loadIncidentsFromClient]);

  useEffect(() => {
    if (!customModalOpen && !mobileSidebarOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setCustomModalOpen(false);
        setMobileSidebarOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [customModalOpen, mobileSidebarOpen]);

  const handleTriggerScenario = useCallback(
    async (scenarioId: SimulationScenarioId) => {
      const client = clientRef.current;
      if (!client) return;

      setIsTriggering(scenarioId);

      try {
        const created = await client.triggerSimulatedIncident(scenarioId);
        hydratedIdsRef.current.add(created.id);
        setIncidents((prev) => [created, ...prev]);
        setSelectedIncidentId(created.id);
        setQueueFilter('all');
        setMobileSidebarOpen(false);
      } catch {
        // Toast notification already emitted by client
      } finally {
        setIsTriggering(null);
      }
    },
    []
  );

  const handleTriggerCustomLogs = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const client = clientRef.current;
      if (!client || !customLogsInput.trim()) return;

      setIsTriggering('custom');
      try {
        const created = await client.triggerCustomIncident(
          customLogsInput,
          customServiceInput
        );
        hydratedIdsRef.current.add(created.id);
        setIncidents((prev) => [created, ...prev]);
        setSelectedIncidentId(created.id);
        setQueueFilter('all');
        setMobileSidebarOpen(false);
        setCustomModalOpen(false);
        setCustomLogsInput('');
        setCustomServiceInput('');
      } catch {
        // Toast notification already emitted by client
      } finally {
        setIsTriggering(null);
      }
    },
    [customLogsInput, customServiceInput]
  );

  const handleApprove = useCallback(
    async (
      incidentId: string,
      threadId: string,
      feedback: string,
      editedCommand?: string
    ) => {
      const client = clientRef.current;
      if (!client || inFlightDecisionsRef.current.has(incidentId)) return;

      inFlightDecisionsRef.current.add(incidentId);
      setApprovalErrorByIncident((prev) => {
        if (!(incidentId in prev)) return prev;
        const next = { ...prev };
        delete next[incidentId];
        return next;
      });
      setSubmittingByIncident((prev) => ({ ...prev, [incidentId]: 'approve' }));
      try {
        await client.submitHumanDecision(
          incidentId,
          threadId,
          'APPROVED',
          feedback,
          editedCommand
        );
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Approval request failed';
        setApprovalErrorByIncident((prev) => ({ ...prev, [incidentId]: message }));
      } finally {
        inFlightDecisionsRef.current.delete(incidentId);
        setSubmittingByIncident((prev) => {
          if (!(incidentId in prev)) return prev;
          const next = { ...prev };
          delete next[incidentId];
          return next;
        });
      }
    },
    []
  );

  const handleReject = useCallback(
    async (incidentId: string, threadId: string, feedback: string) => {
      const client = clientRef.current;
      if (!client || inFlightDecisionsRef.current.has(incidentId)) return;

      inFlightDecisionsRef.current.add(incidentId);
      setApprovalErrorByIncident((prev) => {
        if (!(incidentId in prev)) return prev;
        const next = { ...prev };
        delete next[incidentId];
        return next;
      });
      setSubmittingByIncident((prev) => ({ ...prev, [incidentId]: 'reject' }));
      try {
        await client.submitHumanDecision(
          incidentId,
          threadId,
          'REJECTED',
          feedback
        );
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Rejection request failed';
        setApprovalErrorByIncident((prev) => ({ ...prev, [incidentId]: message }));
      } finally {
        inFlightDecisionsRef.current.delete(incidentId);
        setSubmittingByIncident((prev) => {
          if (!(incidentId in prev)) return prev;
          const next = { ...prev };
          delete next[incidentId];
          return next;
        });
      }
    },
    []
  );

  const selectedIncident =
    incidents.find((inc) => inc.id === selectedIncidentId) ??
    incidents[0] ??
    null;

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-page)] text-[var(--ink-primary)] lg:h-screen lg:overflow-hidden">
      <TopBar
        theme={theme}
        onThemeToggle={handleThemeToggle}
        showConsoleControls={true}
        wsStatus={wsStatus}
        wsStatusDetail={wsStatusDetail}
        isTriggering={isTriggering}
        onTriggerScenario={handleTriggerScenario}
        onOpenCustomLogModal={() => setCustomModalOpen(true)}
        onToggleMobileSidebar={() => setMobileSidebarOpen((prev) => !prev)}
        mobileSidebarOpen={mobileSidebarOpen}
      />

      {isColdStarting && (
        <div
          role="status"
          aria-live="polite"
          data-testid="cold-start-banner"
          className="flex items-center justify-center gap-2 border-b border-[var(--status-warn)]/30 bg-[var(--status-warn-soft)] px-4 py-2 font-mono text-[12px] text-[var(--status-warn)]"
        >
          <Loader2
            className="h-4 w-4 animate-spin"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span>Waking up API server (cold start)</span>
        </div>
      )}

      {/* Full-Viewport Editorial Workspace */}
      <div className="relative flex min-h-0 flex-1">
        {/* Desktop Persistent Left Sidebar (264px) */}
        <div className="hidden w-[264px] shrink-0 lg:block">
          <Sidebar
            incidents={incidents}
            selectedIncidentId={selectedIncident?.id ?? null}
            queueFilter={queueFilter}
            isLoadingIncidents={isLoadingIncidents}
            onSelectIncident={handleSelectIncident}
            onQueueFilterChange={setQueueFilter}
          />
        </div>

        {/* Mobile Drawer Left Sidebar */}
        <AnimatePresence>
          {mobileSidebarOpen && (
            <div className="fixed inset-0 z-50 flex lg:hidden">
              <motion.div
                initial={{ opacity: 0, x: -24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                className="h-full w-[280px] max-w-[85vw] shadow-[0_16px_40px_rgba(18,19,22,0.18)]"
              >
                <Sidebar
                  incidents={incidents}
                  selectedIncidentId={selectedIncident?.id ?? null}
                  queueFilter={queueFilter}
                  isLoadingIncidents={isLoadingIncidents}
                  onSelectIncident={(id) => {
                    handleSelectIncident(id);
                    setMobileSidebarOpen(false);
                  }}
                  onQueueFilterChange={setQueueFilter}
                />
              </motion.div>
              <motion.button
                type="button"
                aria-label="Close sidebar overlay"
                onClick={() => setMobileSidebarOpen(false)}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                className="flex-1 bg-[var(--ink-primary)]/30"
              />
            </div>
          )}
        </AnimatePresence>

        {/* Main Asymmetric Workspace (5/12 Trace + 7/12 Brief) */}
        <main
          id="main-content"
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          {isLoadingIncidents ? (
            <div
              className="flex flex-1 flex-col items-center justify-center bg-[var(--bg-paper)] px-6 py-16 text-center"
              data-testid="workspace-loading-state"
            >
              <Loader2
                className="h-5 w-5 animate-spin text-[var(--accent)]"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <h2 className="mt-4 text-[16px] font-medium text-[var(--ink-primary)]">
                Connecting to SentinelOps
              </h2>
              <p className="mt-1.5 text-[13px] text-[var(--ink-muted)]">
                Loading recent incidents and execution traces
              </p>
            </div>
          ) : !selectedIncident ? (
            <div className="flex flex-1 flex-col items-center justify-center bg-[var(--bg-paper)] px-6 py-16 text-center">
              <h2 className="text-[20px] font-medium tracking-[-0.015em] text-[var(--ink-primary)]">
                {wsStatus === 'error'
                  ? 'SentinelOps backend unreachable'
                  : 'No incidents recorded yet'}
              </h2>
              <p className="mt-2 max-w-md text-[14px] leading-[1.6] text-[var(--ink-secondary)]">
                {wsStatus === 'error'
                  ? 'Unable to reach the SentinelOps API server. Verify the backend service is running, or trigger a standalone simulation.'
                  : 'Use Simulate incident in the top bar to trigger a production preset or paste a custom stack trace.'}
              </p>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => handleTriggerScenario('db_pool')}
                  className="inline-flex h-10 items-center rounded-[8px] bg-[var(--ink-primary)] px-4 text-[13px] font-medium text-[var(--bg-paper)] transition-opacity hover:opacity-90"
                >
                  Simulate DB pool exhaustion
                </button>
                <button
                  type="button"
                  onClick={() => setCustomModalOpen(true)}
                  className="inline-flex h-10 items-center rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-page)] px-4 text-[13px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-recess)]"
                >
                  Paste custom stack trace
                </button>
              </div>
            </div>
          ) : (
            <>
              <FlatIncidentHeader incident={selectedIncident} />

              <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[var(--border-hairline)] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
                {/* Center Pane: Execution Trace */}
                <div className="min-h-0 overflow-y-auto lg:col-span-5">
                  <ExecutionTrace incident={selectedIncident} />
                </div>

                {/* Right Pane: Incident Brief + Sticky Approval Bar */}
                <div className="flex min-h-0 flex-col lg:col-span-7">
                  <IncidentBrief
                    key={selectedIncident.id}
                    incident={selectedIncident}
                    submittingAction={
                      submittingByIncident[selectedIncident.id] ?? null
                    }
                    approvalError={
                      approvalErrorByIncident[selectedIncident.id] ?? null
                    }
                    onApprove={handleApprove}
                    onReject={handleReject}
                  />
                </div>
              </div>
            </>
          )}
        </main>
      </div>

      <AnimatePresence>
        {customModalOpen && (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="custom-log-modal-title"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--ink-primary)]/35 p-4 backdrop-blur-[2px]"
          >
            <motion.form
              onSubmit={handleTriggerCustomLogs}
              initial={{ opacity: 0, y: 8, scale: 0.985 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.985 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="w-full max-w-lg rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] p-6 text-[var(--ink-primary)] shadow-[0_16px_40px_rgba(18,19,22,0.14)] dark:shadow-[0_16px_40px_rgba(0,0,0,0.5)]"
            >
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-4">
              <h2
                id="custom-log-modal-title"
                className="text-[18px] font-medium tracking-[-0.015em] text-[var(--ink-primary)]"
              >
                Paste custom stack trace
              </h2>
              <button
                type="button"
                onClick={() => setCustomModalOpen(false)}
                className="rounded-[6px] border border-[var(--border-hairline)] px-2 py-1 font-mono text-[11px] text-[var(--ink-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
              >
                Esc
              </button>
            </div>

            <div className="mt-5 space-y-4">
              <div>
                <label
                  htmlFor="custom-service-name"
                  className="block text-[13px] font-medium text-[var(--ink-secondary)]"
                >
                  Service name (optional)
                </label>
                <input
                  id="custom-service-name"
                  type="text"
                  value={customServiceInput}
                  onChange={(e) => setCustomServiceInput(e.target.value)}
                  placeholder="checkout-api"
                  className="mt-1.5 w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-code)] px-3 py-2 font-mono text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="custom-stack-trace"
                  className="block text-[13px] font-medium text-[var(--ink-secondary)]"
                >
                  Raw stack trace or production logs
                </label>
                <textarea
                  id="custom-stack-trace"
                  required
                  rows={8}
                  value={customLogsInput}
                  onChange={(e) => setCustomLogsInput(e.target.value)}
                  placeholder="Paste exception stack trace or error logs"
                  className="mt-1.5 w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-code)] p-3 font-mono text-[12px] leading-[1.55] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </div>

            <div className="mt-6 flex items-center justify-end gap-3 border-t border-[var(--border-hairline)] pt-4">
              <button
                type="button"
                onClick={() => setCustomModalOpen(false)}
                className="inline-flex h-10 items-center rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-page)] px-4 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isTriggering === 'custom' || !customLogsInput.trim()}
                className="inline-flex h-10 items-center gap-2 rounded-[8px] bg-[var(--ink-primary)] px-4 text-[13px] font-medium text-[var(--bg-paper)] transition-[transform,opacity] duration-150 ease-[var(--ease-editorial)] hover:opacity-90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isTriggering === 'custom' && (
                  <Loader2
                    className="h-4 w-4 animate-spin"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                )}
                Run triage
              </button>
            </div>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>

      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
