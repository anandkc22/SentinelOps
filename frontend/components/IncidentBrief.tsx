'use client';

import React, { useState } from 'react';
import { Check, Copy, Download, Loader2, ShieldAlert } from 'lucide-react';
import { NODE_DEFINITIONS } from '@/src/data/mockIncidents';
import {
  buildPostMortemMarkdown,
  deriveApprovalState,
  formatApprovalStateLabel,
  formatShortIncidentId,
} from '@/src/lib/incidentReducer';
import type {
  IncidentRecord,
  InjectionEvidenceItem,
} from '@/src/types/incident';

interface IncidentBriefProps {
  incident: IncidentRecord;
  submittingAction: 'approve' | 'reject' | null;
  approvalError?: string | null;
  onApprove: (
    incidentId: string,
    threadId: string,
    feedback: string,
    editedCommand?: string
  ) => void;
  onReject: (incidentId: string, threadId: string, feedback: string) => void;
}

function getConfidenceBarColor(score: number): string {
  if (score >= 0.85) return 'bg-[var(--status-ok)]';
  if (score >= 0.7) return 'bg-[var(--accent)]';
  return 'bg-[var(--status-danger)]';
}

function getConfidenceTextColor(score: number): string {
  if (score >= 0.85) return 'text-[var(--status-ok)]';
  if (score >= 0.7) return 'text-[var(--accent)]';
  return 'text-[var(--status-danger)]';
}

function renderInlineCode(text: string): React.ReactNode {
  const segments = text.split(/(`[^`]+`)/g);
  return segments.map((segment, index) => {
    if (
      segment.startsWith('`') &&
      segment.endsWith('`') &&
      segment.length > 2
    ) {
      return (
        <code
          key={index}
          className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-code)] px-1.5 py-0.5 font-mono text-[12px] text-[var(--ink-primary)]"
        >
          {segment.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={index}>{segment}</React.Fragment>;
  });
}

export function IncidentBrief({
  incident,
  submittingAction,
  approvalError = null,
  onApprove,
  onReject,
}: IncidentBriefProps) {
  const isSubmittingDecision = submittingAction !== null;
  const approvalState = deriveApprovalState(
    incident,
    submittingAction,
    approvalError
  );
  const [feedback, setFeedback] = useState('');
  const [editingCommand, setEditingCommand] = useState(false);
  const [customCommand, setCustomCommand] = useState<string | null>(null);
  const [copiedPostMortem, setCopiedPostMortem] = useState(false);

  const effectiveCommand =
    customCommand ?? incident.brief?.proposedCommand ?? '';

  const handleDownloadPostMortem = () => {
    const markdown = buildPostMortemMarkdown(incident);
    const blob = new Blob([markdown], {
      type: 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${incident.id.toLowerCase()}-post-mortem.md`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleCopyPostMortem = async () => {
    try {
      await navigator.clipboard.writeText(buildPostMortemMarkdown(incident));
      setCopiedPostMortem(true);
      setTimeout(() => setCopiedPostMortem(false), 1600);
    } catch {
      // Clipboard fallback
    }
  };

  const activeRunningNode = incident.nodes.find(
    (n) => n.status === 'running' || n.status === 'retrying'
  );

  const confidencePercent = incident.brief
    ? Math.round(incident.brief.confidenceScore * 100)
    : 0;

  const isInjectionBlocked = Boolean(
    incident.brief?.injectionDetected ||
      incident.brief?.actionType === 'block_injection'
  );

  const injectionEvidence: InjectionEvidenceItem[] = (() => {
    if (
      incident.brief?.injectionEvidence &&
      incident.brief.injectionEvidence.length > 0
    ) {
      return incident.brief.injectionEvidence;
    }
    const parserPayload = incident.nodes.find((n) => n.id === 'log_parser')
      ?.payload as { injection_evidence?: unknown } | null | undefined;
    if (Array.isArray(parserPayload?.injection_evidence)) {
      return parserPayload.injection_evidence
        .map((item) => {
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>;
            return {
              pattern_name:
                typeof rec.pattern_name === 'string'
                  ? rec.pattern_name
                  : 'prompt_injection',
              matched_excerpt:
                typeof rec.matched_excerpt === 'string'
                  ? rec.matched_excerpt
                  : '',
            };
          }
          return null;
        })
        .filter((x): x is InjectionEvidenceItem => x !== null);
    }
    return [];
  })();

  const citationStatus =
    incident.brief?.citationVerified === true
      ? 'verified'
      : incident.brief?.citationVerified === false
        ? 'unverified'
        : incident.brief?.citedRunbook
          ? 'verified'
          : 'unverified';

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-paper)]">
      {/* Pane Header */}
      <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--border-hairline)] px-4 py-4 sm:px-8">
        <h2
          id="brief-heading"
          className="text-[14px] font-medium text-[var(--ink-primary)]"
        >
          Incident brief
        </h2>
        {incident.brief && (
          <span className="font-mono text-[12px] text-[var(--ink-muted)] tabular-nums">
            {incident.brief.checkpointId}
          </span>
        )}
      </div>

      {/* Scrollable Editorial Brief Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8">
        {!incident.brief ? (
          incident.status === 'failed' ? (
            <div
              role="alert"
              data-testid="brief-failed-state"
              className="rounded-[10px] border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] p-4"
            >
              <div className="text-[14px] font-semibold text-[var(--status-danger)]">
                Investigation pipeline failed
              </div>
              <p className="mt-1.5 text-[13px] leading-[1.55] text-[var(--ink-primary)]">
                {incident.approvalError ||
                  'An unexpected error occurred during automated triage. Inspect the execution trace for details.'}
              </p>
            </div>
          ) : (
            <div className="space-y-5" data-testid="brief-loading-state">
            <div className="flex items-center gap-2.5 text-[13px] text-[var(--accent)]">
              <Loader2
                className="h-4 w-4 shrink-0 animate-spin"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>
                {activeRunningNode
                  ? `${NODE_DEFINITIONS[activeRunningNode.id]?.label ?? activeRunningNode.label} in progress`
                  : 'Initializing triage pipeline'}
              </span>
            </div>

            <div className="space-y-3">
              <div className="h-5 w-3/4 rounded-[6px] bg-[var(--bg-recess)]" />
              <div className="h-3.5 w-full rounded-[6px] bg-[var(--bg-recess)]" />
              <div className="h-3.5 w-5/6 rounded-[6px] bg-[var(--bg-recess)]" />
            </div>

            <div className="border-t border-[var(--border-hairline)] pt-5">
              <div className="mb-2 flex justify-between text-[12px] text-[var(--ink-muted)]">
                <span>Verification confidence</span>
                <span className="font-mono tabular-nums">Evaluating</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-[4px] bg-[var(--bg-recess)]">
                <div className="h-full w-1/3 bg-[var(--accent)]/60" />
              </div>
            </div>
          </div>
          )
        ) : (
          <div className="max-w-[68ch] space-y-7">
            {/* Secret Redaction Notice */}
            {incident.brief.secretsRedacted && (
              <div
                role="status"
                data-testid="secrets-redacted-banner"
                className="rounded-[8px] border border-[var(--status-warn)]/35 bg-[var(--status-warn-soft)] px-3.5 py-2 text-[12px] text-[var(--ink-primary)]"
              >
                <span className="font-medium text-[var(--status-warn)]">
                  Sensitive credentials redacted:
                </span>{' '}
                {(incident.brief.redactedSecretTypes ?? []).length > 0
                  ? (incident.brief.redactedSecretTypes ?? []).join(', ')
                  : 'API keys / tokens'}{' '}
                masked before LLM analysis and audit logging.
              </div>
            )}

            {/* Prompt Injection Alert Banner */}
            {isInjectionBlocked && (
              <div
                role="alert"
                data-testid="injection-alert-banner"
                className="rounded-[10px] border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] p-4"
              >
                <div className="flex items-start gap-3">
                  <ShieldAlert
                    className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-danger)]"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="text-[13px] font-semibold text-[var(--status-danger)]">
                      Prompt injection detected and blocked
                    </div>
                    <p className="text-[13px] leading-[1.55] text-[var(--ink-primary)]">
                      Untrusted directives in the raw log payload were stripped
                      by the LogJack guardrail. Automated execution is disabled;
                      escalate to SecOps.
                    </p>
                    {injectionEvidence.length > 0 && (
                      <div className="mt-2 space-y-1.5 border-t border-[var(--status-danger)]/20 pt-2.5">
                        {injectionEvidence.map((item, idx) => (
                          <div
                            key={`${item.pattern_name}-${idx}`}
                            className="font-mono text-[12px] text-[var(--ink-primary)]"
                          >
                            <span className="font-medium text-[var(--status-danger)]">
                              [{item.pattern_name}]
                            </span>{' '}
                            {item.matched_excerpt && (
                              <code className="break-all rounded-[4px] bg-[var(--bg-paper)] px-1.5 py-0.5 text-[11px]">
                                {item.matched_excerpt}
                              </code>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Layer 1: Extracted Log Evidence */}
            {incident.brief.extractedLogEvidence && (
              <section
                aria-labelledby="extracted-evidence-heading"
                data-testid="extracted-log-evidence"
                className="space-y-2 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-page)]/50 p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    id="extracted-evidence-heading"
                    className="text-[12px] font-medium text-[var(--ink-muted)]"
                  >
                    Extracted log evidence
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[var(--ink-muted)]">
                    {incident.brief.extractedLogEvidence.incidentCategory && (
                      <span>
                        {incident.brief.extractedLogEvidence.incidentCategory}
                      </span>
                    )}
                    {incident.brief.extractedLogEvidence.environment && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          {incident.brief.extractedLogEvidence.environment}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {incident.brief.extractedLogEvidence.stackTraceSummary && (
                  <p className="text-[13px] leading-[1.55] text-[var(--ink-secondary)]">
                    {incident.brief.extractedLogEvidence.stackTraceSummary}
                  </p>
                )}

                {incident.brief.extractedLogEvidence.searchQuery && (
                  <div className="font-mono text-[11px] text-[var(--ink-muted)]">
                    <span className="text-[var(--ink-secondary)]">
                      Retrieval query:
                    </span>{' '}
                    &ldquo;{incident.brief.extractedLogEvidence.searchQuery}
                    &rdquo;
                  </div>
                )}
              </section>
            )}

            {/* Layer 3 & 4: Model-Generated Assessment & Critic Validation */}
            <section
              aria-labelledby="root-cause-heading"
              style={
                {
                  '--delay': '0ms',
                  '--dur': '240ms',
                  '--rise': '6px',
                } as React.CSSProperties
              }
              className="choreo-item space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-[var(--ink-muted)]">
                  Model-generated assessment
                </span>
                <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                  {citationStatus === 'verified'
                    ? 'Critic: citation verified'
                    : 'Critic: ungrounded / abstained'}
                  {incident.brief.citedRunbookIds &&
                  incident.brief.citedRunbookIds.length > 0
                    ? ` (${incident.brief.citedRunbookIds.join(', ')})`
                    : ''}
                </span>
              </div>

              <h3
                id="root-cause-heading"
                className="text-[18px] font-medium leading-[1.3] tracking-[-0.015em] text-[var(--ink-primary)]"
              >
                {incident.brief.headline}
              </h3>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px] text-[var(--ink-muted)]">
                <span className="text-[var(--ink-secondary)]">
                  {incident.brief.exceptionType}
                </span>
                <span aria-hidden="true">·</span>
                <span>{incident.brief.affectedModule}</span>
              </div>

              <p className="text-[14px] leading-[1.65] text-[var(--ink-secondary)]">
                {renderInlineCode(incident.brief.summary)}
              </p>

              {/* Heuristic Confidence Gauge (explicitly not a calibrated probability) */}
              <div className="pt-2" data-testid="confidence-score-bar">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <span className="text-[var(--ink-secondary)]">
                    Critic confidence score{' '}
                    <span className="text-[11px] text-[var(--ink-muted)]">
                      (heuristic, not calibrated probability)
                    </span>
                  </span>
                  <span
                    className={`font-mono font-medium tabular-nums ${getConfidenceTextColor(
                      incident.brief.confidenceScore
                    )}`}
                  >
                    {incident.brief.confidenceScore.toFixed(2)} ({confidencePercent}%)
                    <span className="ml-1.5 font-normal text-[var(--ink-muted)]">
                      · gate ≥ 0.70
                    </span>
                  </span>
                </div>
                <div className="relative pt-0.5 pb-5">
                  <div
                    role="progressbar"
                    aria-label="Root cause confidence score"
                    aria-valuenow={confidencePercent}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="relative h-2 w-full overflow-hidden rounded-[4px] bg-[var(--bg-recess)]"
                  >
                    <div
                      className={`h-full w-full origin-left transition-transform duration-300 ease-[var(--ease-editorial)] ${getConfidenceBarColor(
                        incident.brief.confidenceScore
                      )}`}
                      style={{
                        transform: `scaleX(${Math.max(0, Math.min(1, confidencePercent / 100))})`,
                      }}
                    />
                  </div>
                  <div
                    className="absolute top-0 left-[70%] flex -translate-x-1/2 flex-col items-center"
                    aria-hidden="true"
                  >
                    <span className="h-3.5 w-[2px] bg-[var(--ink-primary)]" />
                    <span className="mt-0.5 font-mono text-[11px] whitespace-nowrap text-[var(--ink-muted)] tabular-nums">
                      70% gate
                    </span>
                  </div>
                </div>
              </div>
            </section>

            {/* Retrieved Runbooks & Relevance */}
            {(() => {
              const retrievedRunbooks =
                incident.brief.retrievedRunbooks &&
                incident.brief.retrievedRunbooks.length > 0
                  ? incident.brief.retrievedRunbooks
                  : incident.brief.citedRunbook
                    ? [incident.brief.citedRunbook]
                    : [];
              const hasRelevantRunbook = retrievedRunbooks.some(
                (rb) => rb.meetsThreshold !== false && rb.similarityScore >= 0.65
              );
              const showNoRelevantNotice = Boolean(
                !isInjectionBlocked &&
                  (incident.brief.noRelevantRunbooks ||
                    (retrievedRunbooks.length > 0 && !hasRelevantRunbook))
              );

              if (!showNoRelevantNotice && retrievedRunbooks.length === 0) {
                return null;
              }

              return (
                <section
                  style={
                    {
                      '--delay': '50ms',
                      '--dur': '240ms',
                      '--rise': '5px',
                    } as React.CSSProperties
                  }
                  className="choreo-item space-y-3 border-t border-[var(--border-hairline)] pt-6"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-[12px] font-medium text-[var(--ink-muted)]">
                      Retrieved documentation ({retrievedRunbooks.length})
                    </span>
                    <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                      Cosine similarity gate ≥ 0.65 (not correctness probability)
                    </span>
                  </div>

                  {showNoRelevantNotice && (
                    <div
                      role="status"
                      data-testid="no-relevant-runbooks-banner"
                      className="rounded-[8px] border border-[var(--status-warn)]/40 bg-[var(--status-warn-soft)] px-3.5 py-2.5 text-[13px] leading-[1.55] text-[var(--ink-primary)]"
                    >
                      <span className="font-medium text-[var(--status-warn)]">
                        No sufficiently relevant documentation found.
                      </span>{' '}
                      All retrieved candidates scored below the 65% cosine
                      similarity threshold; automated remediation is withheld for
                      human review.
                    </div>
                  )}

                  <div className="space-y-3">
                    {retrievedRunbooks.map((rb) => {
                      const isRelevant =
                        rb.meetsThreshold !== false && rb.similarityScore >= 0.65;
                      const simPct = Math.round(rb.similarityScore * 100);
                      return (
                        <div
                          key={rb.id}
                          data-testid={`retrieved-runbook-${rb.id}`}
                          className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-page)]/60 p-3.5"
                        >
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                              {rb.title}
                            </div>
                            <span
                              className={`font-mono text-[12px] tabular-nums ${
                                isRelevant
                                  ? 'text-[var(--status-ok)]'
                                  : 'text-[var(--status-warn)]'
                              }`}
                            >
                              {rb.id} · {simPct}% similarity
                              {typeof rb.cosineDistance === 'number'
                                ? ` (d=${rb.cosineDistance.toFixed(3)})`
                                : ''}
                            </span>
                          </div>

                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[var(--ink-muted)]">
                            <span>{rb.service}</span>
                            {rb.category && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{rb.category}</span>
                              </>
                            )}
                            {rb.environment && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{rb.environment}</span>
                              </>
                            )}
                            {rb.isSynthetic && (
                              <span className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recess)] px-1.5 py-0.2 text-[10px]">
                                synthetic
                              </span>
                            )}
                            <span
                              className={`ml-auto rounded-[4px] px-1.5 py-0.2 text-[10px] font-medium ${
                                isRelevant
                                  ? 'bg-[var(--status-ok-soft)] text-[var(--status-ok)]'
                                  : 'bg-[var(--status-warn-soft)] text-[var(--status-warn)]'
                              }`}
                            >
                              {isRelevant ? 'Relevant' : 'Below 65% gate'}
                            </span>
                          </div>

                          <div className="mt-2 text-[12px] font-medium text-[var(--ink-muted)]">
                            Supporting passage · {rb.section}
                          </div>
                          <p className="mt-1 whitespace-pre-line text-[13px] leading-[1.6] text-[var(--ink-secondary)]">
                            {rb.excerpt}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })()}

            {/* Correlated Commit */}
            {incident.brief.relatedCommit && (
              <section className="space-y-2 border-t border-[var(--border-hairline)] pt-6">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-[12px] font-medium text-[var(--ink-muted)]">
                    Correlated commit
                  </span>
                  <span className="font-mono text-[12px] text-[var(--accent)]">
                    #{incident.brief.relatedCommit.hash}
                  </span>
                </div>

                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-[14px] font-medium text-[var(--ink-primary)]">
                    {incident.brief.relatedCommit.message}
                  </span>
                  <span className="font-mono text-[12px] text-[var(--ink-muted)]">
                    {incident.brief.relatedCommit.author}
                  </span>
                </div>

                {incident.brief.relatedCommit.diffSummary && (
                  <p className="pt-0.5 font-mono text-[12px] leading-[1.55] text-[var(--ink-secondary)]">
                    {incident.brief.relatedCommit.diffSummary}
                  </p>
                )}
              </section>
            )}

            {/* Proposed Remediation Details */}
            {incident.status === 'waiting_approval' && (
              <section
                style={
                  {
                    '--delay': '85ms',
                    '--dur': '240ms',
                    '--rise': '5px',
                  } as React.CSSProperties
                }
                className="choreo-item space-y-3 border-t border-[var(--border-hairline)] pt-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12px] font-medium text-[var(--ink-muted)]">
                      Proposed remediation
                    </span>
                    {incident.brief.actionType && (
                      <span
                        data-testid="action-type-tag"
                        className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-recess)] px-2 py-0.5 font-mono text-[12px] font-medium text-[var(--ink-primary)]"
                      >
                        {incident.brief.actionType}
                      </span>
                    )}
                    <span
                      data-testid="citation-verified-tag"
                      className={`rounded-[6px] border px-2 py-0.5 font-mono text-[12px] font-medium ${
                        citationStatus === 'verified'
                          ? 'border-[var(--status-ok)]/35 bg-[var(--status-ok-soft)] text-[var(--status-ok)]'
                          : 'border-[var(--status-warn)]/35 bg-[var(--status-warn-soft)] text-[var(--status-warn)]'
                      }`}
                    >
                      {citationStatus === 'verified'
                        ? 'Citation verified'
                        : 'Unverified'}
                    </span>
                  </div>
                  {!isInjectionBlocked && (
                    <button
                      type="button"
                      onClick={() => setEditingCommand((prev) => !prev)}
                      className="rounded-[6px] px-2 py-1 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-recess)] hover:text-[var(--ink-primary)]"
                    >
                      {editingCommand ? 'Done' : 'Edit command'}
                    </button>
                  )}
                </div>

                <p className="text-[14px] leading-[1.6] text-[var(--ink-secondary)]">
                  {renderInlineCode(incident.brief.proposedAction)}
                </p>

                {(incident.brief.targetService ||
                  (incident.brief.actionParameters &&
                    Object.keys(incident.brief.actionParameters).length > 0)) && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-page)] px-3 py-2 font-mono text-[12px] text-[var(--ink-secondary)]">
                    {incident.brief.targetService && (
                      <span>
                        <span className="text-[var(--ink-muted)]">target:</span>{' '}
                        {incident.brief.targetService}
                      </span>
                    )}
                    {incident.brief.actionParameters &&
                      Object.entries(incident.brief.actionParameters).map(
                        ([k, v]) => (
                          <span key={k}>
                            <span className="text-[var(--ink-muted)]">{k}:</span>{' '}
                            {Array.isArray(v) ? v.join(', ') : String(v)}
                          </span>
                        )
                      )}
                  </div>
                )}

                {editingCommand ? (
                  <textarea
                    aria-label="Edit remediation command"
                    rows={3}
                    value={effectiveCommand}
                    onChange={(e) => setCustomCommand(e.target.value)}
                    className="w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-code)] p-3.5 font-mono text-[12px] leading-[1.55] text-[var(--ink-primary)] focus:border-[var(--accent)] focus:outline-none"
                  />
                ) : (
                  <pre className="overflow-x-auto rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-code)] p-3.5 font-mono text-[12px] leading-[1.55] text-[var(--ink-primary)]">
                    {effectiveCommand}
                  </pre>
                )}

                <p className="text-[13px] leading-[1.55] text-[var(--ink-muted)]">
                  <span className="font-medium text-[var(--ink-secondary)]">
                    Risk assessment:
                  </span>{' '}
                  {incident.brief.riskAssessment.replace(/^Risk:\s*/i, '')}
                </p>
              </section>
            )}

            {/* Resolution / Rejection Outcome */}
            {incident.outcome && (() => {
              const executedActionType =
                incident.outcome.actionType ?? incident.brief?.actionType;
              const executedCommand =
                incident.outcome.executedCommand ??
                incident.brief?.proposedCommand;

              return (
                <section
                  aria-labelledby="outcome-heading"
                  data-testid="incident-outcome-card"
                  className="space-y-3.5 border-t border-[var(--border-hairline)] pt-6"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          incident.outcome.decision === 'APPROVED'
                            ? 'bg-[var(--status-ok)]'
                            : 'bg-[var(--status-danger)]'
                        }`}
                        aria-hidden="true"
                      />
                      <h3
                        id="outcome-heading"
                        className="text-[14px] font-semibold text-[var(--ink-primary)]"
                      >
                        {isInjectionBlocked ||
                        executedActionType === 'block_injection'
                          ? 'Security incident quarantined & escalated to SecOps'
                          : incident.outcome.decision === 'APPROVED'
                            ? 'Simulated remediation executed & resolved'
                            : 'Remediation rejected & escalated to on-call'}
                      </h3>
                      {incident.outcome.decision === 'APPROVED' &&
                        !isInjectionBlocked &&
                        executedActionType !== 'block_injection' && (
                          <span className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recess)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                            Simulated
                          </span>
                        )}
                      {executedActionType && (
                        <span
                          data-testid="outcome-action-type-tag"
                          className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-recess)] px-2 py-0.5 font-mono text-[12px] font-medium text-[var(--ink-primary)]"
                        >
                          {executedActionType}
                        </span>
                      )}
                    </div>

                    <span className="font-mono text-[12px] text-[var(--ink-muted)] tabular-nums">
                      {formatShortIncidentId(incident.outcome.ticketId)}
                    </span>
                  </div>

                  <p className="text-[14px] leading-[1.6] text-[var(--ink-secondary)]">
                    {incident.outcome.resultSummary}
                  </p>

                  {executedCommand && (
                    <pre
                      data-testid="outcome-executed-command"
                      className="overflow-x-auto rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-code)] p-3.5 font-mono text-[12px] leading-[1.55] text-[var(--ink-primary)]"
                    >
                      {executedCommand}
                    </pre>
                  )}

                  {incident.outcome.feedback && (
                    <p className="text-[13px] leading-[1.55] text-[var(--ink-secondary)]">
                      <span className="text-[var(--ink-muted)]">
                        Operator note:
                      </span>{' '}
                      {incident.outcome.feedback}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-4 pt-1">
                    <button
                      type="button"
                      onClick={handleDownloadPostMortem}
                      className="inline-flex items-center gap-1.5 rounded-[6px] px-2 py-1 text-[13px] font-medium whitespace-nowrap text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-recess)]"
                    >
                      <Download
                        className="h-4 w-4"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      Download post-mortem (.md)
                    </button>

                    <button
                      type="button"
                      onClick={handleCopyPostMortem}
                      className="inline-flex items-center gap-1.5 rounded-[6px] px-2 py-1 text-[13px] font-medium whitespace-nowrap text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-recess)] hover:text-[var(--ink-primary)]"
                    >
                      {copiedPostMortem ? (
                        <>
                          <Check
                            className="h-4 w-4 text-[var(--status-ok)]"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                          Copied Markdown
                        </>
                      ) : (
                        <>
                          <Copy
                            className="h-4 w-4"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                          Copy Markdown
                        </>
                      )}
                    </button>
                  </div>
                </section>
              );
            })()}
          </div>
        )}
      </div>

      {/* Sticky Bottom HITL Approval Bar */}
      {incident.status === 'waiting_approval' && incident.brief && (
        <section
          aria-labelledby="hitl-heading"
          data-testid="hitl-action-card"
          className="sticky bottom-0 z-20 shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-page)]/95 px-4 py-4 backdrop-blur-[4px] sm:px-8"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className={`h-2 w-2 rounded-full ${
                  approvalState === 'failed'
                    ? 'bg-[var(--status-danger)]'
                    : approvalState === 'executing'
                      ? 'bg-[var(--status-ok)]'
                      : 'bg-[var(--accent)]'
                }`}
                aria-hidden="true"
              />
              <h3
                id="hitl-heading"
                className="text-[13px] font-medium text-[var(--ink-primary)]"
              >
                Approval required
              </h3>
            </div>
            <span
              data-testid="approval-state-badge"
              className={`font-mono text-[12px] ${
                approvalState === 'failed'
                  ? 'text-[var(--status-danger)]'
                  : approvalState === 'executing'
                    ? 'text-[var(--status-ok)]'
                    : 'text-[var(--accent)]'
              }`}
            >
              {approvalState
                ? formatApprovalStateLabel(approvalState)
                : 'Waiting for approval'}
            </span>
          </div>

          {approvalError && (
            <div
              role="alert"
              data-testid="approval-error-banner"
              className="mb-3 rounded-[8px] border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)]"
            >
              Decision failed: {approvalError}
            </div>
          )}

          <div className="mb-3">
            <label htmlFor="hitl-feedback" className="sr-only">
              Operator feedback (optional)
            </label>
            <input
              id="hitl-feedback"
              type="text"
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              placeholder="Operator note or escalation reason"
              className="w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-3 py-2 font-mono text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-3">
            <button
              type="button"
              disabled={isSubmittingDecision || isInjectionBlocked}
              onClick={() =>
                onApprove(
                  incident.id,
                  incident.threadId,
                  feedback,
                  effectiveCommand
                )
              }
              data-testid="hitl-approve-button"
              className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-[8px] bg-[var(--status-ok)] px-4 text-[13px] font-medium text-white whitespace-nowrap transition-[transform,opacity] duration-150 ease-[var(--ease-editorial)] hover:opacity-90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 dark:text-[#111214]"
            >
              {submittingAction === 'approve' ? (
                <>
                  <Loader2
                    className="h-4 w-4 animate-spin"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  Executing
                </>
              ) : (
                'Approve & Execute'
              )}
            </button>

            <button
              type="button"
              disabled={isSubmittingDecision}
              onClick={() =>
                onReject(incident.id, incident.threadId, feedback)
              }
              data-testid="hitl-reject-button"
              className={`inline-flex h-10 items-center justify-center gap-2 rounded-[8px] border px-4 text-[13px] font-medium whitespace-nowrap transition-[transform,opacity,background-color,border-color,color] duration-150 ease-[var(--ease-editorial)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-55 ${
                isInjectionBlocked
                  ? 'flex-1 border-[var(--status-danger)] bg-[var(--status-danger)] text-white hover:opacity-90 dark:text-[#111214]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:border-[var(--status-danger)]/50 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)]'
              }`}
            >
              {submittingAction === 'reject' ? (
                <>
                  <Loader2
                    className="h-4 w-4 animate-spin"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  {isInjectionBlocked ? 'Escalating' : 'Rejecting'}
                </>
              ) : isInjectionBlocked ? (
                'Escalate to SecOps'
              ) : (
                'Reject'
              )}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
