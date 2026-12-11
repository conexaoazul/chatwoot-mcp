# BlueConnect hybrid follow-up contract — 2026-12-11
Status: PROPOSED / NO DEPLOY / NO SEND. Existing Guardian permissions unchanged.

## Ownership and transport
- Odoo `bitconn.whatsapp.schedule` is the canonical intent and CRM-linked schedule for BlueConnect managed commercial follow-ups. Do not create a second active schedule in Chatwoot for the same intent.
- MágicaChat/StackLab 2.9.9-ca3 supplies conversation, inbox, inbound/outbound chronology, current status, block flag, Kanban stage, approved template catalogue and window forecast. The native scheduled-message API is supported, but for the managed BlueConnect lane it is not an alternate transport when the canonical dispatcher is blocked.
- n8n F9ebtDRd1hHIq4Bs is the existing dispatcher; zqJqLhut9DGZ61Yg is the existing Meta gateway with Redis suppression, recent-contact, quota and idempotency checks. Retain these; do not create another cron, worker or independent sender. No direct Meta call from a Guardian.
- The existing native UI remains suitable for its authorized independent use cases. To unify a managed follow-up created in that UI, a future bridge must register only an Odoo intent, not an executable native scheduled message. Do not mirror pending schedules as executable records; show a read-only projection/link and provider status instead.

## Verified evidence
- Runtime rails/sidekiq: ghcr.io/conexaoazul/kanban:v2.9.9-ca3. Controller accepts nested scheduled_message, template_params, conditions; model has conversation_open/no_contact_reply/same_kanban_stage and rejects wrong inbox. Job locks a single scheduled record; this is NOT cross-transport dedupe and does not prove global opt-out/frequency.
- Odoo template 1446: bc_retomada_atendimento_v1, approved, active, pt_BR, company 1 Conexão Azul Digital, whatsapp account 1 BlueConnect, Meta template 2384192775664099 (readback 2026-12-11). Revalidate at send time, correlate WABA and number independently; Chatwoot account 64 is not Odoo account 1.
- Existing dispatcher runs every 2 minutes, weekdays 08:00–17:59 BRT. Preserve that policy until approved, bounded change. A Saturday request is not permission to route around the gateway. A future exception needs exact date/time, authorized intent IDs, max 3, no recurrence, audit, expiry, final preflight and default deny; separate QA + explicit deployment GO.
- Current dispatcher maps HTTP 409 to sent without a receipt and associates results by array index. Correct these before broadening: use stable schedule/external ID on each item; 409 = unknown/reconcile unless original provider receipt proven; 429 = defer within approved expiry; provider 202 = accepted, not delivered.

## Intent, gates and lifecycle
Canonical fingerprint derived from company, WA account, normalized recipient (hash in logs), purpose, business reference, template, time bucket. Store conversation display ID/account/inbox, inbound/outbound watermarks, intended Kanban item/stage, evidence of consent, source, author, policy version and expiry. Do not use arbitrary text in notes to grant permissions.
1. Prepare Odoo draft, resolve exact partner/lead and phone, account 64/inbox 351 ↔ Odoo company/account ↔ Meta number. Read back. Validate template category, parameters and opt-out. No writes on other tenants.
2. Promote only with authorized scope and verified draft. At send time re-read MágicaChat public messages, status, block flags, approval, opt-out, stage and human/agent ownership; if already adequately handled, new inbound/outbound, stale or unknown evidence, cancel/hold rather than send. Native conditions are inspiration for these rules, not a substitute for runtime preflight.
3. Acquire one cross-channel atomic intent claim and check existing native schedules and Odoo/provider history. Only gateway may send. Redis lock alone does not prove exactly once after ambiguous provider response; reserve durably, reconcile receipt before retry. Timeout/unknown = hold.
4. Persist receipt/provider ID on Odoo intent and correlate webhook via tenant + WABA + phone_number_id + WAMID. Separate accepted, delivered, read, replied, failed, skipped, cancelled and unknown; never claim sent on an unproven 409. Preserve out-of-order events.
5. Surface outcome in MágicaChat using read-only projection or idempotent private note after receipt; no fake public echo. CRM measures actual reply, meeting and conversion, not message count. Amanda signs only authorized templates as virtual assistant.

## QA / release gates
Mock tests: matching mapping, wrong tenant/inbox/WA account, unapproved or mismatched template, blocked/unknown consent, new inbound, human reply, stage change, existing native schedule, concurrent claim, provider timeout, 409 with/without receipt, 429, weekend without exception/expired exception. Synthetic fixtures only.
Integration QA: Odoo draft/readback, real sandbox account, n8n per-item correlation, Redis atomic reservation under race, Meta receipt and webhook replay, no duplicate transport, private-note-only retry. No customer send in QA. CODE → CI → ARTIFACT → QA → explicit GO → bounded pilot → runtime readback.
No feature flag enablement, workflow publication, production configuration or changes to existing customer records authorized by this PR.
