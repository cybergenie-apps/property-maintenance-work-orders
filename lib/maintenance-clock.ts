import { z } from "zod";
import { admin,must } from "./database";
import type { Profile } from "./model";
import { assertReader,recordById } from "./records";
import { AppError,parse,uuid } from "./validation";

async function context(profile:Profile,id:string) {
  const db=admin();
  const order=await recordById(db,id);
  assertReader(profile,order);
  if(profile.role==="customer"||order.kind!=="ticket") throw new AppError("Choose an assigned work order.",403);
  return db;
}
export async function readWorkTimer(profile:Profile,id:string) {
  const db=await context(profile,id);
  return must(await db.from("app_maintenance_timers").select("id,ticket_id,started_at,stopped_at")
    .eq("ticket_id",id).eq("worker_id",profile.id).is("stopped_at",null).maybeSingle());
}
export async function workTimer(profile:Profile,input:unknown) {
  const body=parse(z.object({id:uuid,request:uuid,action:z.enum(["start","stop"])}),input);
  const db=await context(profile,body.id);
  const result=must(await db.rpc("app_maintenance_clock",{p_actor:profile.id,p_ticket:body.id,p_key:body.request,p_action:body.action}));
  return {id:result.id,started_at:result.started_at,stopped_at:result.stopped_at,recovery:!!result.stopped_at&&!result.cost_id};
}
