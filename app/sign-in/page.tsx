import { PublicHeader } from "@/components/branding";
import { SignIn } from "@/components/sign-in";

export const dynamic = "force-dynamic";
export const metadata={title:"Sign in | Tenant Maintenance",description:"Sign in to your property maintenance workspace with your invited account."};

export default async function SignInPage({searchParams}:{searchParams:Promise<{expired?:string}>}) {
  return <><PublicHeader/><SignIn google={process.env.GOOGLE_SIGN_IN_ENABLED === "true"} expired={(await searchParams).expired === "1"}/></>;
}
