# Tenant Maintenance: Property Maintenance and Work Order Software

Tenant Maintenance is for small property managers running executive suites, residential units or mixed portfolios. Collect tenant repair requests and photos, triage and split work orders, approve costs, dispatch staff and vendors, and track service targets, inspections, preventive work, assets and labor. It can cover the maintenance workflow teams buy Property Meld or Building Engines Prism for.

[Product overview](https://getcybergenie.com/systems/tenant-maintenance/) · [Features and screenshots](docs/FEATURES.md) · [Compare alternatives](docs/COMPARISON.md) · [Setup](docs/DEPLOY.md) · [Contribute](CONTRIBUTING.md) · [Elastic License 2.0](LICENSE)

## Set up with a coding agent

Point Codex, Claude Cowork, or another coding agent to [this GitHub repository](https://github.com/cybergenie-apps/property-maintenance-work-orders), or paste one of the prompts below. Each prompt includes the repo URL.

### Run it locally

> Use the GitHub repo at https://github.com/cybergenie-apps/property-maintenance-work-orders. Read `AGENTS.md` and follow **Run it locally** in `docs/DEPLOY.md`. Check that Node 24 and Docker are ready, start the seeded local demo, and run the local checks. Use fictional data and simulated integrations. Show me the local URL, how to sign in, and one workflow I can try.

The [local demo](docs/DEPLOY.md#run-it-locally) runs on your computer and needs no cloud accounts.

<a name="run-it-locally-or-deploy-it"></a>

<a name="deploy-it"></a>

### Deploy it to the cloud

> Use the GitHub repo at https://github.com/cybergenie-apps/property-maintenance-work-orders. Read `AGENTS.md` and follow **Deploy to the cloud** in `docs/DEPLOY.md`. Walk me through setting up Vercel for hosting, Supabase for the database and sign-in, and Resend for emailed invitations and sign-in links. Ask whether I need SMS, call forwarding, or Google sign-in before setting them up. Have me enter secrets directly in the provider settings. Verify sign-in and the main workflow with test data. Keep live integrations disabled until I approve testing them.

The documented cloud setup uses Vercel for hosting, Supabase for data and sign-in, and Resend for emailed invitations, sign-in links, and app notifications. The other services below are optional. You may need to create cloud accounts and enter credentials yourself. [Cloud setup guide](docs/DEPLOY.md#deploy-to-the-cloud)

| Service | When you need it and what the free tier covers |
| --- | --- |
| Supabase | Required for your database, sign-in and files. Free includes 500 MB of database space, 50,000 monthly active users, 5 GB of uncached egress, 1 GB of file storage and up to two active Free projects. Low-activity projects can pause after seven days. [Supabase plans](https://supabase.com/pricing) |
| Vercel | The documented host. Use Pro or Enterprise for the included five-minute cron schedule. An eligible personal, noncommercial evaluation can use Hobby with the [daily schedule](docs/DEPLOY.md#daily-scheduling-on-vercel-hobby). Hobby includes 1 million function invocations. [Hobby](https://vercel.com/docs/plans/hobby) · [Cron limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing) |
| Resend and a domain | Used for app email and the guide’s Supabase SMTP setup for sign-in links and invitations. Verify a domain you control. Free allows 100 emails/day and 3,000/month. Domain registration is separate. [Resend plans](https://resend.com/pricing?product=transactional) |
| Twilio | Optional for SMS and call forwarding. The 30-day trial lists 100 SMS and 75 call minutes for testing, with verified numbers and country restrictions. Production numbers, usage and applicable registration or carrier fees are billed. [Trial limits](https://www.twilio.com/docs/usage/trials) |
| Google OAuth | Optional for Google sign-in. Create an OAuth client in your Google Cloud project. Access follows its consent settings and the app’s user permissions. [Configuration](https://supabase.com/docs/guides/auth/social-login/auth-google) |

## Common questions

### Can I give tenants a repair request form and assign work orders to vendors?

Yes. Tenants can submit requests with photos and access details. Property teams can assign work orders, approve costs, and share progress with tenants. [See the workflow and screenshots](docs/FEATURES.md#workflow-screenshots).

### Can I try it without cloud accounts?

Yes. Run the seeded demo with Node 24, npm, and Docker. It uses fictional data and simulated integrations. [Local setup](docs/DEPLOY.md#run-it-locally)

### What do I need to self-host it?

The hosted setup uses Vercel and Supabase. The documented email setup uses Resend for invitations, sign-in links, and app email. You can run the app for your own business with no software license fee under [Elastic License 2.0](LICENSE). Hosting and provider fees may apply. [Cloud setup and account requirements](docs/DEPLOY.md#deploy-to-the-cloud)

## Managed software by Cyber Genie

Visit [Tenant Maintenance by Cyber Genie](https://getcybergenie.com/systems/tenant-maintenance/) to learn about the managed maintenance system.
