import { PublicHeader } from "@/components/branding";
import { PublicRequest } from "@/components/public-request";
import { defaultZone } from "@/lib/records";

export const metadata={title:"Request maintenance | Tenant Maintenance",description:"Choose your suite or shared area, describe the issue and submit a maintenance request."};

export default async function RequestPage({searchParams}:{searchParams:Promise<{mode?:string;pass?:string}>}) {
  const params = await searchParams;
  return <><PublicHeader/><PublicRequest initialMode={params.mode} pass={params.pass} defaultZone={defaultZone}/></>;
}
