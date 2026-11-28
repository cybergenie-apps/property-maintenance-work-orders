import { AppError } from "./validation";

export function maintenanceWorkTypes(input:unknown) {
  if(typeof input!=="string")return [];
  const rows=input.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  if(rows.length>20||rows.some(row=>row.length>72)||new Set(rows.map(row=>row.toLowerCase())).size!==rows.length)
    throw new AppError("Use up to 20 distinct work types, one per line and no more than 72 characters each.");
  return rows;
}
