import { csvCell } from "./csv";
import { admin,must } from "./database";
import { numberValue,type AppRecord,type Profile } from "./model";
import { assertOperator,assertReader,recordById } from "./records";
import { AppError } from "./validation";

export async function billbackCsv(profile:Profile,id:string) {
  assertOperator(profile);
  const db=admin();
  const order=await recordById(db,id);
  assertReader(profile,order);
  if(order.kind!=="ticket")throw new AppError("Choose a work order.",404);
  const expenses=must(await db.from("app_records").select("*").eq("kind","work_cost").eq("status","posted")
    .eq("parent_id",order.id).order("created_at").limit(1000)) as AppRecord[];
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
