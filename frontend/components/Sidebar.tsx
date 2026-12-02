'use client';

import React, { useState } from 'react';
import {
  filterIncidents,
  formatIncidentStatusLabel,
  formatShortIncidentId,
  type QueueFilter,
} from '@/src/lib/incidentReducer';
import type { IncidentRecord, IncidentStatus } from '@/src/types/incident';

const QUEUE_STAGGER_MS = [0, 35, 65, 90, 110] as const;

interface SidebarProps {
  incidents: IncidentRecord[];
  selectedIncidentId: string | null;
  queueFilter: QueueFilter;
  isLoadingIncidents: boolean;
  onSelectIncident: (id: string) => void;
  onQueueFilterChange: (filter: QueueFilter) => void;
}

function getStatusDotClass(status: IncidentStatus): string {
  switch (status) {
    case 'resolved':
      return 'bg-[var(--status-ok)]';
    case 'escalated':
      return 'bg-[var(--status-warn)]';
    case 'rejected':
    case 'failed':
      return 'bg-[var(--status-danger)]';
    case 'waiting_approval':
      return 'bg-[var(--accent)]';
    case 'investigating':
      return 'bg-[var(--status-warn)]';
  }
}

export function Sidebar({
  incidents,
  selectedIncidentId,
  queueFilter,
  isLoadingIncidents,
  onSelectIncident,
  onQueueFilterChange,
}: SidebarProps) {
  const [staggerEnabled, setStaggerEnabled] = useState(true);
  const filteredIncidents = filterIncidents(incidents, queueFilter);
  const activeCount = filterIncidents(incidents, 'active').length;
  const resolvedCount = filterIncidents(incidents, 'resolved').length;

  return (
    <aside
      aria-label="Incident queue"
      className="flex h-full w-full flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-page)]"
    >
      {/* Queue Header & Filter Tabs */}
      <div className="border-b border-[var(--border-hairline)] px-4 pt-4">
        <div className="flex items-center justify-between">
          <h2 className="text-[14px] font-medium text-[var(--ink-primary)]">
            Incident queue
          </h2>
          <span className="font-mono text-[12px] text-[var(--ink-muted)] tabular-nums">
            {incidents.length}
          </span>
        </div>

        <div
          role="tablist"
          aria-label="Filter incident queue"
          className="mt-3 flex items-center gap-5"
        >
          {(
            [
              { key: 'all', label: 'All', count: incidents.length },
              { key: 'active', label: 'Active', count: activeCount },
              { key: 'resolved', label: 'Closed', count: resolvedCount },
            ] as const
          ).map((tab) => {
            const active = queueFilter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setStaggerEnabled(false);
                  onQueueFilterChange(tab.key);
                }}
                className={`relative pb-2.5 text-[13px] font-medium whitespace-nowrap transition-colors duration-150 ${
                  active
                    ? 'text-[var(--ink-primary)] after:absolute after:right-0 after:bottom-0 after:left-0 after:h-[2px] after:bg-[var(--accent)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span>{tab.label}</span>
                <span className="ml-1.5 font-mono text-[12px] text-[var(--ink-muted)] tabular-nums">
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Incident List */}
      <div
        className="flex-1 divide-y divide-[var(--border-hairline)] overflow-y-auto"
        data-testid="incident-queue-list"
      >
        {isLoadingIncidents ? (
          <div
            className="space-y-2 px-3 py-3"
            aria-busy="true"
            aria-label="Loading incidents"
            data-testid="queue-loading-skeleton"
          >
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="space-y-2 rounded-[8px] px-2 py-2.5">
                <div className="h-3.5 w-4/5 rounded-[4px] bg-[var(--bg-recess)]" />
                <div className="h-2.5 w-1/2 rounded-[4px] bg-[var(--bg-recess)]" />
              </div>
            ))}
          </div>
        ) : filteredIncidents.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <p className="text-[13px] font-medium text-[var(--ink-secondary)]">
              No incidents in this view
            </p>
            <p className="mt-1 text-[12px] leading-[1.5] text-[var(--ink-muted)]">
              Use Simulate incident in the top bar to trigger a scenario.
            </p>
          </div>
        ) : (
          <div className="p-2 space-y-1">
            {filteredIncidents.map((incident, index) => {
              const isSelected = incident.id === selectedIncidentId;
              const statusLabel = formatIncidentStatusLabel(incident.status);
              const delayMs =
                QUEUE_STAGGER_MS[Math.min(index, QUEUE_STAGGER_MS.length - 1)];

              return (
                <button
                  key={incident.id}
                  type="button"
                  onClick={() => onSelectIncident(incident.id)}
                  aria-current={isSelected ? 'true' : undefined}
                  style={
                    staggerEnabled
                      ? ({
                          '--delay': `${delayMs}ms`,
                          '--dur': '220ms',
                          '--rise': '4px',
                        } as React.CSSProperties)
                      : undefined
                  }
                  className={`${
                    staggerEnabled ? 'choreo-item ' : ''
                  }group flex w-full items-start gap-2.5 rounded-[8px] border px-3 py-2.5 text-left transition-[transform,background-color,border-color,color] duration-150 ease-[var(--ease-editorial)] active:scale-[0.99] ${
                    isSelected
                      ? 'border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] shadow-[0_1px_2px_rgba(18,19,22,0.04)]'
                      : 'border-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-recess)]/70 hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <span
                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${getStatusDotClass(
                      incident.status
                    )}`}
                    title={statusLabel}
                    aria-hidden="true"
                  />

                  <div className="min-w-0 flex-1">
                    <p
                      className={`truncate text-[13px] leading-[1.35] ${
                        isSelected
                          ? 'font-medium text-[var(--ink-primary)]'
                          : 'font-normal text-[var(--ink-primary)]'
                      }`}
                    >
                      {incident.title}
                    </p>

                    <div className="mt-1 flex items-center gap-1.5 font-mono text-[12px] text-[var(--ink-muted)]">
                      <span className="truncate">{incident.serviceName}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={`shrink-0 tabular-nums ${
                          incident.severity === 'SEV-1'
                            ? 'text-[var(--status-danger)]'
                            : 'text-[var(--ink-muted)]'
                        }`}
                      >
                        {incident.severity}
                      </span>
                      <span className="sr-only">
                        {formatShortIncidentId(incident.id)} {statusLabel}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
