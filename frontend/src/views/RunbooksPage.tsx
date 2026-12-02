'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUpRight, Search } from 'lucide-react';
import { TopBar } from '@/components/TopBar';
import { useAppTheme } from '@/src/context/ThemeContext';
import { SEEDED_RUNBOOKS, type SeededRunbook } from '@/src/data/runbooks';

const RUNBOOK_STAGGER_MS = [0, 40, 75, 105, 130] as const;
const EDITORIAL_EASE = [0.22, 1, 0.36, 1] as const;

interface ApiRunbookRow {
  id: number;
  title: string;
  service_name: string;
  category?: string;
  environment?: string;
  is_synthetic?: boolean;
  content: string;
}

function formatCode(id: number): string {
  return `RB-${String(id).padStart(3, '0')}`;
}

function renderInlineMarkdown(text: string): React.ReactNode {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={idx}
          className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-code)] px-1.5 py-0.5 font-mono text-[12px] text-[var(--ink-primary)]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return part;
  });
}

function RunbookMarkdown({ content }: { content: string }) {
  const lines = content.split('\n');

  return (
    <div className="space-y-4 text-[15px] leading-[1.65] text-[var(--ink-secondary)]">
      {lines.map((rawLine, idx) => {
        const line = rawLine.trimEnd();
        if (!line.trim()) {
          return <div key={idx} className="h-1" />;
        }
        if (line.startsWith('## ')) {
          return (
            <h2
              key={idx}
              className="border-t border-[var(--border-hairline)] pt-6 text-[18px] font-medium text-[var(--ink-primary)] first:border-t-0 first:pt-0"
            >
              {line.slice(3)}
            </h2>
          );
        }
        if (line.startsWith('- ')) {
          return (
            <div key={idx} className="flex items-start gap-3 pl-1 text-[14px]">
              <span
                aria-hidden="true"
                className="mt-0.5 font-mono text-[12px] text-[var(--ink-muted)]"
              >
                —
              </span>
              <span>{renderInlineMarkdown(line.slice(2))}</span>
            </div>
          );
        }
        if (/^\d+\.\s/.test(line)) {
          const match = line.match(/^(\d+\.)\s(.*)$/);
          if (match) {
            return (
              <div key={idx} className="flex items-start gap-3 pl-1 text-[14px]">
                <span className="w-5 shrink-0 font-mono text-[12px] font-medium text-[var(--accent)] tabular-nums">
                  {match[1]}
                </span>
                <span>{renderInlineMarkdown(match[2])}</span>
              </div>
            );
          }
        }
        if (line.startsWith('   ')) {
          return (
            <pre
              key={idx}
              className="ml-8 overflow-x-auto rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-code)] px-3.5 py-2.5 font-mono text-[12px] leading-[1.55] text-[var(--ink-primary)]"
            >
              {line.trim()}
            </pre>
          );
        }
        return (
          <p key={idx} className="text-[14px]">
            {renderInlineMarkdown(line)}
          </p>
        );
      })}
    </div>
  );
}

export function RunbooksPage() {
  const { theme, toggleTheme, apiBaseUrl } = useAppTheme();
  const [runbooks, setRunbooks] = useState<SeededRunbook[]>(SEEDED_RUNBOOKS);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<number>(SEEDED_RUNBOOKS[0].id);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${apiBaseUrl}/api/runbooks`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<ApiRunbookRow[]>;
      })
      .then((rows) => {
        if (Array.isArray(rows) && rows.length > 0) {
          const normalized = rows.map((r) => ({
            id: r.id,
            code: formatCode(r.id),
            title: r.title,
            service_name: r.service_name,
            category: r.category ?? 'general',
            environment: r.environment ?? 'production',
            is_synthetic: r.is_synthetic ?? true,
            content: r.content,
          }));
          setRunbooks(normalized);
          setSelectedId((prev) =>
            normalized.some((item) => item.id === prev) ? prev : normalized[0].id
          );
        }
      })
      .catch(() => {
        setRunbooks(SEEDED_RUNBOOKS);
      });

    return () => controller.abort();
  }, [apiBaseUrl]);

  const filteredRunbooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return runbooks;
    return runbooks.filter(
      (rb) =>
        rb.code.toLowerCase().includes(q) ||
        rb.title.toLowerCase().includes(q) ||
        rb.service_name.toLowerCase().includes(q) ||
        rb.category.toLowerCase().includes(q) ||
        rb.environment.toLowerCase().includes(q) ||
        rb.content.toLowerCase().includes(q)
    );
  }, [runbooks, searchQuery]);

  const selectedRunbook =
    filteredRunbooks.find((rb) => rb.id === selectedId) ??
    filteredRunbooks[0] ??
    null;

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-page)] text-[var(--ink-primary)] lg:h-screen lg:overflow-hidden">
      <TopBar
        theme={theme}
        onThemeToggle={toggleTheme}
        showConsoleControls={false}
      />

      <div className="mx-auto grid min-h-0 w-full max-w-[1360px] flex-1 grid-cols-1 lg:grid-cols-12">
        {/* Left Rail: Runbook Index */}
        <aside
          aria-label="Runbook library index"
          className="flex min-h-0 flex-col border-b border-[var(--border-hairline)] bg-[var(--bg-page)] lg:col-span-4 lg:border-r lg:border-b-0"
        >
          <div className="border-b border-[var(--border-hairline)] px-4 py-5 sm:px-6">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-medium text-[var(--ink-primary)]">
                Runbook library
              </h2>
              <span className="font-mono text-[12px] text-[var(--ink-muted)] tabular-nums">
                {runbooks.length}
              </span>
            </div>

            <div className="relative mt-3">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search runbooks"
                aria-label="Search runbooks"
                className="w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] py-2 pr-3 pl-9 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex-1 space-y-1 overflow-y-auto p-3 sm:px-4">
            {filteredRunbooks.length === 0 ? (
              <div className="p-6 text-[13px] text-[var(--ink-muted)]">
                No runbooks match &ldquo;{searchQuery}&rdquo;
              </div>
            ) : (
              filteredRunbooks.map((rb, index) => {
                const isSelected = selectedRunbook?.id === rb.id;
                const canStagger = searchQuery.trim().length === 0;
                const delayMs =
                  RUNBOOK_STAGGER_MS[
                    Math.min(index, RUNBOOK_STAGGER_MS.length - 1)
                  ];

                return (
                  <button
                    key={rb.id}
                    type="button"
                    onClick={() => setSelectedId(rb.id)}
                    aria-current={isSelected ? 'true' : undefined}
                    style={
                      canStagger
                        ? ({
                            '--delay': `${delayMs}ms`,
                            '--dur': '220ms',
                            '--rise': '4px',
                          } as React.CSSProperties)
                        : undefined
                    }
                    className={`${
                      canStagger ? 'choreo-item ' : ''
                    }flex w-full flex-col gap-1.5 rounded-[8px] border px-3.5 py-3 text-left transition-[transform,background-color,border-color,color] duration-150 ease-[var(--ease-editorial)] active:scale-[0.99] ${
                      isSelected
                        ? 'border-[var(--border-hairline)] bg-[var(--bg-paper)] shadow-[0_1px_2px_rgba(18,19,22,0.04)]'
                        : 'border-transparent hover:bg-[var(--bg-recess)]/70'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2 font-mono text-[12px]">
                      <span
                        className={
                          isSelected
                            ? 'font-medium text-[var(--accent)]'
                            : 'text-[var(--ink-muted)]'
                        }
                      >
                        {rb.code}
                      </span>
                      <span className="text-[var(--ink-muted)]">
                        {rb.service_name}
                      </span>
                    </div>
                    <div className="text-[14px] font-medium leading-[1.35] text-[var(--ink-primary)]">
                      {rb.title}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[var(--ink-muted)]">
                      <span>{rb.category}</span>
                      <span aria-hidden="true">·</span>
                      <span>{rb.environment}</span>
                      {rb.is_synthetic && (
                        <span className="ml-auto rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recess)] px-1.5 py-0.2 text-[10px]">
                          synthetic
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Pane: Editorial Runbook Dossier */}
        <main
          id="main-content"
          className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg-paper)] lg:col-span-8"
        >
          {selectedRunbook ? (
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={selectedRunbook.id}
                initial={{ opacity: 0, y: 5 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: EDITORIAL_EASE }}
                className="mx-auto max-w-[68ch] px-4 py-8 sm:px-12 sm:py-12"
              >
                <div className="border-b border-[var(--border-hairline)] pb-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[12px]">
                      <span className="font-medium text-[var(--accent)]">
                        {selectedRunbook.code}
                      </span>
                      <span aria-hidden="true" className="text-[var(--border-strong)]">
                        ·
                      </span>
                      <span className="text-[var(--ink-secondary)]">
                        {selectedRunbook.service_name}
                      </span>
                      <span aria-hidden="true" className="text-[var(--border-strong)]">
                        ·
                      </span>
                      <span className="text-[var(--ink-muted)]">
                        {selectedRunbook.category}
                      </span>
                      <span aria-hidden="true" className="text-[var(--border-strong)]">
                        ·
                      </span>
                      <span className="text-[var(--ink-muted)]">
                        {selectedRunbook.environment}
                      </span>
                      {selectedRunbook.is_synthetic && (
                        <span className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-recess)] px-1.5 py-0.5 text-[11px] text-[var(--ink-muted)]">
                          Synthetic Demo
                        </span>
                      )}
                    </div>

                    <Link
                      to="/console"
                      className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors duration-150 hover:text-[var(--ink-primary)]"
                    >
                      <span>Test in console</span>
                      <ArrowUpRight className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                    </Link>
                  </div>

                  <h1 className="mt-4 text-[28px] font-medium leading-[1.15] tracking-[-0.02em] text-[var(--ink-primary)] sm:text-[32px]">
                    {selectedRunbook.title}
                  </h1>
                </div>

                <div className="pt-6">
                  <RunbookMarkdown content={selectedRunbook.content} />
                </div>
              </motion.div>
            </AnimatePresence>
          ) : (
            <div className="flex h-full items-center justify-center p-8 text-[13px] text-[var(--ink-muted)]">
              Select a runbook to inspect its remediation steps
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
