let inFlight: Promise<void> | null = null;

/**
 * Ask the server to send this account's due "Send later" messages.
 * Cheap when nothing is due. Concurrent calls share one request.
 */
export function dispatchDueScheduled(): Promise<void> {
  if (!inFlight) {
    inFlight = fetch("/api/scheduled-messages/dispatch", { method: "POST" })
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}
