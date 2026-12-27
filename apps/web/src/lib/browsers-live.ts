/**
 * The agents' browsers as one app-wide list: the Browser page and the button
 * above a chat show the same one.
 */

import { createSignal, onMount, type Accessor } from 'solid-js';
import {
  BROWSERS_UPDATED_EVENT,
  type BrowserOverview,
  type WaitingApprovalDto,
} from '@aidyagent/shared-types';
import { getBrowsers } from './api-browser';
import { answerApproval, useWaitingApprovals } from './approvals-live';
import { onServerEvent } from './live-events';

const [overview, setOverview] = createSignal<BrowserOverview>();
const [loadError, setLoadError] = createSignal<string>();
let refreshTimer: number | undefined;

/** Refetch the browsers (debounced across all callers). */
export function refreshBrowsers(): void {
  window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => {
    void getBrowsers()
      .then((loaded) => {
        setOverview(loaded);
        setLoadError(undefined);
      })
      .catch((err: unknown) => {
        // Keep the last known list; the next event or reconnect retries.
        setLoadError(
          err instanceof Error ? err.message : "Couldn't load the browsers",
        );
      });
  }, 150);
}

/** The agents' browsers, kept fresh while mounted. */
export function useBrowsers(): {
  overview: Accessor<BrowserOverview | undefined>;
  error: Accessor<string | undefined>;
} {
  onMount(refreshBrowsers);
  onServerEvent(BROWSERS_UPDATED_EVENT, refreshBrowsers);
  return { overview, error: loadError };
}

/** Tells the agent that what it asked for in the browser is done. */
export const finishHandover = (request: WaitingApprovalDto): Promise<void> =>
  answerApproval(request.id, 'yes', request.confirmation?.options[0]?.value);

/** Finds what an agent asked the person to do in a browser. */
export function useHandovers(): (
  browserId: string | undefined,
) => WaitingApprovalDto | undefined {
  const waiting = useWaitingApprovals();
  return (browserId) =>
    browserId === undefined
      ? undefined
      : waiting().find((request) => request.browserId === browserId);
}
