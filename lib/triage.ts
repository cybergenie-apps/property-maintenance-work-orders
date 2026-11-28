import { deadlineStatus } from "./deadlines";
import type { AppRecord } from "./model";
import { stringValue } from "./model";

export const triageQueues = [
  {key:"emergency", label:"Emergencies"},
  {key:"overdue", label:"Overdue"},
  {key:"upcoming", label:"Upcoming visits"},
  {key:"resolved", label:"Recently completed"},
] as const;
export type TriageQueue = typeof triageQueues[number]["key"];

export function propertyTriage(records: AppRecord[], clock: number) {
  const properties = new Map(records.filter(row => row.kind === "location").map(row => [row.id,row.title]));
  const buckets = new Map<string, Record<TriageQueue, AppRecord[]>>();
  for (const record of records) {
    if (!["ticket","request"].includes(record.kind) || !record.location_id || record.status === "cancelled") continue;
    const property = record.location_id;
    if (!buckets.has(property)) buckets.set(property, {emergency:[],overdue:[],upcoming:[],resolved:[]});
    const bucket = buckets.get(property)!;
    const completed = Date.parse(stringValue(record.data.completed_at) || record.updated_at);
    if (["completed","closed","resolved","declined"].includes(record.status)) {
      if (completed >= clock - 7 * 86400000) bucket.resolved.push(record);
      continue;
    }
    if (record.data.priority === "Emergency" && (record.kind === "request" || !record.parent_id)) bucket.emergency.push(record);
    if (deadlineStatus(record,clock) === "overdue" && (record.kind === "request" || !record.parent_id)) bucket.overdue.push(record);
    if (record.kind === "ticket" && record.starts_at && Date.parse(record.starts_at) >= clock) bucket.upcoming.push(record);
  }
  for (const property of properties.keys()) if (!buckets.has(property)) {
    buckets.set(property,{emergency:[],overdue:[],upcoming:[],resolved:[]});
  }
  return [...buckets.entries()].map(([id,items]) => ({
    id,title:properties.get(id) ?? "Assigned property",items,
  })).sort((a,b) => a.title.localeCompare(b.title));
}
