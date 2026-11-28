import { AppError } from "./validation";
import { stringValue } from "./model";

const types=["text","reading","yes/no","checkbox","photo"] as const;
export type ProcedureStep={title:string;type:typeof types[number];required:boolean};
export function procedureSteps(input:unknown):ProcedureStep[] {
  const lines=stringValue(input).split(/\r?\n/).map(row=>row.trim()).filter(Boolean);
  if(lines.length>16)throw new AppError("Use up to 16 procedure steps.");
  return lines.map(line=>{
    const [title,format,condition]=line.split("|").map(value=>value.trim());
    const type=(format||"text").toLowerCase() as ProcedureStep["type"];
    if(!title||title.length>110||!types.includes(type)||condition&&!["required","optional"].includes(condition.toLowerCase()))
      throw new AppError("Use Step | Text, Reading, Yes/No, Checkbox or Photo | Required or Optional.");
    return {title,type,required:condition?.toLowerCase()!=="optional"};
  });
}
export function procedureEntries(value:unknown):string[] {
  try {
    const parsed:unknown=typeof value==="string"?JSON.parse(value||"[]"):value;
    if(Array.isArray(parsed)&&parsed.length<=16&&parsed.every(entry=>typeof entry==="string"&&entry.length<=300))return parsed;
  }catch{}
  if(value)throw new AppError("Check the procedure step entries.");
  return [];
}
export function validateProcedureEntry(step:ProcedureStep,value:string) {
  if(!value||step.type==="text"||step.type==="photo")return true;
  if(step.type==="reading")return /^-?\d{1,9}(\.\d{1,6})?$/.test(value);
  if(step.type==="checkbox")return value==="Done";
  return ["Yes","No"].includes(value);
}
