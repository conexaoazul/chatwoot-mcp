// Adapter contract for a staged n8n Code node. No network or mutations.
// Sources must be queried by an authorized workflow; this adapter never
// infers consent, ownership, stage, or suppression from missing fields.
import { decideFollowup, classifyReceipt } from "./blueconnect-followup-decision.mjs";

const hold = reason => ({ action: "hold", reason });
const positive = v => Number.isSafeInteger(v) && v > 0;
const rel = v => Array.isArray(v) ? v[0] : v;
const epoch = v => {
  if (typeof v !== "string" || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(v)) return NaN;
  return Date.parse(v.replace(" ", "T") + "Z");
};

export function adaptSchedule(row, facts, now) {
  if (!row || !facts || !positive(row.id) || row.state !== "draft" || row.blue_followup_phase !== "prepared") return hold("invalid_managed_schedule");
  if (rel(row.company_id) !== 1 || rel(row.whatsapp_account_id) !== 1 || rel(row.template_id) !== 1446)
    return hold("unsupported_lane");
  // References below must come from an independently validated intent ledger,
  // not from mutable Odoo notes or inbound message content.
  const policy = facts.contactPolicy;
  if (policy === "do_not_contact") return {action:"cancel",reason:"do_not_contact"};
  if (policy !== "approved") return hold("contact_policy_not_approved");
  const ledger = facts.ledger;
  if (!ledger || ledger.scheduleId !== row.id || ledger.fingerprint !== row.blue_followup_key ||
      ledger.conversationId !== row.blue_followup_conversation_id ||
      ledger.expiresAt !== epoch(row.blue_followup_expires_at) ||
      ledger.leadId !== rel(row.lead_id) || ledger.partnerId !== rel(row.partner_id) ||
      !positive(ledger.leadId) || !positive(ledger.partnerId) ||
      !positive(ledger.conversationId) || ledger.dueAt !== epoch(row.scheduled_date))
    return hold("ledger_identity");
  const decision = decideFollowup({
    accountId:64, inboxId:351, companyId:1, waAccountId:1,
    template:"bc_retomada_atendimento_v1", scheduleId:row.id,
    conversationId:ledger.conversationId, fingerprint:ledger.fingerprint,
    dueAt:ledger.dueAt, expiresAt:ledger.expiresAt,
  }, facts.evidence, now);
  if (decision.action !== "claim") return decision;
  return { ...decision, scheduleId:row.id, externalId:"bcsched-"+row.id,
    next:"atomic_claim_required" };
}

export function reconcileTransport(requests, responses) {
  if (!Array.isArray(requests) || !Array.isArray(responses)) return [];
  // Never use item index as identity. Missing correlation, duplicates or
  // inconsistent identifiers must hold; unknown is not a resend instruction.
  const requestCounts = new Map();
  const responseMap = new Map();
  for (const req of requests) {
    requestCounts.set(req?.externalId, (requestCounts.get(req?.externalId) ?? 0)+1);
  }
  for (const res of responses) {
    const key=res?.externalId;
    responseMap.set(key,[...(responseMap.get(key)??[]),res]);
  }
  return requests.map(req => {
    const key=req?.externalId, matches=responseMap.get(key)??[];
    const result = !positive(req?.scheduleId) || key !== "bcsched-"+req.scheduleId ||
      requestCounts.get(key)!==1 || matches.length!==1
      ? hold("missing_or_duplicate_correlation")
      : classifyReceipt(req,matches[0]);
    return { scheduleId:req?.scheduleId, externalId:key, ...result };
  });
}
