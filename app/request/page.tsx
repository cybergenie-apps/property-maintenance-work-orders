import type { Metadata } from "next";
import { PublicHeader } from "@/components/branding";
import { PublicRequest } from "@/components/public-request";
import { appOrigin } from "@/lib/database";
import { definition, defaultZone } from "@/lib/records";

export function generateMetadata():Metadata {
  const metadata:Metadata = {
    title:"Request maintenance | " + definition.title,
    description:"Report a repair at your property, attach a photo and track your maintenance request with a private link.",
  };
  try {
    metadata.alternates = {canonical:appOrigin() + "/request"};
  } catch {
    // The request form still renders on installations without a configured origin.
  }
  return metadata;
}

export default async function RequestPage({searchParams}:{searchParams:Promise<{mode?:string;pass?:string}>}) {
  const params = await searchParams;
  return <><PublicHeader/><PublicRequest initialMode={params.mode} pass={params.pass} defaultZone={defaultZone}/></>;
}
