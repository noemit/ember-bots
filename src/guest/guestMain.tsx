import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { TooltipProvider } from '@/components/ui/tooltip';
import '../styles.css';
import GuestApp from './GuestApp';

// Match system color scheme cleanly on the standalone guest web page.
const syncTheme = () => {
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
  document.documentElement.classList.toggle('dark', prefersDark);
};
syncTheme();
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', syncTheme);

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <React.StrictMode>
      <TooltipProvider delayDuration={300}>
        <GuestApp />
      </TooltipProvider>
    </React.StrictMode>
  );
}
