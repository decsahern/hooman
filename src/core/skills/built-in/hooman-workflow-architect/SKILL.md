---
name: hooman-workflow-architect
description: Turn plain-English requests across any business, finance, ops, HR, support, or engineering domain into validated `.hooman/workflows/<id>.yaml` playbooks with missing-connector checks, dry-run previews, and mandatory human approval gates.
---

# Hooman Workflow Architect

Use this skill whenever a non-technical operator or team member describes a recurring or multi-step automation in plain English (for example: overdue invoice follow-ups in Xero, daily Slack incident summaries, candidate pipeline briefings, customer support escalations, or executive digests).

## Operating rules

1. **Check required connectors first:** Identify which systems the workflow needs (`composio`, `google-workspace`, `microsoft-365`, `slack`, `accounting-xero`, `billing-stripe-chargebee`, `crm-pipedrive-hubspot`, `notion`, `linear`, `atlassian-twg`, `apify`).
   - If a direct connector is not configured and `composio` / `pipedream` is available, route through the universal connector hub and prompt the user to authorize via OAuth in one click.
2. **Enforce read-before-write & approval gates:**
   - Step 1 MUST run in `mode: "report-only"` to gather records, compute diffs/drafts, and surface exact proposed payloads.
   - Step 2 saves a durable `type: "artifact"` (`artifactType: "report"`) dry-run plan.
   - Any workflow that sends emails/messages, updates external CRMs/tickets, creates invoices/refunds, or pushes code MUST include an explicit `type: "approval"` gate before execution.
3. **Preview before enabling:**
   - Present the dry-run summary (detected schedule, connector status, approval checkpoint, exact YAML) before saving `.hooman/workflows/<id>.yaml`.
   - When the user works via the Cockpit UI, direct them to **Playbooks -> Build a playbook from plain English** (backed by `POST /api/workflows/draft` and `POST /api/workflows/save`).
