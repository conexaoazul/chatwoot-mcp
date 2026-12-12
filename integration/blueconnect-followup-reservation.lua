-- BlueConnect follow-up reservation contract. One Redis hash per canonical
-- intent fingerprint (SHA-256 hex), no automatic expiry or retry.
-- The caller MUST first persist the canonical intent in the Odoo ledger,
-- validate all policies and normalize/hash the fingerprint outside Redis.
-- This script does not dispatch, authorize, or establish durable exactly-once.
-- KEYS[1] = blueconnect:followup:v1:<sha256>
-- ARGV = action, owner_nonce, schedule_id, timestamp_ms, provider_id (optional)
local key = KEYS[1]
local action, owner, sid, now, provider = ARGV[1], ARGV[2], ARGV[3], ARGV[4], ARGV[5] or ''
local prefix = 'blueconnect:followup:v1:'
if #KEYS ~= 1 or string.sub(key,1,#prefix) ~= prefix or
   #key ~= #prefix + 64 or not string.match(string.sub(key,#prefix+1),'^[0-9a-f]+$') or
   not owner or #owner < 16 or #owner > 128 or not string.match(owner,'^[%w_%-]+$') or
   not sid or not string.match(sid,'^[1-9]%d*$') or
   not now or not string.match(now,'^%d+$') then
  return {'hold','invalid_input'}
end
if action == 'claim' then
  if redis.call('EXISTS',key) == 1 then
    return {'hold',redis.call('HGET',key,'state') or 'unknown'}
  end
  redis.call('HSET',key,'state','claimed','owner',owner,'schedule_id',sid,
    'claimed_at',now,'updated_at',now)
  return {'claimed','new'}
end
if action ~= 'accepted' and action ~= 'unknown' and action ~= 'cancelled' then
  return {'hold','invalid_action'}
end
if redis.call('EXISTS',key) == 0 then return {'hold','missing_claim'} end
if redis.call('HGET',key,'owner') ~= owner or redis.call('HGET',key,'schedule_id') ~= sid then
  return {'hold','ownership_mismatch'}
end
local state = redis.call('HGET',key,'state')
if state == action then
  if action == 'accepted' and redis.call('HGET',key,'provider_id') ~= provider then
    return {'hold','receipt_conflict'}
  end
  return {'hold','already_recorded'}
end
-- Unknown may later be reconciled with a proven receipt, not re-claimed.
-- Cancellation is valid only when an authorized adapter proves no send occurred.
if state ~= 'claimed' and not (state == 'unknown' and action == 'accepted') then
  return {'hold','terminal_or_unknown_state'}
end
if action == 'accepted' and
   (string.sub(provider,1,6) ~= 'wamid.' or #provider <= 6 or #provider > 512) then
  return {'hold','missing_receipt'}
end
redis.call('HSET',key,'state',action,'updated_at',now)
if action == 'accepted' then redis.call('HSET',key,'provider_id',provider) end
return {action,'recorded'}
