/**
 * Ids of next-turn rows the official QueueDock actually renders.
 * Keep the filter aligned with QueueDock: a submission already echoed in the
 * transcript is not a queue row, and pending echoes are separate list items.
 *
 * @param {{ 'next-turn'?: readonly { id?: string, source?: { kind?: string, rpcId?: string } }[] } | undefined} inbox
 * @param {readonly { placement?: string, requestId?: string }[] | undefined} pendingSubmissions
 * @returns {string[]}
 */
export function queuedTurnIds(inbox, pendingSubmissions) {
  const rows = inbox?.['next-turn'] ?? [];
  const pending = Array.isArray(pendingSubmissions) ? pendingSubmissions : [];
  const inChat = new Set(
    pending
      .filter((item) => item?.placement === 'transcript' && typeof item.requestId === 'string')
      .map((item) => item.requestId),
  );
  const queue = inChat.size === 0
    ? rows
    : rows.filter((row) => {
      const source = row?.source;
      return !source || source.kind !== 'user' || !('rpcId' in source) || !inChat.has(source.rpcId);
    });
  return queue
    .map((row) => row?.id)
    .filter((id) => typeof id === 'string' && id.length > 0);
}
