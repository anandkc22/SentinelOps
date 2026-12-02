'use client';

import React from 'react';
import { MotionConfig } from 'motion/react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AppThemeProvider } from '@/src/context/ThemeContext';
import { ConsolePage } from '@/src/views/ConsolePage';
import { LandingPage } from '@/src/views/LandingPage';
import { RunbooksPage } from '@/src/views/RunbooksPage';

export function AppRouter() {
  return (
    <MotionConfig reducedMotion="user">
      <AppThemeProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/console" element={<ConsolePage />} />
            <Route path="/runbooks" element={<RunbooksPage />} />
            <Route path="*" element={<LandingPage />} />
          </Routes>
        </BrowserRouter>
      </AppThemeProvider>
    </MotionConfig>
  );
}
