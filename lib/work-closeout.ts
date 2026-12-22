import { admin } from "./database";
import type { Profile } from "./model";
import { publishUpdates } from "./operations";
import { assertOperator,assertReader,prepareRecord,recordById,writePrepared } from "./records";
import { AppError } from "./validation";

export async function signWorkCloseout(profile:Profile,id:string,version:number) {
  assertOperator(profile);
  const db=admin();
  const row=await recordById(db,id);
  assertReader(profile,row);
  if(row.version!==version)throw new AppError("Reopen this work order before approving it.",409,"STALE");
  if(row.kind!=="ticket"||row.status!=="completed")throw new AppError("Choose completed work to sign off.",409,"SIGNOFF");
  const prepared=await prepareRecord(db,{id,version,kind:"ticket",title:row.title,status:"closed"},row,profile);
  const saved=await writePrepared(db,prepared,profile,{origin:"signed_work_closeout"});
  await publishUpdates(saved,row,profile);
  return saved;
}
