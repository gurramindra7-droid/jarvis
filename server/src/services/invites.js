// Invitation state machine. Every transition is a single atomic conditional update
// (findOneAndUpdate on {_id, company, status ∈ allowed-from}), so concurrent approve / reject /
// revoke / accept requests can never both succeed or skip a state.
import crypto from 'node:crypto';
import Invite, { OPEN_INVITE_STATUSES } from '../models/Invite.js';

export const TRANSITIONS = {
  PENDING_ADMIN_APPROVAL: ['APPROVED', 'REJECTED', 'REVOKED', 'EXPIRED'],
  APPROVED: ['ACCEPTED', 'REVOKED', 'EXPIRED'],
  REJECTED: [],
  ACCEPTED: [],
  EXPIRED: [],
  REVOKED: [],
};

export const canTransition = (from, to) => Boolean(TRANSITIONS[from]?.includes(to));
const fromStatesFor = (to) => Object.keys(TRANSITIONS).filter((s) => TRANSITIONS[s].includes(to));

export const hashInviteCode = (code) => crypto.createHash('sha256').update(String(code).trim().toUpperCase()).digest('hex');

/** 12 random characters from an unambiguous alphabet (≈60 bits), formatted XXXX-XXXX-XXXX. */
export function newInviteCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 symbols: byte % 32 is unbiased
  const raw = Array.from(crypto.randomBytes(12), (b) => alphabet[b % alphabet.length]).join('');
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8)}`;
}

/**
 * Atomically move an invite to `to`. `filter` adds conditions (e.g. company, codeHash, createdBy).
 * Returns the updated invite, or null if it was not in a state that allows this transition.
 */
export async function transition(id, to, set = {}, filter = {}) {
  const from = fromStatesFor(to);
  return Invite.findOneAndUpdate(
    { _id: id, ...filter, status: { $in: from } },
    { $set: { status: to, ...set } },
    { returnDocument: 'after' }
  );
}

/** Mark open invites past their expiry as EXPIRED (lazy expiry; called before reads). */
export async function expireStale(filter = {}) {
  await Invite.updateMany({ ...filter, status: { $in: OPEN_INVITE_STATUSES }, expiresAt: { $lte: new Date() } }, { $set: { status: 'EXPIRED' } });
}
