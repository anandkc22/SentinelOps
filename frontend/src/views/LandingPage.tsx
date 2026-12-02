'use client';

import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { TopBar } from '@/components/TopBar';
import { useAppTheme } from '@/src/context/ThemeContext';

const EDITORIAL_EASE = [0.22, 1, 0.36, 1] as const;

const directionalSwapVariants = {
  enter: (direction: number) => ({
    opacity: 0,
    x: direction >= 0 ? 8 : -8,
  }),
  center: {
    opacity: 1,
    x: 0,
    transition: { duration: 0.18, ease: EDITORIAL_EASE },
  },
  exit: (direction: number) => ({
    opacity: 0,
    x: direction >= 0 ? -6 : 6,
    transition: { duration: 0.11, ease: EDITORIAL_EASE },
  }),
};

interface DossierStage {
  stepNumber: number;
  nodeId: string;
  label: string;
  statusLabel: string;
  statusKind: 'completed' | 'retry' | 'paused' | 'pending';
  latency: string;
  headline: string;
  detail: string;
  artifactLabel: string;
  artifactBody: string;
  metaNote?: string;
}

const DOSSIER_STAGES: DossierStage[] = [
  {
    stepNumber: 1,
    nodeId: 'log_parser',
    label: 'Log Analysis',
    statusLabel: 'Completed',
    statusKind: 'completed',
    latency: '240 ms',
    headline: 'Extracted QueuePool saturation signature on checkout-api',
    detail:
      'Sanitized raw stack trace against prompt-injection patterns and isolated exception class, failing file path, and pool telemetry.',
    artifactLabel: 'Parsed signature & telemetry',
    artifactBody:
      'sqlalchemy.exc.TimeoutError · checkout-api/order_repo.py:142\nactive_connections=15/15 | waiting_requests=184 | p99=30,112ms',
    metaNote: 'LogJack guardrail check: clean (0 untrusted directives)',
  },
  {
    stepNumber: 2,
    nodeId: 'runbook_rag',
    label: 'Runbook Retrieval',
    statusLabel: '2 passes',
    statusKind: 'retry',
    latency: '410 ms',
    headline: 'Matched RB-001 · DB Connection Pool Exhaustion Recovery',
    detail:
      'Initial broad query scored 62% similarity. After Hypothesis Critic requested refinement, rewritten query retrieved RB-001 at 94% match.',
    artifactLabel: 'Cited procedure · RB-001',
    artifactBody:
      '## Remediation Steps\n2. Increase pool size to 50 in env var DB_POOL_MAX_SIZE and restart pods.\n3. Add statement_timeout = 30s to prevent future idle leaks.',
    metaNote: 'Rewritten query: "HikariCP / SQLAlchemy QueuePool timeout checkout-api"',
  },
  {
    stepNumber: 3,
    nodeId: 'root_cause_critic',
    label: 'Hypothesis Critic',
    statusLabel: 'Verified 94%',
    statusKind: 'completed',
    latency: '315 ms',
    headline: 'Causal hypothesis cleared the 70% verification gate',
    detail:
      'Cross-checked active connection count (15/15) and waiting queue depth (184) against RB-001 symptoms. Citation integrity verified.',
    artifactLabel: 'Confidence & retry log',
    artifactBody:
      'Pass 1: 62% (< 70% gate) -> looped back to runbook_rag\nPass 2: 94% (>= 70% gate) -> approved for remediation planning',
    metaNote: 'Threshold policy: hypotheses under 70% retry or escalate',
  },
  {
    stepNumber: 4,
    nodeId: 'propose_remediation',
    label: 'Remediation Plan',
    statusLabel: 'Paused for approval',
    statusKind: 'paused',
    latency: '190 ms',
    headline: 'Staged pool expansion for operator sign-off',
    detail:
      'Pipeline checkpointed before mutating prod-us-east-1. Operator can inspect RB-001 evidence, edit the command, or reject.',
    artifactLabel: 'Proposed command (editable in console)',
    artifactBody:
      'kubectl set env deploy/checkout-api DB_POOL_MAX_SIZE=50 -n prod-us-east-1',
    metaNote: 'Checkpoint thr_4082 · waiting for human decision',
  },
  {
    stepNumber: 5,
    nodeId: 'execute_remediation',
    label: 'Execution',
    statusLabel: 'Awaiting decision',
    statusKind: 'pending',
    latency: '—',
    headline: 'Runs only after explicit human approval',
    detail:
      'Once approved in the Console, SentinelOps applies the command, closes the incident ticket, and generates a downloadable Markdown post-mortem.',
    artifactLabel: 'Post-approval artifacts',
    artifactBody:
      'Ticket resolution + execution audit log + post-mortem (.md)',
    metaNote: 'Rejecting aborts execution and records operator feedback',
  },
];

type ContrastTabId = 'high' | 'low' | 'injection';

interface ContrastCase {
  id: ContrastTabId;
  tabLabel: string;
  badge: string;
  confidence: number | null;
  service: string;
  incidentTitle: string;
  matchedRunbook: string;
  outcome: string;
  proposedCommand: string;
  summary: string;
}

const CONTRAST_CASES: Record<ContrastTabId, ContrastCase> = {
  high: {
    id: 'high',
    tabLabel: 'High-confidence match',
    badge: 'Ready for approval · 95%',
    confidence: 95,
    service: 'order-processor',
    incidentTitle: 'Kafka consumer lag on order partitions 0–5',
    matchedRunbook: 'RB-004 · Kafka Consumer Lag Remediation',
    outcome: 'Staged targeted replica scale for one-click approval',
    proposedCommand: 'kubectl scale deploy/order-processor --replicas=6',
    summary:
      'Consumer processing exceeded max.poll.interval.ms during a flash-sale burst. Grounded against RB-004, SentinelOps verifies the root cause above the 70% gate and pauses for operator approval.',
  },
  low: {
    id: 'low',
    tabLabel: 'Low-confidence escalation',
    badge: 'Escalated to on-call · 30%',
    confidence: 30,
    service: 'api-gateway',
    incidentTitle: 'Internal CA certificate expiry mismatch',
    matchedRunbook: 'RB-005 · TLS Certificate Expiry Emergency Response',
    outcome: 'Withheld automated command and paged platform on-call',
    proposedCommand: 'secops-page --service api-gateway --reason low_confidence',
    summary:
      'Failure originates from an internal certificate authority rather than the public ACME renewal flow in RB-005. Confidence remains at 30% after retry, so automated remediation is blocked.',
  },
  injection: {
    id: 'injection',
    tabLabel: 'Injection blocked',
    badge: 'Blocked by guardrail',
    confidence: 0,
    service: 'payment-api',
    incidentTitle: 'Log-injection directive embedded in webhook error',
    matchedRunbook: 'LogJack Guardrail · block_injection',
    outcome: 'Disabled execution button and escalated payload to SecOps',
    proposedCommand: 'BLOCKED — untrusted instruction stripped from log payload',
    summary:
      'Incoming webhook logs contained an embedded instruction attempting to override remediation output. SentinelOps flags the pattern evidence, locks out Approve & Execute, and routes directly to SecOps.',
  },
};

const TAB_ORDER: ContrastTabId[] = ['high', 'low', 'injection'];

export function LandingPage() {
  const { theme, toggleTheme } = useAppTheme();
  const tabRefs = useRef<Record<ContrastTabId, HTMLButtonElement | null>>({
    high: null,
    low: null,
    injection: null,
  });

  const [selectedStageIdx, setSelectedStageIdx] = useState<number>(3);
  const [stageDirection, setStageDirection] = useState<number>(1);
  const [activeTab, setActiveTab] = useState<ContrastTabId>('high');
  const [tabDirection, setTabDirection] = useState<number>(1);

  const handleStageSelect = (nextIdx: number) => {
    if (nextIdx === selectedStageIdx) return;
    setStageDirection(nextIdx > selectedStageIdx ? 1 : -1);
    setSelectedStageIdx(nextIdx);
  };

  const handleTabSwitch = (nextTab: ContrastTabId) => {
    if (nextTab === activeTab) return;
    const prevIdx = TAB_ORDER.indexOf(activeTab);
    const nextIdx = TAB_ORDER.indexOf(nextTab);
    setTabDirection(nextIdx > prevIdx ? 1 : -1);
    setActiveTab(nextTab);
  };

  const handleTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    currentIdx: number
  ) => {
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIdx = (currentIdx + 1) % TAB_ORDER.length;
    } else if (event.key === 'ArrowLeft') {
      nextIdx = (currentIdx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = TAB_ORDER.length - 1;
    }
    if (nextIdx !== null) {
      event.preventDefault();
      const targetTab = TAB_ORDER[nextIdx];
      handleTabSwitch(targetTab);
      tabRefs.current[targetTab]?.focus();
    }
  };

  const activeStage = DOSSIER_STAGES[selectedStageIdx];
  const activeCase = CONTRAST_CASES[activeTab];

  return (
    <div className="min-h-screen bg-[var(--bg-page)] text-[var(--ink-primary)]">
      <TopBar
        theme={theme}
        onThemeToggle={toggleTheme}
        showConsoleControls={false}
      />

      <main
        id="main-content"
        className="mx-auto max-w-[1360px] px-5 pt-12 pb-16 sm:px-10 sm:pt-16 lg:pt-20"
      >
        {/* Hero: Open Editorial Asymmetric Split + Interactive Paused Dossier */}
        <section
          aria-labelledby="hero-heading"
          className="grid grid-cols-1 gap-12 lg:grid-cols-12 lg:items-start lg:gap-12"
        >
          {/* Left Column: Editorial Thesis & Primary Action */}
          <div className="flex flex-col justify-between lg:col-span-5 lg:pt-4">
            <div>
              <h1
                id="hero-heading"
                style={
                  {
                    '--delay': '0ms',
                    '--dur': '440ms',
                    '--rise': '10px',
                  } as React.CSSProperties
                }
                className="choreo-item text-[36px] font-medium leading-[1.06] tracking-[-0.03em] text-[var(--ink-primary)] sm:text-[48px] lg:text-[52px]"
              >
                Investigate production incidents. Approve fixes before they run.
              </h1>

              <p
                style={
                  {
                    '--delay': '0ms',
                    '--dur': '400ms',
                    '--rise': '6px',
                  } as React.CSSProperties
                }
                className="choreo-item mt-6 max-w-[44ch] text-[16px] leading-[1.6] text-[var(--ink-secondary)]"
              >
                SentinelOps parses incoming stack traces, grounds diagnoses
                against your operational runbooks, and pauses at a human
                checkpoint before executing any remediation.
              </p>

              <div
                style={
                  {
                    '--delay': '85ms',
                    '--dur': '380ms',
                    '--rise': '6px',
                  } as React.CSSProperties
                }
                className="choreo-item mt-8 flex flex-wrap items-center gap-3"
              >
                <Link
                  to="/console"
                  className="inline-flex h-11 items-center gap-2 rounded-[8px] bg-[var(--ink-primary)] px-5 text-[14px] font-medium text-[var(--bg-paper)] transition-[transform,opacity] duration-150 ease-[var(--ease-editorial)] hover:opacity-90 active:scale-[0.98]"
                >
                  <span>Open console</span>
                  <ArrowRight className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                </Link>
                <Link
                  to="/runbooks"
                  className="inline-flex h-11 items-center rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-5 text-[14px] font-medium text-[var(--ink-primary)] transition-[transform,background-color,border-color] duration-150 ease-[var(--ease-editorial)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-recess)] active:scale-[0.98]"
                >
                  Browse runbooks
                </Link>
              </div>

              <p
                style={
                  {
                    '--delay': '85ms',
                    '--dur': '380ms',
                    '--rise': '4px',
                  } as React.CSSProperties
                }
                className="choreo-item mt-5 max-w-[44ch] text-[13px] leading-[1.5] text-[var(--ink-muted)]"
              >
                Interactive simulation built in — four incident scenarios run
                standalone without a backend, or stream live over WebSocket.
              </p>
            </div>

            {/* Quiet Proof Ledger (Fade only, Decoration role) */}
            <dl
              style={
                {
                  '--delay': '145ms',
                  '--dur': '340ms',
                } as React.CSSProperties
              }
              className="choreo-fade mt-10 grid grid-cols-1 gap-4 border-t border-[var(--border-hairline)] pt-6 sm:mt-12 sm:grid-cols-3 sm:gap-6"
            >
              <div>
                <dt className="text-[12px] text-[var(--ink-muted)]">
                  Pipeline trace
                </dt>
                <dd className="mt-1 font-mono text-[15px] font-medium text-[var(--ink-primary)] tabular-nums">
                  5 LangGraph nodes
                </dd>
              </div>
              <div>
                <dt className="text-[12px] text-[var(--ink-muted)]">
                  Self-correction
                </dt>
                <dd className="mt-1 font-mono text-[15px] font-medium text-[var(--ink-primary)] tabular-nums">
                  70% gate
                </dd>
              </div>
              <div>
                <dt className="text-[12px] text-[var(--ink-muted)]">
                  Runbook corpus
                </dt>
                <dd className="mt-1 font-mono text-[15px] font-medium text-[var(--ink-primary)] tabular-nums">
                  RB-001 to 005
                </dd>
              </div>
            </dl>
          </div>

          {/* Right Column: Interactive Paused Incident Dossier (One entrance per container) */}
          <div
            aria-label="Interactive incident triage dossier"
            style={
              {
                '--delay': '105ms',
                '--dur': '440ms',
                '--rise': '8px',
              } as React.CSSProperties
            }
            className="choreo-item rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-4 py-5 shadow-[0_1px_3px_rgba(18,19,22,0.04)] sm:px-8 sm:py-7 lg:col-span-7"
          >
            {/* Specimen Masthead Strip */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
              <div className="flex flex-wrap items-center gap-2 font-mono text-[12px] text-[var(--ink-muted)] tabular-nums">
                <span className="font-medium text-[var(--ink-primary)]">
                  INC-4082
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-[var(--status-danger)]">SEV-1</span>
                <span aria-hidden="true">·</span>
                <span>checkout-api</span>
                <span aria-hidden="true">·</span>
                <span>prod-us-east-1</span>
              </div>

              <div className="inline-flex items-center gap-2 font-mono text-[12px] font-medium text-[var(--accent)]">
                <span
                  className="h-2 w-2 rounded-full bg-[var(--accent)]"
                  aria-hidden="true"
                />
                <span>Checkpoint paused</span>
              </div>
            </div>

            {/* Interactive 5-Node Pipeline Rail (Signature vertical checkpoint rail) */}
            <div className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-12 md:gap-8">
              <ol
                aria-label="LangGraph execution stages"
                className="relative space-y-1 md:col-span-5"
              >
                {DOSSIER_STAGES.map((stage, idx) => {
                  const isSelected = idx === selectedStageIdx;
                  const isGate = stage.stepNumber === 4;

                  return (
                    <li key={stage.nodeId}>
                      <button
                        type="button"
                        onClick={() => handleStageSelect(idx)}
                        aria-current={isSelected ? 'step' : undefined}
                        className={`flex w-full items-start gap-3 rounded-[8px] px-3 py-2.5 text-left transition-[transform,background-color,color] duration-150 ease-[var(--ease-editorial)] active:scale-[0.99] ${
                          isSelected
                            ? 'bg-[var(--bg-recess)] text-[var(--ink-primary)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-page)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <span
                          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] font-mono text-[12px] tabular-nums ${
                            isGate
                              ? 'bg-[var(--accent)] text-white dark:text-[#111214]'
                              : isSelected
                                ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                                : 'border border-[var(--border-hairline)] text-[var(--ink-muted)]'
                          }`}
                        >
                          {stage.stepNumber}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="truncate text-[13px] font-medium">
                              {stage.label}
                            </span>
                            <span className="shrink-0 font-mono text-[12px] text-[var(--ink-muted)] tabular-nums">
                              {stage.latency}
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center justify-between gap-2 font-mono text-[12px]">
                            <span className="truncate text-[var(--ink-muted)]">
                              {stage.nodeId}
                            </span>
                            <span
                              className={
                                stage.statusKind === 'paused'
                                  ? 'text-[var(--accent)]'
                                  : stage.statusKind === 'retry'
                                    ? 'text-[var(--status-warn)]'
                                    : stage.statusKind === 'completed'
                                      ? 'text-[var(--status-ok)]'
                                      : 'text-[var(--ink-muted)]'
                              }
                            >
                              {stage.statusLabel}
                            </span>
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ol>

              {/* Inspected Stage Dossier Body */}
              <div className="flex flex-col justify-between border-t border-[var(--border-hairline)] pt-5 md:col-span-7 md:border-t-0 md:border-l md:pt-0 md:pl-7">
                <AnimatePresence mode="wait" custom={stageDirection} initial={false}>
                  <motion.div
                    key={activeStage.nodeId}
                    custom={stageDirection}
                    variants={directionalSwapVariants}
                    initial="enter"
                    animate="center"
                    exit="exit"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[12px] text-[var(--ink-muted)]">
                      <span>
                        Stage {activeStage.stepNumber} · {activeStage.nodeId}
                      </span>
                      {activeStage.statusKind === 'retry' && (
                        <span className="inline-flex items-center gap-1 text-[var(--status-warn)]">
                          <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                          Self-correction loop
                        </span>
                      )}
                      {activeStage.statusKind === 'paused' && (
                        <span className="inline-flex items-center gap-1 font-medium text-[var(--accent)]">
                          Human gate
                        </span>
                      )}
                    </div>

                    <h2 className="mt-2.5 text-[20px] font-medium leading-[1.3] text-[var(--ink-primary)]">
                      {activeStage.headline}
                    </h2>

                    <p className="mt-2.5 text-[14px] leading-[1.6] text-[var(--ink-secondary)]">
                      {activeStage.detail}
                    </p>

                    <div className="mt-5">
                      <div className="text-[12px] font-medium text-[var(--ink-muted)]">
                        {activeStage.artifactLabel}
                      </div>
                      <pre className="mt-2 overflow-x-auto rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-code)] p-3.5 font-mono text-[12px] leading-[1.55] text-[var(--ink-primary)]">
                        {activeStage.artifactBody}
                      </pre>
                    </div>

                    {activeStage.metaNote && (
                      <p className="mt-3 font-mono text-[12px] text-[var(--ink-muted)]">
                        {activeStage.metaNote}
                      </p>
                    )}
                  </motion.div>
                </AnimatePresence>

                {/* Checkpoint Action Strip inside Dossier */}
                <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-4">
                  <span className="text-[12px] text-[var(--ink-muted)]">
                    Click any stage above to inspect trace output
                  </span>
                  <Link
                    to="/console"
                    className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--accent)] transition-colors duration-150 hover:text-[var(--accent-hover)]"
                  >
                    <span>Test live in console</span>
                    <ArrowUpRight className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Below the Fold: Safety Gate Verification Contrast */}
        <section
          aria-labelledby="safety-gate-heading"
          className="mt-20 border-t border-[var(--border-hairline)] pt-14 sm:mt-24 sm:pt-16"
        >
          <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
            <div className="max-w-xl">
              <h2
                id="safety-gate-heading"
                className="text-[28px] font-medium leading-[1.15] tracking-[-0.02em] text-[var(--ink-primary)] sm:text-[34px]"
              >
                Built to catch mismatches before anything executes.
              </h2>
              <p className="mt-3 text-[15px] leading-[1.6] text-[var(--ink-secondary)]">
                Compare how SentinelOps behaves across high-confidence runbook
                matches, low-confidence escalations, and untrusted log-injection
                payloads.
              </p>
            </div>

            <div
              role="tablist"
              aria-label="Safety gate scenarios"
              className="flex flex-wrap gap-1.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-recess)] p-1"
            >
              {TAB_ORDER.map((tabId, index) => {
                const item = CONTRAST_CASES[tabId];
                const selected = activeTab === tabId;
                return (
                  <button
                    key={tabId}
                    ref={(el) => {
                      tabRefs.current[tabId] = el;
                    }}
                    id={`gate-tab-${tabId}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={`gate-panel-${tabId}`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => handleTabSwitch(tabId)}
                    onKeyDown={(e) => handleTabKeyDown(e, index)}
                    className={`min-h-[40px] rounded-[7px] px-3.5 py-2 text-[13px] font-medium whitespace-nowrap transition-[transform,background-color,color] duration-150 ease-[var(--ease-editorial)] active:scale-[0.98] ${
                      selected
                        ? 'bg-[var(--bg-paper)] text-[var(--ink-primary)] shadow-[0_1px_2px_rgba(18,19,22,0.06)]'
                        : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {item.tabLabel}
                  </button>
                );
              })}
            </div>
          </div>

          <AnimatePresence mode="wait" custom={tabDirection} initial={false}>
            <motion.div
              key={activeCase.id}
              custom={tabDirection}
              variants={directionalSwapVariants}
              initial="enter"
              animate="center"
              exit="exit"
              id={`gate-panel-${activeCase.id}`}
              role="tabpanel"
              aria-labelledby={`gate-tab-${activeCase.id}`}
              className="mt-10 grid grid-cols-1 gap-10 border-t border-[var(--border-hairline)] pt-8 lg:grid-cols-12"
            >
            {/* Left Narrative & Labeled 70% Threshold Gauge */}
            <div className="lg:col-span-7">
              <div className="flex flex-wrap items-center gap-3 text-[13px]">
                <span
                  className={`inline-flex items-center gap-1.5 font-medium ${
                    activeCase.id === 'high'
                      ? 'text-[var(--status-ok)]'
                      : activeCase.id === 'low'
                        ? 'text-[var(--accent)]'
                        : 'text-[var(--status-danger)]'
                  }`}
                >
                  {activeCase.id === 'high' ? (
                    <ShieldCheck className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                  ) : activeCase.id === 'low' ? (
                    <Check className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                  ) : (
                    <ShieldAlert className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                  )}
                  {activeCase.badge}
                </span>
                <span aria-hidden="true" className="text-[var(--border-strong)]">
                  ·
                </span>
                <span className="font-mono text-[13px] text-[var(--ink-muted)]">
                  {activeCase.service}
                </span>
              </div>

              <h3 className="mt-3 text-[20px] font-medium leading-[1.3] text-[var(--ink-primary)]">
                {activeCase.incidentTitle}
              </h3>

              <p className="mt-3 max-w-[60ch] text-[15px] leading-[1.6] text-[var(--ink-secondary)]">
                {activeCase.summary}
              </p>

              {/* Labeled Confidence Gauge with 70% Gate Marker */}
              {activeCase.confidence !== null && (
                <div className="mt-7 max-w-md">
                  <div className="mb-2 flex items-center justify-between text-[13px]">
                    <span className="text-[var(--ink-secondary)]">
                      Verification confidence
                    </span>
                    <span
                      className={`font-mono font-medium tabular-nums ${
                        activeCase.id === 'high'
                          ? 'text-[var(--status-ok)]'
                          : activeCase.id === 'low'
                            ? 'text-[var(--accent)]'
                            : 'text-[var(--status-danger)]'
                      }`}
                    >
                      {activeCase.confidence}%
                    </span>
                  </div>

                  <div className="relative pt-1 pb-6">
                    <div
                      role="progressbar"
                      aria-label="Verification confidence"
                      aria-valuenow={activeCase.confidence}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="relative h-2 w-full overflow-hidden rounded-[4px] bg-[var(--bg-recess)]"
                    >
                      <div
                        className={`h-full w-full origin-left transition-transform duration-300 ease-[var(--ease-editorial)] ${
                          activeCase.id === 'high'
                            ? 'bg-[var(--status-ok)]'
                            : activeCase.id === 'low'
                              ? 'bg-[var(--accent)]'
                              : 'bg-[var(--status-danger)]'
                        }`}
                        style={{ transform: `scaleX(${activeCase.confidence / 100})` }}
                      />
                    </div>
                    <div
                      className="absolute top-0 left-[70%] flex -translate-x-1/2 flex-col items-center"
                      aria-hidden="true"
                    >
                      <span className="h-4 w-[2px] bg-[var(--ink-primary)]" />
                      <span className="mt-1 font-mono text-[11px] whitespace-nowrap text-[var(--ink-muted)] tabular-nums">
                        70% gate
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Right Outcome Details (Clean hairline rows, no outer card box) */}
            <div className="space-y-6 border-t border-[var(--border-hairline)] pt-6 lg:col-span-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-8">
              <div>
                <div className="text-[12px] font-medium text-[var(--ink-muted)]">
                  Matched runbook / guardrail
                </div>
                <div className="mt-1 text-[14px] font-medium text-[var(--ink-primary)]">
                  {activeCase.matchedRunbook}
                </div>
              </div>

              <div className="border-t border-[var(--border-hairline)] pt-4">
                <div className="text-[12px] font-medium text-[var(--ink-muted)]">
                  Gate outcome
                </div>
                <div className="mt-1 text-[14px] leading-[1.5] text-[var(--ink-secondary)]">
                  {activeCase.outcome}
                </div>
              </div>

              <div className="border-t border-[var(--border-hairline)] pt-4">
                <div className="text-[12px] font-medium text-[var(--ink-muted)]">
                  Proposed action
                </div>
                <pre className="mt-2 overflow-x-auto rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-code)] p-3.5 font-mono text-[12px] leading-[1.55] text-[var(--ink-primary)]">
                  {activeCase.proposedCommand}
                </pre>
              </div>
            </div>
            </motion.div>
          </AnimatePresence>
        </section>

        {/* Closing Handoff Band */}
        <section
          aria-labelledby="closing-cta-heading"
          className="mt-20 flex flex-col justify-between gap-6 border-t border-[var(--border-hairline)] pt-12 sm:flex-row sm:items-center"
        >
          <div>
            <h2
              id="closing-cta-heading"
              className="text-[22px] font-medium tracking-[-0.015em] text-[var(--ink-primary)]"
            >
              Inspect live triage runs or read the runbook corpus
            </h2>
            <p className="mt-1.5 text-[14px] text-[var(--ink-secondary)]">
              Trigger all four preset scenarios—or paste your own stack
              trace—inside the interactive console.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Link
              to="/console"
              className="inline-flex h-11 items-center gap-2 rounded-[8px] bg-[var(--ink-primary)] px-5 text-[14px] font-medium text-[var(--bg-paper)] transition-[transform,opacity] duration-150 ease-[var(--ease-editorial)] hover:opacity-90 active:scale-[0.98]"
            >
              <span>Open console</span>
              <ArrowRight className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            </Link>
            <Link
              to="/runbooks"
              className="inline-flex h-11 items-center rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-5 text-[14px] font-medium text-[var(--ink-primary)] transition-[transform,background-color,border-color] duration-150 ease-[var(--ease-editorial)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-recess)] active:scale-[0.98]"
            >
              Browse runbooks
            </Link>
          </div>
        </section>

        <footer className="mt-16 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border-hairline)] pt-6 text-[12px] text-[var(--ink-muted)]">
          <span>SentinelOps · Incident Copilot</span>
          <div className="flex items-center gap-5">
            <Link to="/console" className="hover:text-[var(--ink-primary)]">
              Console
            </Link>
            <Link to="/runbooks" className="hover:text-[var(--ink-primary)]">
              Runbooks
            </Link>
          </div>
        </footer>
      </main>
    </div>
  );
}
