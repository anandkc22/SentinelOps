'use client';

import React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
} from 'lucide-react';
import type { ApiNotification } from '@/src/services/api';

export interface ToastItem extends ApiNotification {
  id: string;
}

interface ToastViewportProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

const EDITORIAL_EASE = [0.22, 1, 0.36, 1] as const;

function getToastStyles(variant: ToastItem['variant']) {
  switch (variant) {
    case 'error':
      return {
        border: 'border-[var(--status-danger)]/40',
        iconClass: 'text-[var(--status-danger)]',
        Icon: AlertCircle,
      };
    case 'warning':
      return {
        border: 'border-[var(--status-warn)]/40',
        iconClass: 'text-[var(--status-warn)]',
        Icon: AlertTriangle,
      };
    case 'success':
      return {
        border: 'border-[var(--status-ok)]/40',
        iconClass: 'text-[var(--status-ok)]',
        Icon: CheckCircle2,
      };
    default:
      return {
        border: 'border-[var(--border-hairline)]',
        iconClass: 'text-[var(--ink-secondary)]',
        Icon: Info,
      };
  }
}

export function ToastViewport({ toasts, onDismiss }: ToastViewportProps) {
  return (
    <div
      aria-live="polite"
      aria-label="Notifications"
      data-testid="toast-viewport"
      className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[calc(100vw-2rem)] max-w-md flex-col gap-2"
    >
      <AnimatePresence mode="popLayout" initial={false}>
        {toasts.map((toast) => {
          const { border, iconClass, Icon } = getToastStyles(toast.variant);

          return (
            <motion.div
              key={toast.id}
              layout
              initial={{ opacity: 0, y: 8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.98 }}
              transition={{ duration: 0.18, ease: EDITORIAL_EASE }}
              role={toast.variant === 'error' ? 'alert' : 'status'}
              data-testid={`toast-${toast.variant}`}
              className={`pointer-events-auto rounded-[10px] border ${border} bg-[var(--bg-paper)] p-4 shadow-[0_8px_24px_rgba(18,19,22,0.08)] dark:shadow-[0_8px_24px_rgba(0,0,0,0.45)]`}
            >
              <div className="flex items-start gap-3">
                <Icon
                  className={`mt-0.5 h-4 w-4 shrink-0 ${iconClass}`}
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-[var(--ink-primary)]">
                    {toast.title}
                  </div>
                  <p className="mt-1 text-[12px] leading-[1.55] text-[var(--ink-secondary)]">
                    {toast.message}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => onDismiss(toast.id)}
                  aria-label={`Dismiss ${toast.title} notification`}
                  className="shrink-0 rounded-[6px] p-1 text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-recess)] hover:text-[var(--ink-primary)]"
                >
                  <X className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                </button>
              </div>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
