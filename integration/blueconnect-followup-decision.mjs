// Pure decision layer for the existing BlueConnect dispatcher. No network,
// no secrets, no writes. Inputs must be collected by authorized adapters.
// This is not an authorization source or an atomic reservation implementation.
const required = ["identity","consent","unblocked","templateApproved","frequencyClear","noOtherSchedule","conversationOpen","sameStage","noNewInbound","noNewOutbound","noHumanHandling","authorizedScope"];
const id = x => Number.isSafeInteger(x) && x > 0;
const hold = reason => ({ action: "hold", reason });
const cancel = reason => ({ action: "cancel", reason });
export function decideFollowup(intent, evidence, now) {
  if (!intent || !evidence || !Number.isFinite(now)) return hold("invalid_input");
  if (intent.accountId !== 64 || intent.inboxId !== 351 || intent.companyId !== 1 ||
      intent.waAccountId !== 1 || !id(intent.scheduleId) || !id(intent.conversationId) ||
      intent.template !== "bc_retomada_atendimento_v1") return hold("scope_mismatch");
  if (evidence.scheduleId !== intent.scheduleId || evidence.conversationId !== intent.conversationId ||
      evidence.accountId !== intent.accountId || evidence.inboxId !== intent.inboxId ||
      evidence.fingerprint !== intent.fingerprint || typeof intent.fingerprint !== "string" ||
      !intent.fingerprint.trim()) return hold("evidence_mismatch");
  if (!Number.isFinite(intent.dueAt) || !Number.isFinite(intent.expiresAt) ||
      intent.expiresAt <= intent.dueAt) return hold("invalid_window");
  if (now >= intent.expiresAt) return cancel("expired");
  if (now < intent.dueAt) return hold("not_due");
  // Evidence must be fresh and explicit; adapter never converts unknown to true.
  if (!Number.isFinite(evidence.checkedAt) || evidence.checkedAt > now ||
      now - evidence.checkedAt > 60_000) return hold("stale_evidence");
  for (const key of ["unblocked","consent","conversationOpen","sameStage","noNewInbound","noNewOutbound","noHumanHandling"]) {
    if (evidence[key] === false) return cancel(key);
  }
  for (const key of required) if (evidence[key] !== true) return hold(key);
  // Only existing dispatcher calendar. A separately approved exception must
  // be implemented by a policy adapter in a later release; no weekend override.
  const parts = new Intl.DateTimeFormat("en-US",{timeZone:"America/Sao_Paulo",weekday:"short",hour:"2-digit",hourCycle:"h23"}).formatToParts(new Date(now));
  const day = parts.find(p=>p.type==="weekday")?.value;
  const hour = Number(parts.find(p=>p.type==="hour")?.value);
  if (!day || ["Sat","Sun"].includes(day) || !Number.isFinite(hour) || hour < 8 || hour >= 18)
    return hold("business_hours");
  return { action: "claim", reason: "eligible", fingerprint: intent.fingerprint };
}

export function classifyReceipt(expected, response) {
  // Pair by stable identity from the transport adapter, never array position.
  if (!expected || !response || !id(expected.scheduleId) ||
      typeof expected.externalId !== "string" || !expected.externalId ||
      response.scheduleId !== expected.scheduleId ||
      response.externalId !== expected.externalId) return hold("receipt_correlation");
  const b = response.body || {};
  if (response.http === 202 && b.status === "accepted_by_meta" &&
      typeof b.provider_message_id === "string" && b.provider_message_id.startsWith("wamid.") &&
      b.provider_message_id.length > 6) {
    return {action:"persist_accepted",providerId:b.provider_message_id};
  }
  if (response.http === 200 && b.code === "RECENTLY_SENT") return cancel("recently_sent");
  if (response.http === 422 && b.code === "RECIPIENT_SUPPRESSED") return cancel("opt_out");
  if (response.http === 429) return hold("rate_limit_recheck_expiry");
  if (response.http === 409) return hold("duplicate_reconcile_original_receipt");
  return hold("unknown_provider_outcome");
}
