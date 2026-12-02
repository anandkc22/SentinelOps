'use client';

import React, { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Check,
  ChevronRight,
  Copy,
  Loader2,
  RotateCcw,
} from 'lucide-react';
import { NODE_DEFINITIONS } from '@/src/data/mockIncidents';
import { computeTotalLatencyMs } from '@/src/lib/incidentReducer';
import type {
  AgentNodeId,
  AgentNodeState,
  IncidentRecord,
} from '@/src/types/incident';

interface ExecutionTraceProps {
  incident: IncidentRecord;
}

const EDITORIAL_EASE = [0.22, 1, 0.36, 1] as const;
const NODE_STAGGER_MS = [0, 40, 75, 105, 130] as const;

function StepStatusIndicator({ status }: { status: AgentNodeState['status'] }) {
  if (status === 'running' || status === 'retrying') {
    return (
      <Loader2
        className="h-4 w-4 animate-spin text-[var(--accent)]"
        strokeWidth={1.5}
        aria-hidden="true"
      />
    );
  }
  if (status === 'completed') {
    return (
      <span
        className="h-2 w-2 rounded-full bg-[var(--status-ok)]"
        aria-hidden="true"
      />
    );
  }
  if (status === 'paused') {
    return (
      <span
        className="h-2 w-2 rounded-full bg-[var(--accent)]"
        aria-hidden="true"
      />
    );
  }
  if (status === 'rejected' || status === 'failed') {
    return (
      <span
        className="h-2 w-2 rounded-full bg-[var(--status-danger)]"
        aria-hidden="true"
      />
    );
  }
  return (
    <span
      className="h-2 w-2 rounded-full bg-[var(--border-strong)]"
      aria-hidden="true"
    />
  );
}

function getNodeStatusText(status: AgentNodeState['status']): string {
  switch (status) {
    case 'running':
      return 'Running';
    case 'retrying':
      return 'Retrying';
    case 'completed':
      return 'Completed';
    case 'paused':
      return 'Awaiting approval';
    case 'rejected':
      return 'Aborted';
    case 'failed':
      return 'Failed';
    case 'skipped':
      return 'Skipped';
    default:
      return 'Pending';
  }
}

export function ExecutionTrace({ incident }: ExecutionTraceProps) {
  const [expandedNodes, setExpandedNodes] = useState<
    Partial<Record<AgentNodeId, boolean>>
  >({});
  const [showRawLog, setShowRawLog] = useState(false);
  const [copiedNodeId, setCopiedNodeId] = useState<string | null>(null);

  const totalLatencyMs = computeTotalLatencyMs(incident);

  const toggleNode = (nodeId: AgentNodeId) => {
    setExpandedNodes((prev) => ({
      ...prev,
      [nodeId]: !prev[nodeId],
    }));
  };

  const handleCopyJson = async (
    nodeId: AgentNodeId,
    payload: Record<string, unknown>
  ) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopiedNodeId(nodeId);
      setTimeout(() => {
        setCopiedNodeId((current) => (current === nodeId ? null : current));
      }, 1500);
    } catch {
      // Clipboard API may be unavailable
    }
  };

  return (
    <section
      aria-labelledby="trace-heading"
      className="flex flex-col bg-[var(--bg-page)]"
    >
      {/* Pane Header */}
      <div className="flex items-center justify-between gap-4 border-b border-[var(--border-hairline)] px-4 py-4 sm:px-6">
        <div className="flex items-center gap-3">
          <h2
            id="trace-heading"
            className="text-[14px] font-medium text-[var(--ink-primary)]"
          >
            Execution trace
          </h2>
          <span aria-hidden="true" className="text-[var(--border-strong)]">
            ·
          </span>
          <span className="font-mono text-[12px] text-[var(--ink-muted)] tabular-nums">
            {totalLatencyMs > 0 ? `${totalLatencyMs} ms` : '0 ms'}
          </span>
        </div>

        <button
          type="button"
          onClick={() => setShowRawLog((prev) => !prev)}
          aria-expanded={showRawLog}
          className="rounded-[6px] px-2 py-1 text-[13px] font-medium whitespace-nowrap text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-recess)] hover:text-[var(--ink-primary)]"
        >
          {showRawLog ? 'Hide stack trace' : 'View stack trace'}
        </button>
      </div>

      {/* Collapsible Stack Trace */}
      <AnimatePresence initial={false}>
        {showRawLog && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.18, ease: EDITORIAL_EASE }}
            className="border-b border-[var(--border-hairline)] bg-[var(--bg-code)] px-6 py-4"
          >
            <div className="mb-2 flex items-center justify-between text-[12px] text-[var(--ink-muted)]">
              <span className="font-medium text-[var(--ink-secondary)]">
                Incoming stack trace
              </span>
              <span className="font-mono">
                {incident.serviceName} · {incident.environment}
              </span>
            </div>
            <pre className="overflow-x-auto rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] p-3.5 font-mono text-[12px] leading-[1.55] text-[var(--ink-primary)]">
              {incident.rawStackTrace}
            </pre>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Vertical Checkpoint Spine */}
      <div className="px-4 py-6 sm:px-6" data-testid="execution-trace-timeline">
        <ol key={incident.id} className="relative">
          {incident.nodes.map((node, index) => {
            const isExpanded = Boolean(expandedNodes[node.id]);
            const isLast = index === incident.nodes.length - 1;
            const displayLabel = NODE_DEFINITIONS[node.id]?.label ?? node.label;
            const statusText = getNodeStatusText(node.status);
            const hasDetails =
              node.payload !== null ||
              node.runbookSnippets.length > 0 ||
              node.relatedCommits.length > 0 ||
              node.attempts.length > 0;
            const delayMs =
              NODE_STAGGER_MS[Math.min(index, NODE_STAGGER_MS.length - 1)];

            const spineColor =
              node.status === 'completed'
                ? 'bg-[var(--status-ok)]/40'
                : node.status === 'running' ||
                    node.status === 'retrying' ||
                    node.status === 'paused'
                  ? 'bg-[var(--accent)]/45'
                  : 'bg-[var(--border-hairline)]';

            return (
              <li
                key={node.id}
                style={
                  {
                    '--delay': `${delayMs}ms`,
                    '--dur': '220ms',
                    '--rise': '4px',
                  } as React.CSSProperties
                }
                className={`choreo-item relative pl-7 ${isLast ? '' : 'pb-6'}`}
                data-testid={`trace-node-${node.id}`}
              >
                {!isLast && (
                  <span
                    aria-hidden="true"
                    className={`absolute top-5 bottom-0 left-[7px] w-px ${spineColor}`}
                  />
                )}

                <span className="absolute top-1.5 left-0 flex h-4 w-4 items-center justify-center bg-[var(--bg-page)]">
                  <StepStatusIndicator status={node.status} />
                </span>

                <button
                  type="button"
                  onClick={() => toggleNode(node.id)}
                  aria-expanded={isExpanded}
                  aria-label={`Inspect ${displayLabel} (${statusText})`}
                  className="group -mx-2 flex w-[calc(100%+1rem)] items-start justify-between gap-4 rounded-[8px] px-2.5 py-1.5 text-left transition-[transform,background-color,color] duration-150 ease-[var(--ease-editorial)] hover:bg-[var(--bg-recess)]/70 active:scale-[0.99]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span
                        className={`text-[14px] font-medium ${
                          node.status === 'pending'
                            ? 'text-[var(--ink-muted)]'
                            : 'text-[var(--ink-primary)]'
                        }`}
                      >
                        {displayLabel}
                      </span>

                      <span
                        className={`text-[12px] font-medium ${
                          node.status === 'failed' || node.status === 'rejected'
                            ? 'text-[var(--status-danger)]'
                            : node.status === 'paused'
                              ? 'text-[var(--accent)]'
                              : node.status === 'running' ||
                                  node.status === 'retrying'
                                ? 'text-[var(--status-warn)]'
                                : 'text-[var(--ink-muted)]'
                        }`}
                      >
                        {statusText}
                      </span>

                      {node.id === 'log_parser' &&
                        Boolean(node.payload?.injection_detected) && (
                          <span
                            data-testid="trace-injection-badge"
                            className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--status-danger)]"
                          >
                            Injection blocked
                          </span>
                        )}

                      {node.id === 'log_parser' &&
                        Boolean(node.payload?.secrets_redacted) && (
                          <span
                            data-testid="trace-secrets-redacted-badge"
                            className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--status-warn)]/35 bg-[var(--status-warn-soft)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--status-warn)]"
                          >
                            Secrets redacted
                          </span>
                        )}

                      {node.id === 'root_cause_critic' &&
                        node.triggeredRetry && (
                          <span
                            data-testid="self-correction-retry-badge"
                            className="inline-flex items-center gap-1 whitespace-nowrap text-[12px] font-medium text-[var(--status-warn)]"
                          >
                            <span
                              aria-hidden="true"
                              className="text-[var(--border-strong)]"
                            >
                              ·
                            </span>
                            <RotateCcw
                              className="h-4 w-4 shrink-0"
                              strokeWidth={1.5}
                              aria-hidden="true"
                            />
                            Self-Correction Retry
                          </span>
                        )}

                      {node.id === 'runbook_rag' &&
                        node.attempts.length > 1 && (
                          <span className="font-mono text-[12px] text-[var(--ink-muted)] tabular-nums">
                            · {node.attempts.length} passes
                          </span>
                        )}
                    </div>

                    <p
                      className={`mt-1 text-[13px] leading-[1.55] ${
                        node.status === 'pending'
                          ? 'text-[var(--ink-muted)]'
                          : 'text-[var(--ink-secondary)]'
                      }`}
                    >
                      {node.summary ?? node.description}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-2 pt-0.5">
                    <span className="whitespace-nowrap font-mono text-[12px] text-[var(--ink-muted)] tabular-nums">
                      {node.latencyMs !== null ? `${node.latencyMs} ms` : '—'}
                    </span>
                    <ChevronRight
                      className={`h-4 w-4 transition-transform duration-150 ease-[var(--ease-editorial)] ${
                        isExpanded
                          ? 'rotate-90 text-[var(--ink-secondary)]'
                          : 'text-[var(--ink-muted)] group-hover:text-[var(--ink-primary)]'
                      }`}
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  </div>
                </button>

                <AnimatePresence initial={false}>
                  {isExpanded && (
                    <motion.div
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={{ duration: 0.18, ease: EDITORIAL_EASE }}
                      className="mt-3 space-y-5 border-t border-[var(--border-hairline)] pt-4"
                    >
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[12px] text-[var(--ink-muted)]">
                        <span>
                          node:{' '}
                          <span className="text-[var(--ink-primary)]">
                            {node.id}
                          </span>
                        </span>
                        {node.latencyMs !== null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              latency:{' '}
                              <span className="text-[var(--ink-primary)]">
                                {node.latencyMs} ms
                              </span>
                            </span>
                          </>
                        )}
                        {node.attempts.length > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              passes:{' '}
                              <span className="text-[var(--ink-primary)]">
                                {node.attempts.length}
                              </span>
                            </span>
                          </>
                        )}
                      </div>

                      {!hasDetails ? (
                        <p className="text-[13px] text-[var(--ink-muted)]">
                          No execution payload recorded yet for this step.
                        </p>
                      ) : (
                        <>
                          {node.id === 'log_parser' &&
                            node.payload?.parsed_error != null &&
                            typeof node.payload.parsed_error === 'object' && (
                              <div className="space-y-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] p-3 text-[12px]">
                                <div className="font-medium text-[var(--ink-muted)]">
                                  Extracted log fields
                                </div>
                                <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] text-[var(--ink-secondary)]">
                                  {Boolean(
                                    (node.payload.parsed_error as Record<string, unknown>)
                                      .service_name
                                  ) && (
                                    <span>
                                      service:{' '}
                                      {String(
                                        (node.payload.parsed_error as Record<string, unknown>)
                                          .service_name
                                      )}
                                    </span>
                                  )}
                                  {Boolean(
                                    (node.payload.parsed_error as Record<string, unknown>)
                                      .error_type
                                  ) && (
                                    <span>
                                      error:{' '}
                                      {String(
                                        (node.payload.parsed_error as Record<string, unknown>)
                                          .error_type
                                      )}
                                    </span>
                                  )}
                                  {Boolean(
                                    (node.payload.parsed_error as Record<string, unknown>)
                                      .search_query
                                  ) && (
                                    <span>
                                      query: &ldquo;
                                      {String(
                                        (node.payload.parsed_error as Record<string, unknown>)
                                          .search_query
                                      )}
                                      &rdquo;
                                    </span>
                                  )}
                                </div>
                              </div>
                            )}

                          {node.attempts.length > 1 && (
                            <div className="space-y-3">
                              <div className="text-[12px] font-medium text-[var(--ink-muted)]">
                                Execution passes
                              </div>
                              <div className="space-y-3 divide-y divide-[var(--border-hairline)]">
                                {node.attempts.map((attempt) => (
                                  <div
                                    key={attempt.attempt}
                                    className="pt-3 text-[13px] first:pt-0"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="font-mono text-[12px] text-[var(--ink-primary)] tabular-nums">
                                        Pass {attempt.attempt}
                                        {attempt.triggeredRetry
                                          ? ' · Looped back to runbook_rag'
                                          : ''}
                                      </span>
                                      <span className="font-mono text-[12px] text-[var(--ink-muted)] tabular-nums">
                                        {attempt.latencyMs} ms
                                      </span>
                                    </div>
                                    <p className="mt-1 leading-[1.55] text-[var(--ink-secondary)]">
                                      {attempt.summary}
                                    </p>
                                    {attempt.rewrittenQuery && (
                                      <p className="mt-1.5 font-mono text-[12px] leading-[1.5] text-[var(--status-warn)]">
                                        Rewritten query: &ldquo;
                                        {attempt.rewrittenQuery}&rdquo;
                                      </p>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {node.runbookSnippets.length > 0 && (
                            <div className="space-y-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-[12px] font-medium text-[var(--ink-muted)]">
                                  Retrieved runbook passages
                                </span>
                                {node.id === 'runbook_rag' &&
                                  node.runbookSnippets.every(
                                    (s) =>
                                      s.meetsThreshold === false ||
                                      s.similarityScore < 0.65
                                  ) && (
                                    <span className="font-mono text-[11px] text-[var(--status-warn)]">
                                      No candidate met 65% threshold
                                    </span>
                                  )}
                              </div>
                              <div className="space-y-3 divide-y divide-[var(--border-hairline)]">
                                {node.runbookSnippets.map((snippet) => {
                                  const isRelevant =
                                    snippet.meetsThreshold !== false &&
                                    snippet.similarityScore >= 0.65;
                                  return (
                                    <div
                                      key={snippet.id}
                                      className="pt-3 text-[13px] first:pt-0"
                                    >
                                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                                        <span className="font-medium text-[var(--ink-primary)]">
                                          {snippet.title}
                                        </span>
                                        <span
                                          className={`font-mono text-[12px] tabular-nums ${
                                            isRelevant
                                              ? 'text-[var(--status-ok)]'
                                              : 'text-[var(--status-warn)]'
                                          }`}
                                        >
                                          {snippet.id} ·{' '}
                                          {(
                                            snippet.similarityScore * 100
                                          ).toFixed(0)}
                                          % match
                                        </span>
                                      </div>
                                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[var(--ink-muted)]">
                                        <span>{snippet.service}</span>
                                        {snippet.category && (
                                          <>
                                            <span aria-hidden="true">·</span>
                                            <span>{snippet.category}</span>
                                          </>
                                        )}
                                        {snippet.environment && (
                                          <>
                                            <span aria-hidden="true">·</span>
                                            <span>{snippet.environment}</span>
                                          </>
                                        )}
                                        <span aria-hidden="true">·</span>
                                        <span>{snippet.section}</span>
                                      </div>
                                      <p className="mt-1.5 whitespace-pre-line leading-[1.55] text-[var(--ink-secondary)]">
                                        {snippet.excerpt}
                                      </p>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {node.relatedCommits.length > 0 && (
                            <div className="space-y-2.5">
                              <div className="text-[12px] font-medium text-[var(--ink-muted)]">
                                Correlated commits
                              </div>
                              {node.relatedCommits.map((commit) => (
                                <div key={commit.hash} className="text-[13px]">
                                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                                    <span className="font-medium text-[var(--ink-primary)]">
                                      <span className="font-mono text-[var(--accent)]">
                                        #{commit.hash}
                                      </span>{' '}
                                      {commit.message}
                                    </span>
                                    <span className="font-mono text-[12px] text-[var(--ink-muted)]">
                                      {commit.author}
                                    </span>
                                  </div>
                                  {commit.diffSummary && (
                                    <p className="mt-1 font-mono text-[12px] leading-[1.5] text-[var(--ink-secondary)]">
                                      {commit.diffSummary}
                                    </p>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}

                          {node.payload && (
                            <div className="space-y-2">
                              <div className="flex items-center justify-between">
                                <span className="text-[12px] font-medium text-[var(--ink-muted)]">
                                  Raw JSON payload
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopyJson(node.id, node.payload!)
                                  }
                                  className="inline-flex items-center gap-1.5 rounded-[6px] px-2 py-1 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-recess)] hover:text-[var(--ink-primary)]"
                                >
                                  {copiedNodeId === node.id ? (
                                    <>
                                      <Check
                                        className="h-4 w-4 text-[var(--status-ok)]"
                                        strokeWidth={1.5}
                                        aria-hidden="true"
                                      />
                                      Copied
                                    </>
                                  ) : (
                                    <>
                                      <Copy
                                        className="h-4 w-4"
                                        strokeWidth={1.5}
                                        aria-hidden="true"
                                      />
                                      Copy JSON
                                    </>
                                  )}
                                </button>
                              </div>
                              <pre className="max-h-64 overflow-auto rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-code)] p-3.5 font-mono text-[12px] leading-[1.55] text-[var(--ink-primary)]">
                                {JSON.stringify(node.payload, null, 2)}
                              </pre>
                            </div>
                          )}
                        </>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
