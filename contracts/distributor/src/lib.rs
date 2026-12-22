#![no_std]
//! Dividend distributor: issuers fund a payout, holders collect it against a Merkle snapshot.
//! No admin and no upgrade path.

mod events;
mod merkle;
mod storage;
#[cfg(test)]
mod test;
mod types;

use soroban_sdk::{
    contract, contractimpl, token, vec, Address, Bytes, BytesN, Env, IntoVal, MuxedAddress, Vec,
};

pub use events::{Announced, Attested, Cancelled, HeldResolved, Paid, Published, Reclaimed};
use storage::Stored;
pub use types::{Distribution, Error, Leaf, Snapshot, Status};

const ATTEST_CONTEXT: &[u8] = b"lookthrough/v1";

#[contract]
pub struct Distributor;

#[contractimpl]
impl Distributor {
    /// Creates a distribution and pulls `total` of `payout` from the issuer.
    #[allow(clippy::too_many_arguments)]
    pub fn announce(
        env: Env,
        issuer: Address,
        asset: Address,
        payout: Address,
        total: i128,
        record_ledger: u32,
        review_secs: u64,
        claim_deadline: u64,
        attestor: Option<BytesN<1952>>,
    ) -> Result<u64, Error> {
        issuer.require_auth();
        if total <= 0 {
            return Err(Error::InvalidTotal);
        }
        if record_ledger < env.ledger().sequence() {
            return Err(Error::InvalidRecordLedger);
        }
        check_review_fits(&env, review_secs, claim_deadline)?;

        let id = storage::create(
            &env,
            Distribution {
                issuer: issuer.clone(),
                asset: asset.clone(),
                payout: payout.clone(),
                total,
                record_ledger,
                review_secs,
                claim_deadline,
                attestor,
                parent: None,
                snapshot: None,
                attested: false,
                paid: 0,
                cancelled: false,
                reclaimed: false,
            },
        );

        let contract = env.current_contract_address();
        let token = token::TokenClient::new(&env, &payout);
        let before = token.balance(&contract);
        token.transfer(&issuer, &contract, &total);
        if token.balance(&contract).checked_sub(before) != Some(total) {
            return Err(Error::TransferMismatch);
        }

        Announced {
            id,
            issuer,
            asset,
            payout,
            total,
            record_ledger,
            review_secs,
            claim_deadline,
        }
        .publish(&env);
        Ok(id)
    }

    /// Refunds everything, only before the record ledger has passed.
    pub fn cancel(env: Env, id: u64) -> Result<(), Error> {
        let mut stored = storage::load(&env, id)?;
        stored.distribution.issuer.require_auth();
        if stored.distribution.parent.is_some() {
            return Err(Error::HasParent);
        }
        if status_of(&env, &stored) != Status::AwaitingRecord {
            return Err(Error::WrongStatus);
        }
        stored.distribution.cancelled = true;
        storage::save(&env, id, &stored);

        let d = stored.distribution;
        Cancelled {
            id,
            refunded: d.total,
        }
        .publish(&env);
        send(&env, &d.payout, &d.issuer, d.total);
        Ok(())
    }

    /// Sets the snapshot. Repeatable until claims open; each call restarts review and attestation.
    pub fn publish(
        env: Env,
        id: u64,
        root: BytesN<32>,
        leaf_count: u32,
        allocated: i128,
        report_hash: BytesN<32>,
    ) -> Result<(), Error> {
        let mut stored = storage::load(&env, id)?;
        stored.distribution.issuer.require_auth();
        let status = status_of(&env, &stored);
        if !matches!(
            status,
            Status::AwaitingSnapshot | Status::AwaitingAttestation | Status::InReview
        ) || stored.distribution.paid != 0
        {
            return Err(Error::WrongStatus);
        }
        let d = &mut stored.distribution;
        if allocated <= 0 || allocated > d.total {
            return Err(Error::InvalidAllocation);
        }
        if leaf_count == 0 {
            return Err(Error::InvalidLeafCount);
        }
        let opens_at = check_review_fits(&env, d.review_secs, d.claim_deadline)?;
        d.snapshot = Snapshot {
            root: root.clone(),
            leaf_count,
            allocated,
            report_hash: report_hash.clone(),
            opens_at,
        }
        .to_map(&env);
        d.attested = false;
        storage::save(&env, id, &stored);

        Published {
            id,
            root,
            leaf_count,
            allocated,
            report_hash,
            opens_at,
        }
        .publish(&env);
        Ok(())
    }

    /// Anyone may submit the attestor's ML-DSA-65 signature. An invalid signature traps.
    pub fn attest(env: Env, id: u64, signature: BytesN<3309>) -> Result<(), Error> {
        let mut stored = storage::load(&env, id)?;
        let key = storage::attestor(&env, id).ok_or(Error::NoAttestor)?;
        let snapshot = stored
            .distribution
            .snapshot(&env)
            .ok_or(Error::NoSnapshot)?;
        if status_of(&env, &stored) != Status::AwaitingAttestation {
            return Err(Error::WrongStatus);
        }
        let message =
            merkle::attestation_message(&env, &env.current_contract_address(), id, &snapshot);
        env.crypto().ml_dsa_65_verify(
            &key,
            &message.into(),
            &signature,
            &Bytes::from_slice(&env, ATTEST_CONTEXT),
        );
        stored.distribution.attested = true;
        storage::save(&env, id, &stored);
        Attested { id }.publish(&env);
        Ok(())
    }

    /// The holder collects, optionally into a muxed sub-account or opening the trustline first.
    pub fn claim(
        env: Env,
        id: u64,
        leaf: Leaf,
        proof: Vec<BytesN<32>>,
        to: MuxedAddress,
        open_trustline: bool,
    ) -> Result<(), Error> {
        leaf.holder.require_auth();
        if open_trustline && to.address() != leaf.holder {
            return Err(Error::InvalidRecipient);
        }
        pay(&env, id, &leaf, &proof, to, open_trustline, false)
    }

    /// Anyone delivers a leaf straight to its holder.
    pub fn push(env: Env, id: u64, leaf: Leaf, proof: Vec<BytesN<32>>) -> Result<(), Error> {
        if leaf.held {
            return Err(Error::LeafHeld);
        }
        let to = MuxedAddress::from(&leaf.holder);
        pay(&env, id, &leaf, &proof, to, false, true)
    }

    /// Moves a held leaf's amount into a child distribution for a follow-up snapshot.
    pub fn resolve_held(
        env: Env,
        id: u64,
        leaf: Leaf,
        proof: Vec<BytesN<32>>,
    ) -> Result<u64, Error> {
        let mut stored = storage::load(&env, id)?;
        stored.distribution.issuer.require_auth();
        if !leaf.held {
            return Err(Error::LeafNotHeld);
        }
        spend(&env, id, &mut stored, &leaf, &proof)?;
        let d = stored.distribution;
        // A child that can no longer be published would only strip the holder's right to claim.
        check_review_fits(&env, d.review_secs, d.claim_deadline)?;

        let child = storage::create(
            &env,
            Distribution {
                total: leaf.amount,
                attestor: storage::attestor(&env, id),
                parent: Some(vec![&env, id.into_val(&env), leaf.index.into_val(&env)]),
                snapshot: None,
                attested: false,
                paid: 0,
                ..d
            },
        );
        HeldResolved {
            id,
            index: leaf.index,
            holder: leaf.holder,
            amount: leaf.amount,
            child,
        }
        .publish(&env);
        Ok(child)
    }

    /// After the deadline, returns whatever was not paid to the issuer.
    pub fn reclaim(env: Env, id: u64) -> Result<(), Error> {
        let mut stored = storage::load(&env, id)?;
        stored.distribution.issuer.require_auth();
        if status_of(&env, &stored) != Status::Expired {
            return Err(Error::WrongStatus);
        }
        stored.distribution.reclaimed = true;
        storage::save(&env, id, &stored);

        let d = stored.distribution;
        let amount = d.total - d.paid;
        Reclaimed { id, amount }.publish(&env);
        send(&env, &d.payout, &d.issuer, amount);
        Ok(())
    }

    pub fn get(env: Env, id: u64) -> Result<Distribution, Error> {
        let mut d = storage::load(&env, id)?.distribution;
        d.attestor = storage::attestor(&env, id);
        Ok(d)
    }

    pub fn status(env: Env, id: u64) -> Result<Status, Error> {
        Ok(status_of(&env, &storage::load(&env, id)?))
    }

    pub fn count(env: Env) -> u64 {
        storage::count(&env)
    }

    pub fn is_spent(env: Env, id: u64, index: u32) -> bool {
        storage::is_spent(&env, id, index)
    }

    pub fn attestation_message(env: Env, id: u64) -> Result<BytesN<32>, Error> {
        let snapshot = storage::load(&env, id)?
            .distribution
            .snapshot(&env)
            .ok_or(Error::NoSnapshot)?;
        let contract = env.current_contract_address();
        Ok(merkle::attestation_message(&env, &contract, id, &snapshot))
    }

    pub fn leaf_hash(env: Env, id: u64, leaf: Leaf) -> BytesN<32> {
        merkle::leaf(&env, &env.current_contract_address(), id, &leaf)
    }
}

/// The single definition of a distribution's state; every guard derives from it.
fn status_of(env: &Env, stored: &Stored) -> Status {
    let d = &stored.distribution;
    if d.cancelled {
        return Status::Cancelled;
    }
    if d.reclaimed {
        return Status::Reclaimed;
    }
    let now = env.ledger().timestamp();
    if now > d.claim_deadline {
        return Status::Expired;
    }
    match d.snapshot(env) {
        None if env.ledger().sequence() <= d.record_ledger => Status::AwaitingRecord,
        None => Status::AwaitingSnapshot,
        Some(_) if stored.has_attestor && !d.attested => Status::AwaitingAttestation,
        Some(s) if now < s.opens_at => Status::InReview,
        Some(_) => Status::Open,
    }
}

/// A review starting now must end strictly before the deadline; returns when it ends.
fn check_review_fits(env: &Env, review_secs: u64, claim_deadline: u64) -> Result<u64, Error> {
    env.ledger()
        .timestamp()
        .checked_add(review_secs)
        .filter(|end| *end < claim_deadline)
        .ok_or(Error::InvalidDeadline)
}

/// Checks a leaf against an open snapshot, marks it spent and counts it as paid.
fn spend(
    env: &Env,
    id: u64,
    stored: &mut Stored,
    leaf: &Leaf,
    proof: &Vec<BytesN<32>>,
) -> Result<(), Error> {
    if status_of(env, stored) != Status::Open {
        return Err(Error::WrongStatus);
    }
    let d = &mut stored.distribution;
    let snapshot = d.snapshot(env).ok_or(Error::NoSnapshot)?;
    if leaf.index >= snapshot.leaf_count || leaf.amount <= 0 {
        return Err(Error::InvalidLeaf);
    }
    if proof.len() > merkle::MAX_PROOF_LEN {
        return Err(Error::ProofTooLong);
    }
    let hash = merkle::leaf(env, &env.current_contract_address(), id, leaf);
    if merkle::root_of(env, hash, proof) != snapshot.root {
        return Err(Error::InvalidProof);
    }
    if storage::is_spent(env, id, leaf.index) {
        return Err(Error::AlreadySpent);
    }
    d.paid = d
        .paid
        .checked_add(leaf.amount)
        .filter(|paid| *paid <= snapshot.allocated)
        .ok_or(Error::OverAllocated)?;
    storage::set_spent(env, id, leaf.index);
    storage::save(env, id, stored);
    Ok(())
}

fn pay(
    env: &Env,
    id: u64,
    leaf: &Leaf,
    proof: &Vec<BytesN<32>>,
    to: MuxedAddress,
    open_trustline: bool,
    pushed: bool,
) -> Result<(), Error> {
    // Paying ourselves would leave tokens no distribution accounts for.
    if to.address() == env.current_contract_address() {
        return Err(Error::InvalidRecipient);
    }
    let mut stored = storage::load(env, id)?;
    spend(env, id, &mut stored, leaf, proof)?;
    let payout = stored.distribution.payout;

    Paid {
        id,
        holder: leaf.holder.clone(),
        to: to.clone(),
        amount: leaf.amount,
        index: leaf.index,
        pushed,
    }
    .publish(env);
    if open_trustline {
        token::StellarAssetClient::new(env, &payout).trust(&leaf.holder);
    }
    send(env, &payout, to, leaf.amount);
    Ok(())
}

fn send(env: &Env, payout: &Address, to: impl Into<MuxedAddress>, amount: i128) {
    token::TokenClient::new(env, payout).transfer(&env.current_contract_address(), to, &amount);
}
