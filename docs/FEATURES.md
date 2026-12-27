# Tenant Maintenance features

Self-hostable requests, work orders, and vendor coordination for executive suites and small property portfolios. Start with the synthetic demo in the [deployment guide](DEPLOY.md).

## Contents

- [Feature overview](#feature-overview)
- [Daily work](#daily-work)
- [Resolution targets and overdue work](#resolution-targets-and-overdue-work)
- [Workflow screenshots](#workflow-screenshots)
- [Shared features](#shared-features)
- [How to verify](#how-to-verify)
- [Workflow references](#workflow-references)
- [Property triage and assignment notices](#property-triage-and-assignment-notices)
- [Request intake and linked work orders](#request-intake-and-linked-work-orders)
- [Property teams, forms and labor](#property-teams-forms-and-labor)
- [Updated workflow screenshots](#updated-workflow-screenshots)
- [Supported features](#supported-features)

## Feature overview

- **Give tenants one place to report repairs**. Collect issue details, photos and access windows, then give the tenant a private link for progress.
- **Coordinate staff and vendors**. Triage requests, split work into orders, approve costs and assign teams, procedures and appointments.
- **Track property performance**. Review overdue and preventive work, suite and asset history, and labor and vendor charges.

## Daily work

- Set up properties and executive suites, residential units, and shared areas. Provide tenants with a public request link, photos, access preferences, and appointment windows.
- Triage urgency and category, show the property's emergency contacts, assign staff or a vendor, request estimate approval, and schedule the visit. Assigned vendors can record progress and completion. Tenants can follow a filtered timeline in their portal.
- Track assets and service history, inspection notes and follow-up work, recurring preventive plans, vendor insurance expiration, and work billed back to a tenant. Export costs for the operator's accounting workflow.
- Track open work, approvals, completed work, billable amounts, and approximate turnaround in reports.

## Resolution targets and overdue work

Under **Properties**, set a resolution target in hours for each urgency you want to track. For example, set Routine to 72 hours, Urgent to 24 hours, and Emergency to 2 hours. The clock starts with the original request and uses elapsed hours, including nights and weekends. A blank setting leaves that urgency without an automatic target.

Use **Work orders → Filter by target** to find overdue work or work due within the next 24 hours. A **Target date override** on the work order uses the end of that local date. Clear it to return to the property’s urgency-based schedule. Completed, closed, and cancelled work stay out of the deadline queues.

Property setting changes apply to new requests. If a ticket changes urgency, property, or date override, its target is recalculated from its original creation time. Older tickets get a target the next time they are saved if a property policy or date override applies.

## Workflow screenshots

These screenshots show the app in the seeded demo with fictional records.

### Maintenance overview

Property staff can spot open requests, approval queues, and upcoming visits.

![Property staff dashboard with open work orders, items awaiting approval, and the upcoming schedule](screenshots/desktop-workspace.png)

### Submit a tenant request

A tenant selects the suite or shared area, describes the issue, and can attach a photo.

![Mobile maintenance request form with suite selection and a photo upload field](screenshots/mobile-request.png)

### Review a tenant attachment

Staff can confirm the photo arrived and review the activity attached to the work order.

![Work order activity panel showing the tenant’s uploaded attachment](screenshots/request-activity.png)

### Assign and schedule the work

Once the estimate is approved, staff can assign the visit and set its time.

![Work order editor showing a scheduled repair and its assignment details](screenshots/scheduled-work-order.png)

### Show the tenant the completed repair

The tenant’s portal shows the outcome after the assigned vendor completes the work.

![Tenant portal showing the completed work order and the door closer repair note](screenshots/tenant-completion.png)

### Find overdue work orders

The overdue queue helps the property team see work that needs attention.

![Work orders filtered to an overdue door closer repair with a manual target date](screenshots/overdue-work-orders.png)

## Shared features

- Private staff workspace, date and location controls, scoped access, responsive forms, and a printable view where an operational document is useful.
- Public request and customer pages use access scoped to the current record. Operator staff can share an expiring link. Use the Activity tab for updates and attachments, and Customer tools for queued messages.
- CSV export for each record type, CSV preview and import, and repeatable imports using an optional `import_key`. Imports are limited to 100 rows per batch and save valid rows independently.
- Operational reporting summarizes the most recent 1,000 records visible to the current workspace. Full CSV export per record type supports up to 10,000 records. Cost records are in USD.
- Google sign-in per installation with Supabase email fallback. A verified Resend sender enables live email. Twilio supports consent-based SMS, delivery updates, replies on existing records, and STOP and START handling with Advanced Opt-Out. The same business number can forward incoming calls to a configured phone. Use [setup](DEPLOY.md) to see each provider's steps.

## How to verify

Run `npm run check` for lint, types, unit tests and a production build. With a fresh local Supabase database and demo seed, run `npm run test:db` and `npm run test:e2e`. See [deployment and local setup](DEPLOY.md) for the required environment. The suites use fictional records and simulated providers.

The browser suite exercises public requests and property-specific questions, vendor assignment and access, deadline queues, a work order with required photo evidence, a retried labor timer and reporting. The original request stays available to the tenant throughout.

## Workflow references

See the [comparison with other tools](COMPARISON.md) for examples of where the workflows overlap.

## Property triage and assignment notices

Open **Property triage** to review emergencies, overdue items, upcoming visits and completed work by property. Select a queue to open its work and use **Refresh** for changes made by other team members.

Assign the work order to an active team member or vendor with workspace access. The change queues an email linking to their assigned work and logs the notice on the order. Reassigning work suppresses the pending notice for the previous assignee.

## Request intake and linked work orders

Open **Maintenance requests** to review the tenant’s original request and attached photos. Accept the request and select **Create linked work order** for each job. The work orders keep independent schedules and approvals, while the tenant follows them from the original request link.

Guests get a private tracking link as soon as they submit. Staff can see the submitted contact in the request and use it for request updates while the request is unlinked. To attach a guest request to an account, confirm the current tenant and select them under **Customer**. Signed-in tenants with a current suite or property relationship have their account attached at submission. A linked work order inherits a verified account when it stays within the request's property and suite scope. Account updates and visit reminders use the verified tenant's contact details. For older public requests, staff can confirm the account by clearing **Customer**, saving, and then selecting the verified tenant. Those guests can use the original tracking link while staff confirm the account.

Attach a **Procedure** when work needs a standard set of results. The work order keeps a snapshot of the procedure selected for it. Enter results in the listed order before completion. **Work costs** can track labor, materials, and vendors against the order. **Occupancy history** stores lease dates and account references by suite.

## Property teams, forms and labor

Create a **Property team** with a lead and eligible people. Select it on a work order and add any additional assignees. Work remains attached to the original request, with assigned access for the lead and helpers. Review changes under **Activity**.

In **Properties**, define optional intake and completion questions. Enter a line per question using `Label | Text, Number or Yes/No | Required or Optional`. A request keeps its original answers when the property changes its questions. The work order validates required completion answers before it can close. A procedure can require a confirmation, reading, note, answer or photo. Choose a person from the work order assignments to own a step.

Start **Labor timer** on an assigned work order and stop it to post time at that property’s default rate. Enter other labor, vendor or materials costs in **Work costs**. The posted total is shown against the approved estimate. To download the posted entries and the approved amount, use **Download work order costs**.

In **Escalation rules**, choose a property, urgency, hours beyond the target and the person receiving the work. Preview rules and review previous action under **Escalation preview and history**. An active rule records one action per work order. Set property-specific workflow labels and display order under **Workflow labels**.

Enable preventive reminders per property and schedule an eligible visit. The tenant can choose optional email reminders on their request link and provide feedback after the request is resolved.

Use **Reports** to compare work orders completed during a date range, resolution targets, preventive work and posted costs. Rows can be exported as CSV. Start a new tenancy from the suite and record the end date before beginning an overlapping tenancy.

## Updated workflow screenshots

### Property triage

![The triage board organizes current work by property, emergency, due date and visit.](screenshots/property-triage.png)

### Property form

![The tenant can answer additional questions for the selected property.](screenshots/property-questionnaire.png)

### Work order checklist

![A completed procedure shows typed steps and its attached photo evidence.](screenshots/procedure-evidence.png)

### Operations report

Select a property, priority, and date range. The current backlog includes older requests that are still open. Posted costs follow the posting date, and labor follows the work start. Select a metric to open or export the records that produced that total. Daily trends show opened requests, completed orders, labor, and posted costs.

![The workspace shows maintenance metrics, daily trends, and records behind the posted-cost total.](screenshots/operations-report.png)

### Review a suite or tenant account

Open a **Tenant** or **Suite** and choose **View account history**. Staff can review prior occupants, lease dates, emergency contacts, insurance expiry, reported balances with their source references, and the work behind posted bill-backs. Open a linked tenancy or order for details. Property-scoped staff see history associated with their property. This view is available to staff accounts.

![A suite account shows past occupancy, emergency contact, an external invoice reference, and posted repair charges.](screenshots/tenant-account-history.png)

### Start work from an asset

Search **Assets** using the asset's name, serial number, or asset tag. Open the equipment and select **Start work order for this asset**. The work order starts with that property, area, and asset selected. Staff can review and complete the draft before saving.

![The new work order already shows the selected equipment and its property.](screenshots/asset-work-order.png)

### Sign off completed work

An owner or manager can enable **Require staff sign-off before closing work** on a property. Once the work is complete, staff with access to the property review the saved evidence, confirm the acknowledgment, and select **Sign off and close**. The activity log records the reviewer, the reviewed work order revision, the resolution, and the associated attachment references.

![A closed work order shows who signed off and which revision was reviewed.](screenshots/work-order-signoff.png)

### Set property-specific work types

An owner or manager can list up to 20 **Property work types** on a property, one per line. A tenant requesting work at a published suite can choose among that property's types. The work order inherits the request's classification. Use the list search to find requests or orders by type. If a type is retired, existing requests and their linked work retain it.

![After a tenant selects a suite, its work types appear on the request form.](screenshots/property-work-types.png)

## Supported features

- **Tenant intake and history**. Public maintenance requests, property-specific questions and work types, photos, access preferences, appointment windows, emergency and after-hours details, tenant portal activity, status and appointment reminders, completion feedback, suite and occupant history.
- **Triage and assignment**. Property triage queues, multiple linked work orders per request, urgency-based resolution targets, due-date overrides, overdue and due-soon filters, scheduled escalations with preview and history, property teams, additional assignees, staff and vendor access, assignment notifications, workflow labels.
- **Approvals and the visit**. Cost approval and visit scheduling, independently managed work orders, required property completion fields, versioned procedure checklists with readings, notes, confirmations and photos, step assignments, work completion and staff sign-off.
- **Assets and preventive work**. Asset inventory and service history, asset-to-work-order links, inspection findings and follow-up work, recurring preventive plans and notices, vendor contacts and insurance records.
- **Costs and reports**. Labor timer at the property rate, materials and vendor costs, approved estimates versus posted costs, tenant chargeback records, resolution and preventive metrics, and CSV cost and status exports.
- **Access and communication**. Private staff workspace and scoped locations and roles, invite-based Supabase email or optional Google sign-in, responsive pages, expiring customer links, activity logs, private attachments, record-level access, Resend email, consent-based two-way Twilio SMS with delivery status and STOP/START, optional forwarding to a business phone, mapped CSV previews and exports, and local provider simulation.
