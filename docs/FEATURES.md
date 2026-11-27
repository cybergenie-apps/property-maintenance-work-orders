# Tenant Maintenance features

Self-hostable requests, work orders, and vendor coordination for executive suites and small property portfolios. Start with the synthetic demo in the [deployment guide](DEPLOY.md).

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
- Public request and customer pages use access scoped to the current record. Operator staff can share an expiring link. Use the Activity tab for updates and attachments, and Customer tools for payments or queued messages where applicable.
- CSV export for each record type, CSV preview and import, and repeatable imports using an optional `import_key`. Imports are limited to 100 rows per batch and save valid rows independently.
- Operational reporting summarizes the most recent 1,000 records visible to the current workspace. Full CSV export per record type supports up to 10,000 records. Payments are in USD with operator-entered fees and taxes.
- Google sign-in per installation with Supabase email fallback. A verified Resend sender and a Linq API line enable live notifications. Use [setup](DEPLOY.md) to see each provider's steps.

## How to verify

The browser test submits a request with a photo, routes a cost through manager approval, schedules it for an assigned vendor, checks the vendor’s denial on another ticket, and verifies the completion note in the tenant portal. The database suite verifies row access and concurrent booking and reconciliation behavior. Automated tests use local Auth and database services with synthetic records, a simulated Stripe Checkout, and a local delivery queue.

The browser test verifies the target assigned at intake, a manual date override in the overdue queue, and the next-24-hours filter.

## Workflow references

[Building Engines work orders](https://www.buildingengines.com/operations/work-orders/) · [MRI Angus](https://www.mrisoftware.com/products/angus/) · [Property Meld requests](https://help.propertymeld.com/hc/en-us/articles/45827528593939-How-to-Create-Manage-and-Cancel-Meld-Requests) · [Property Meld actionable insights](https://help.propertymeld.com/hc/en-us/articles/45926700631315-Actionable-Insights-Overview) · [MaintainX work order reports](https://help.getmaintainx.com/about-work-order-reports) · [openMAINT maintenance workflow](https://docs.cmdbuild.org/docs/overview/vertical-solutions/openmaint)

The shared scope covers day-to-day first-party workflows. Vendor-operated marketplaces, live OTA and accounting sync, native mobile apps, payroll, and general-purpose website builders are separate products or integrations.
