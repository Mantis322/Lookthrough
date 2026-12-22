//! Hashing shared with packages/core; see docs/architecture.md and fixtures/hash-vectors.json.
use soroban_sdk::{symbol_short, vec, xdr::ToXdr, Address, Bytes, BytesN, Env, IntoVal, Val, Vec};

use crate::types::{Leaf, Snapshot};

pub const MAX_PROOF_LEN: u32 = 32;

fn tagged_hash(env: &Env, tag: u8, body: &Bytes) -> BytesN<32> {
    let mut bytes = Bytes::from_array(env, &[tag]);
    bytes.append(body);
    env.crypto().sha256(&bytes).into()
}

pub fn leaf(env: &Env, contract: &Address, id: u64, leaf: &Leaf) -> BytesN<32> {
    let fields: Vec<Val> = vec![
        env,
        symbol_short!("LT_LEAF").into_val(env),
        contract.into_val(env),
        id.into_val(env),
        leaf.index.into_val(env),
        leaf.holder.into_val(env),
        leaf.amount.into_val(env),
        leaf.held.into_val(env),
    ];
    tagged_hash(env, 0x00, &fields.to_xdr(env))
}

pub fn node(env: &Env, a: &BytesN<32>, b: &BytesN<32>) -> BytesN<32> {
    let (low, high) = if a <= b { (a, b) } else { (b, a) };
    let mut pair = Bytes::from(low.clone());
    pair.append(&Bytes::from(high.clone()));
    tagged_hash(env, 0x01, &pair)
}

pub fn root_of(env: &Env, leaf_hash: BytesN<32>, proof: &Vec<BytesN<32>>) -> BytesN<32> {
    proof
        .iter()
        .fold(leaf_hash, |hash, sibling| node(env, &hash, &sibling))
}

pub fn attestation_message(
    env: &Env,
    contract: &Address,
    id: u64,
    snapshot: &Snapshot,
) -> BytesN<32> {
    let fields: Vec<Val> = vec![
        env,
        symbol_short!("LT_ATTEST").into_val(env),
        Bytes::from(env.ledger().network_id()).into_val(env),
        contract.into_val(env),
        id.into_val(env),
        snapshot.root.into_val(env),
        snapshot.leaf_count.into_val(env),
        snapshot.allocated.into_val(env),
        snapshot.report_hash.into_val(env),
    ];
    env.crypto().sha256(&fields.to_xdr(env)).into()
}
