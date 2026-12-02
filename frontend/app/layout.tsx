import type { Metadata } from 'next';
import { JetBrains_Mono, Schibsted_Grotesk } from 'next/font/google';
import './globals.css';

const schibstedGrotesk = Schibsted_Grotesk({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-sans-grotesk',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'SentinelOps · Incident Copilot',
  description:
    'Autonomous incident triage and remediation copilot with live LangGraph execution traces, runbook grounding, and human-in-the-loop approval gates.',
  openGraph: {
    title: 'SentinelOps · Incident Copilot',
    description:
      'Autonomous incident triage and remediation copilot with live LangGraph execution traces, runbook grounding, and human-in-the-loop approval gates.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'SentinelOps · Incident Copilot',
    description:
      'Autonomous incident triage and remediation copilot with live LangGraph execution traces, runbook grounding, and human-in-the-loop approval gates.',
  },
};

const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('sentinelops-theme');if(t==='dark'){document.documentElement.classList.add('dark');}else{document.documentElement.classList.remove('dark');}}catch(e){}})();`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${schibstedGrotesk.variable} ${jetbrainsMono.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body
        suppressHydrationWarning
        className="font-sans antialiased bg-[var(--bg-page)] text-[var(--ink-primary)]"
      >
        {children}
      </body>
    </html>
  );
}
