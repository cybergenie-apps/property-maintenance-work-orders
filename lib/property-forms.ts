import { z } from "zod";
import { stringValue } from "./model";
import { AppError } from "./validation";

const fields=z.array(z.object({key:z.string().regex(/^q\d+$/),label:z.string().min(1).max(100),
  type:z.enum(["text","number","yes/no"]),required:z.boolean()})).max(12);
export type PropertyField=z.infer<typeof fields>[number];

export function propertyForm(template:unknown):PropertyField[] {
  const rows=stringValue(template).split(/\r?\n/).map(row=>row.trim()).filter(Boolean);
  const drafts=rows.map((line,index)=>{
    const [label,type,option]=line.split("|").map(value=>value.trim());
    if(option && !["required","optional","hidden"].includes(option.toLowerCase()))
      throw new AppError("Use Required, Optional or Hidden after the second divider.");
    return {key:"q"+index,label,type:type?.toLowerCase()||"text",required:option?.toLowerCase()==="required",hidden:option?.toLowerCase()==="hidden"};
  });
  const parsed=fields.safeParse(drafts);
  if(!parsed.success) throw new AppError("List up to twelve questions using Label | Text, Number or Yes/No | Required or Optional.");
  if(new Set(parsed.data.map(row=>row.label.toLowerCase())).size!==parsed.data.length)
    throw new AppError("Use distinct question labels.");
  return parsed.data.filter((_,index)=>!drafts[index].hidden);
}

export function savedPropertyForm(value:unknown):PropertyField[] {
  if(!value)return [];
  try {
    const result=fields.safeParse(JSON.parse(stringValue(value)));
    return result.success?result.data:[];
  }catch{return [];}
}
export function answersOf(input:unknown):Record<string,string> {
  if(!input) return {};
  if(typeof input==="string") {
    try {return answersOf(JSON.parse(input));}catch{throw new AppError("Check the additional form answers.");}
  }
  if(typeof input!=="object"||Array.isArray(input)) throw new AppError("Check the additional form answers.");
  return Object.fromEntries(Object.entries(input).filter(([key,value])=>/^q\d+$/.test(key)&&typeof value==="string"));
}

export function validatePropertyAnswers(template:PropertyField[],input:unknown,enforce:boolean) {
  const answers=answersOf(input);
  return Object.fromEntries(template.map(field=>{
    const value=answers[field.key]?.trim()??"";
    if(!value && enforce && field.required) throw new AppError(field.label+" is required.");
    if(value.length>300 ||
      (value && field.type==="number" && !/^-?\d{1,9}(\.\d{1,6})?$/.test(value)) ||
      (value && field.type==="yes/no" && !["Yes","No"].includes(value))) throw new AppError("Check the response to "+field.label+".");
    return [field.key,value];
  }));
}
