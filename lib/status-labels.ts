import type { AppRecord } from "./model";
import { numberValue,stringValue } from "./model";

export function maintenanceLabels(records:AppRecord[],target:string,property:string|null) {
  return new Map(records.filter(row=>row.kind==="maintenance_label"&&row.status==="active"&&row.location_id===property&&
    row.data.target===target).map(row=>[stringValue(row.data.stage),{label:row.title,color:stringValue(row.data.color).toLowerCase(),
      order:numberValue(row.data.display_order)}]));
}
