import type { AppRecord } from "./model";
import { stringValue } from "./model";

export function deadlineStatus(ticket: Pick<AppRecord,"data"|"status">, now: number) {
  if (["completed", "closed", "cancelled", "resolved", "declined"].includes(ticket.status)) return "resolved";
  const target = Date.parse(stringValue(ticket.data.resolution_due_at));
  if (!Number.isFinite(target)) return "no_target";
  if (target <= now) return "overdue";
  return target - now <= 24 * 60 * 60 * 1000 ? "due_soon" : "later";
}
