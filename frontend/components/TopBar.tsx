'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUpRight,
  ChevronDown,
  Loader2,
  Menu,
  Moon,
  Plus,
  Sun,
  X,
} from 'lucide-react';
import { SIMULATION_SCENARIOS } from '@/src/data/mockIncidents';
import type { ThemeMode } from '@/src/context/ThemeContext';
import type {
  SimulationScenarioId,
  WsConnectionStatus,
} from '@/src/types/incident';

export type { ThemeMode };

interface TopBarProps {
  theme: ThemeMode;
  onThemeToggle: () => void;
  showConsoleControls?: boolean;
  wsStatus?: WsConnectionStatus;
  wsStatusDetail?: string;
  isTriggering?: SimulationScenarioId | 'custom' | null;
  onTriggerScenario?: (scenarioId: SimulationScenarioId) => void;
  onOpenCustomLogModal?: () => void;
  onToggleMobileSidebar?: () => void;
  mobileSidebarOpen?: boolean;
}

const PRESET_MENU_TITLES: Record<SimulationScenarioId, string> = {
  db_pool: 'DB Connection Pool Exhaustion',
  auth_npe: 'Auth Service NullPointerException',
  redis_timeout: 'Redis Cache Timeout',
  log_injection: 'Log Injection Attack (Payment API)',
};

const NAV_ITEMS = [
  { to: '/', label: 'Overview' },
  { to: '/console', label: 'Console' },
  { to: '/runbooks', label: 'Runbooks' },
];

function getWsStatusMeta(
  status: WsConnectionStatus,
  detail?: string
): { label: string; dotStyle: string; textStyle: string } {
  if (status === 'streaming') {
    return {
      label: 'Streaming',
      dotStyle: 'bg-[var(--status-ok)]',
      textStyle: 'text-[var(--status-ok)]',
    };
  }
  if (status === 'connected') {
    return {
      label: 'Connected',
      dotStyle: 'bg-[var(--status-ok)]',
      textStyle: 'text-[var(--status-ok)]',
    };
  }
  if (status === 'connecting' || status === 'reconnecting') {
    return {
      label: detail
        ? detail
        : status === 'reconnecting'
          ? 'Reconnecting'
          : 'Connecting',
      dotStyle: 'bg-[var(--status-warn)]',
      textStyle: 'text-[var(--status-warn)]',
    };
  }
  if (status === 'error') {
    return {
      label: detail || 'Unreachable',
      dotStyle: 'bg-[var(--status-danger)]',
      textStyle: 'text-[var(--status-danger)]',
    };
  }
  return {
    label: 'Disconnected',
    dotStyle: 'bg-[var(--ink-muted)]',
    textStyle: 'text-[var(--ink-muted)]',
  };
}

function SentinelCheckpointMark() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <line
        x1="6"
        y1="2"
        x2="6"
        y2="7.5"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <rect
        x="3.5"
        y="7.5"
        width="5"
        height="5"
        rx="1"
        stroke="var(--accent)"
        strokeWidth="1.5"
      />
      <line
        x1="6"
        y1="12.5"
        x2="6"
        y2="18"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <line
        x1="11"
        y1="10"
        x2="17"
        y2="10"
        stroke="var(--accent)"
        strokeWidth="1.5"
      />
    </svg>
  );
}

export function TopBar({
  theme,
  onThemeToggle,
  showConsoleControls = true,
  wsStatus = 'connected',
  wsStatusDetail,
  isTriggering = null,
  onTriggerScenario,
  onOpenCustomLogModal,
  onToggleMobileSidebar,
  mobileSidebarOpen = false,
}: TopBarProps) {
  const [simulateMenuOpen, setSimulateMenuOpen] = useState(false);
  const simulateMenuRef = useRef<HTMLDivElement | null>(null);

  const wsMeta = getWsStatusMeta(wsStatus, wsStatusDetail);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        simulateMenuRef.current &&
        !simulateMenuRef.current.contains(target)
      ) {
        setSimulateMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSimulateMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  return (
    <>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-4 focus:z-50 focus:rounded-[8px] focus:bg-[var(--ink-primary)] focus:px-4 focus:py-2 focus:text-xs focus:font-medium focus:text-[var(--bg-paper)]"
      >
        Skip to main content
      </a>

      <header className="sticky top-0 z-30 shrink-0 border-b border-[var(--border-hairline)] bg-[var(--bg-page)]/95 backdrop-blur-[4px]">
        <div
          className={`flex flex-wrap items-center justify-between sm:flex-nowrap ${
            showConsoleControls
              ? 'sm:h-16 sm:px-6'
              : 'mx-auto max-w-[1360px] sm:h-16 sm:px-10'
          }`}
        >
          {/* Left: Mobile Drawer Button (Console) + Mark & Wordmark */}
          <div className="flex h-16 min-w-0 items-center gap-3 pl-4 sm:gap-6 sm:pl-0">
            {showConsoleControls && onToggleMobileSidebar && (
              <button
                type="button"
                onClick={onToggleMobileSidebar}
                aria-label={
                  mobileSidebarOpen
                    ? 'Close incident sidebar'
                    : 'Open incident sidebar'
                }
                aria-expanded={mobileSidebarOpen}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)] lg:hidden"
              >
                {mobileSidebarOpen ? (
                  <X className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                ) : (
                  <Menu className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                )}
              </button>
            )}

            <Link
              to="/"
              className="group flex min-w-0 items-center gap-2.5 rounded-[6px] py-1 text-[var(--ink-primary)] transition-opacity hover:opacity-85"
            >
              <SentinelCheckpointMark />
              <span className="truncate whitespace-nowrap text-[16px] font-semibold tracking-[-0.015em]">
                SentinelOps
              </span>
              <span
                className={`items-center gap-2 whitespace-nowrap text-[13px] font-normal text-[var(--ink-muted)] ${
                  showConsoleControls
                    ? 'hidden xl:inline-flex'
                    : 'hidden md:inline-flex'
                }`}
              >
                <span aria-hidden="true" className="text-[var(--border-strong)]">
                  ·
                </span>
                <span>Incident Copilot</span>
              </span>
            </Link>
          </div>

          {/* Primary Navigation (wraps cleanly to full-width sub-row below 640px) */}
          <nav
            aria-label="Primary navigation"
            className="order-last flex h-11 w-full items-center gap-6 border-t border-[var(--border-hairline)] px-4 sm:order-none sm:mr-auto sm:ml-6 sm:h-16 sm:w-auto sm:gap-7 sm:border-t-0 sm:px-0"
          >
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  `relative flex h-full items-center rounded-[4px] px-1 text-[14px] font-medium whitespace-nowrap transition-colors ${
                    isActive
                      ? 'text-[var(--ink-primary)] after:absolute after:right-0 after:bottom-0 after:left-0 after:h-[2px] after:bg-[var(--accent)]'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          {/* Right: Route-scoped Controls + Accessible Theme Toggle */}
          <div className="flex h-16 shrink-0 items-center gap-2 pr-4 sm:gap-3 sm:pr-0">
            {showConsoleControls && (
              <>
                <div
                  className="flex items-center gap-2 font-mono text-[12px] tabular-nums"
                  role="status"
                  aria-live="polite"
                  title={wsMeta.label}
                  data-testid="ws-status-indicator"
                >
                  <span
                    className={`h-2 w-2 rounded-full ${wsMeta.dotStyle}`}
                    aria-hidden="true"
                  />
                  <span
                    className={`hidden whitespace-nowrap md:inline ${wsMeta.textStyle}`}
                  >
                    {wsMeta.label}
                  </span>
                </div>

                <span
                  className="hidden h-4 w-px bg-[var(--border-hairline)] md:inline-block"
                  aria-hidden="true"
                />
              </>
            )}

            {!showConsoleControls && (
              <Link
                to="/console"
                className="hidden h-10 items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-3.5 text-[13px] font-medium text-[var(--ink-primary)] transition-[transform,background-color,border-color] duration-150 ease-[var(--ease-editorial)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-recess)] active:scale-[0.98] sm:inline-flex"
              >
                <span>Open console</span>
                <ArrowUpRight
                  className="h-4 w-4 text-[var(--ink-muted)]"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              </Link>
            )}

            {/* Theme Switcher Button (40x40 touch target) */}
            <button
              type="button"
              onClick={onThemeToggle}
              data-testid="theme-toggle"
              aria-label={
                theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'
              }
              title={
                theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'
              }
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-secondary)] transition-[transform,background-color,border-color,color] duration-150 ease-[var(--ease-editorial)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-recess)] hover:text-[var(--ink-primary)] active:scale-[0.96]"
            >
              {theme === 'light' ? (
                <Moon className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <Sun className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
              )}
            </button>

            {showConsoleControls && onTriggerScenario && (
              <div className="relative" ref={simulateMenuRef}>
                <button
                  type="button"
                  disabled={Boolean(isTriggering)}
                  onClick={() => setSimulateMenuOpen((prev) => !prev)}
                  aria-haspopup="menu"
                  aria-expanded={simulateMenuOpen}
                  data-testid="simulate-incident-trigger"
                  className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[8px] bg-[var(--ink-primary)] px-3 text-[13px] font-medium text-[var(--bg-paper)] whitespace-nowrap transition-[transform,opacity] duration-150 ease-[var(--ease-editorial)] hover:opacity-90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-55 sm:px-4"
                >
                  {isTriggering ? (
                    <Loader2
                      className="h-4 w-4 animate-spin"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  ) : (
                    <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                  )}
                  <span className="hidden sm:inline">Simulate incident</span>
                  <span className="sm:hidden">Simulate</span>
                  <ChevronDown
                    className={`h-4 w-4 opacity-75 transition-transform duration-150 ease-[var(--ease-editorial)] ${
                      simulateMenuOpen ? 'rotate-180' : ''
                    }`}
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                </button>

                <AnimatePresence>
                  {simulateMenuOpen && (
                    <motion.div
                      initial={{ opacity: 0, y: -4, scale: 0.98 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -3, scale: 0.98 }}
                      transition={{ duration: 0.15, ease: [0.22, 1, 0.36, 1] }}
                      style={{ transformOrigin: 'top right' }}
                      role="menu"
                      aria-label="Simulate production incident presets"
                      data-testid="simulate-incident-menu"
                      className="absolute right-0 top-12 z-40 w-[min(20rem,calc(100vw-2rem))] rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] p-1.5 shadow-[0_12px_32px_rgba(18,19,22,0.10)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
                    >
                    <div className="px-2.5 py-2 text-[12px] font-medium text-[var(--ink-muted)]">
                      Trigger simulation preset
                    </div>
                    <div className="space-y-0.5">
                      {SIMULATION_SCENARIOS.map((scenario) => (
                        <button
                          key={scenario.id}
                          type="button"
                          role="menuitem"
                          data-testid={`simulate-${scenario.id}`}
                          onClick={() => {
                            setSimulateMenuOpen(false);
                            onTriggerScenario(scenario.id);
                          }}
                          className="flex w-full items-start justify-between gap-3 rounded-[8px] px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-recess)] focus-visible:bg-[var(--bg-recess)]"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="text-[13px] font-medium text-[var(--ink-primary)]">
                              {PRESET_MENU_TITLES[scenario.id]}
                            </div>
                            <div className="mt-0.5 font-mono text-[12px] text-[var(--ink-muted)]">
                              {scenario.serviceName}
                            </div>
                          </div>
                          <span
                            className={`mt-0.5 font-mono text-[12px] tabular-nums ${
                              scenario.severity === 'SEV-1'
                                ? 'text-[var(--status-danger)]'
                                : 'text-[var(--status-warn)]'
                            }`}
                          >
                            {scenario.severity}
                          </span>
                        </button>
                      ))}
                    </div>
                    {onOpenCustomLogModal && (
                      <>
                        <div className="my-1.5 border-t border-[var(--border-hairline)]" />
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="simulate-custom-logs"
                          onClick={() => {
                            setSimulateMenuOpen(false);
                            onOpenCustomLogModal();
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-2 text-left text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-recess)] hover:text-[var(--ink-primary)]"
                        >
                          <span>Paste custom stack trace</span>
                        </button>
                      </>
                    )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            )}
          </div>
        </div>
      </header>
    </>
  );
}
