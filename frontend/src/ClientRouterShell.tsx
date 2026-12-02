'use client';

import dynamic from 'next/dynamic';

const DynamicAppRouter = dynamic(
  () => import('@/src/AppRouter').then((mod) => mod.AppRouter),
  {
    ssr: false,
    loading: () => (
      <div className="min-h-screen bg-[var(--bg-page)]" />
    ),
  }
);

export function ClientRouterShell() {
  return <DynamicAppRouter />;
}
