import { admin,must } from "./database";
import { assertOperator,assertReader,recordById } from "./records";
import type { Profile } from "./model";
import { AppError } from "./validation";

export async function previewMaintenanceRule(profile:Profile,id:string) {
  assertOperator(profile);
  const db=admin();
  const rule=await recordById(db,id);
  assertReader(profile,rule);
  if(rule.kind!=="routing_rule")throw new AppError("Choose an escalation rule.");
  const [candidates,history]=await Promise.all([
    db.rpc("app_maintenance_escalation_candidates",{p_rule:id}).then(must),
    db.from("app_maintenance_rule_runs").select("ticket_id,created_at").eq("rule_id",id)
      .order("created_at",{ascending:false}).limit(30).then(must),
  ]);
  return {candidates,history};
}
