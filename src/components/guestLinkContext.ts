import * as React from 'react';

export type GuestLinkContextValue = {
  /** Pre-fill (never auto-send) the guest composer with a prompt and focus it. */
  prefillPrompt: (text: string) => void;
};

/**
 * Provided ONLY inside the shared guest view (`GuestApp`). Always `null` on Ember desktop,
 * so desktop `Markdown` and `Linkify` keep identical behavior with zero overhead.
 */
export const GuestLinkContext = React.createContext<GuestLinkContextValue | null>(null);

export const useGuestLinks = (): GuestLinkContextValue | null => React.useContext(GuestLinkContext);
