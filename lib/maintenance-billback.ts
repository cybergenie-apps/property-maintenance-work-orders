import { csvCell } from "./csv";
import { admin,must } from "./database";
import { numberValue,workCostMatches,type AppRecord,type Profile } from "./model";
import { assertOperator,assertReader,recordById,validMaintenanceIds } from "./records";
import { AppError } from "./validation";

export async function billbackCsv(profile:Profile,id:string) {
  assertOperator(profile);
  const db=admin();
  const order=await recordById(db,id);
  assertReader(profile,order);
  if(order.kind!=="ticket")throw new AppError("Choose a work order.",404);
  if(!(await validMaintenanceIds(db,[id])).has(id))throw new AppError("Review the linked property and tenant before exporting costs.",409,"RELATION");
  const query=db.from("app_records").select("*").eq("kind","work_cost").eq("status","posted").eq("parent_id",order.id);
  const expenses=(must(await (order.location_id?query.eq("location_id",order.location_id):query.is("location_id",null))
    .order("created_at").limit(1000)) as AppRecord[]).filter(row=>workCostMatches(order,row));
  const total=expenses.reduce((sum,row)=>sum+row.amount_cents,0);
  const approved=numberValue(order.data.approved_amount_cents);
  const rows:unknown[][]=[
    ["Work order","Billable","Cost type","Entry","Start","End","Posted USD","Approved USD"],
    ...expenses.map(row=>[order.title,order.data.billable===true,row.data.cost_type,row.title,row.starts_at,row.ends_at,(row.amount_cents/100).toFixed(2),""]),
    [order.title,order.data.billable===true,"Total","","","",(total/100).toFixed(2),(approved/100).toFixed(2)],
  ];
  return new Response(rows.map(row=>row.map(csvCell).join(",")).join("\r\n"),{headers:{
    "Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="work-order-costs.csv"',"Cache-Control":"no-store",
  }});
}
