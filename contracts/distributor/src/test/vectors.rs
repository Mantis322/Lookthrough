//! fixtures/hash-vectors.json, shared with packages/core. Regenerate with UPDATE_VECTORS=1.
use serde_json::{json, Value};
use soroban_sdk::{xdr, Address, Bytes, BytesN, Env, TryFromVal};
use std::{format, string::String, string::ToString};

use super::*;
use crate::{Leaf, Snapshot};

const ID: u64 = 7;
const PATH: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../fixtures/hash-vectors.json"
);

fn hex(bytes: impl IntoIterator<Item = u8>) -> String {
    bytes.into_iter().map(|b| format!("{b:02x}")).collect()
}

fn address(env: &Env, address: xdr::ScAddress) -> Address {
    Address::try_from_val(env, &address).unwrap()
}

fn account(env: &Env, n: u8) -> Address {
    let key = xdr::PublicKey::PublicKeyTypeEd25519(xdr::Uint256([n; 32]));
    address(env, xdr::ScAddress::Account(xdr::AccountId(key)))
}

fn contract(env: &Env, n: u8) -> Address {
    let id = xdr::ContractId(xdr::Hash([n; 32]));
    address(env, xdr::ScAddress::Contract(id))
}

fn strkey(address: &Address) -> String {
    address.to_string().to_string()
}

fn leaves(env: &Env) -> [Leaf; 5] {
    let leaf = |index, holder, amount, held| Leaf {
        index,
        holder,
        amount,
        held,
    };
    [
        leaf(0, account(env, 1), 500, false),
        leaf(1, account(env, 2), 300, false),
        leaf(2, contract(env, 3), 200, false),
        leaf(3, account(env, 4), (1 << 64) + 12345, false),
        leaf(4, contract(env, 5), 1, true),
    ]
}

fn leaf_json(leaf: &Leaf, hash: &BytesN<32>) -> Value {
    json!({
        "index": leaf.index,
        "holder": strkey(&leaf.holder),
        "amount": leaf.amount.to_string(),
        "held": leaf.held,
        "hash": hex(hash.to_array()),
    })
}

#[test]
fn hash_vectors_match_the_committed_file() {
    let env = env();
    let this = contract(&env, 42);
    env.register_at(&this, Distributor, ());
    let client = DistributorClient::new(&env, &this);

    let leaves = leaves(&env);
    let hashes: StdVec<BytesN<32>> = leaves.iter().map(|l| client.leaf_hash(&ID, l)).collect();
    let tree = Tree::new(&env, leaves.to_vec(), hashes.clone());
    let snapshot = Snapshot {
        root: tree.root(),
        leaf_count: 5,
        allocated: tree.total(),
        report_hash: env
            .crypto()
            .sha256(&Bytes::from_slice(&env, b"lookthrough report"))
            .into(),
        opens_at: 0,
    };
    let message = env.as_contract(&this, || {
        merkle::attestation_message(&env, &this, ID, &snapshot)
    });
    let single = &leaves[0];

    let vectors = json!({
        "networkPassphrase": core::str::from_utf8(PASSPHRASE).unwrap(),
        "networkId": hex(env.ledger().network_id().to_array()),
        "contract": strkey(&this),
        "distributionId": ID.to_string(),
        "leaves": leaves.iter().zip(&hashes).map(|(l, h)| leaf_json(l, h)).collect::<StdVec<_>>(),
        "root": hex(tree.root().to_array()),
        "proofs": (0..5)
            .map(|i| tree.proof(&env, i).iter().map(|h| hex(h.to_array())).collect::<StdVec<_>>())
            .collect::<StdVec<_>>(),
        "attestation": {
            "leafCount": snapshot.leaf_count,
            "allocated": snapshot.allocated.to_string(),
            "reportHash": hex(snapshot.report_hash.to_array()),
            "message": hex(message.to_array()),
            "publicKey": hex(public_key(&env).to_array()),
            "signature": hex(sign(&env, &message).to_array()),
            "context": "lookthrough/v1",
        },
        "single": { "leaf": leaf_json(single, &hashes[0]), "root": hex(hashes[0].to_array()) },
    });

    if std::env::var_os("UPDATE_VECTORS").is_some() {
        let text = serde_json::to_string_pretty(&vectors).unwrap() + "\n";
        std::fs::write(PATH, text).unwrap();
    }
    let committed = std::fs::read_to_string(PATH).expect("run once with UPDATE_VECTORS=1");
    assert_eq!(serde_json::from_str::<Value>(&committed).unwrap(), vectors);
}

#[test]
fn contract_accepts_the_vector_attestation() {
    let committed: Value = serde_json::from_str(&std::fs::read_to_string(PATH).unwrap()).unwrap();
    let mut t = setup();
    let this = contract(&t.env, 42);
    t.env.register_at(&this, Distributor, ());
    t.client = DistributorClient::new(&t.env, &this);
    t.contract = this;
    for _ in 0..ID {
        t.announce(1 << 70, true);
    }
    let leaves = leaves(&t.env);
    let tree = t.tree(ID, leaves.to_vec());
    t.past_record();
    let report_hash: BytesN<32> = t
        .env
        .crypto()
        .sha256(&Bytes::from_slice(&t.env, b"lookthrough report"))
        .into();
    t.client
        .publish(&ID, &tree.root(), &5, &tree.total(), &report_hash);
    assert_eq!(
        hex(t.client.attestation_message(&ID).to_array()),
        committed["attestation"]["message"]
    );
    let text = committed["attestation"]["signature"].as_str().unwrap();
    let mut bytes = [0u8; 3309];
    for (i, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[2 * i..2 * i + 2], 16).unwrap();
    }
    t.client.attest(&ID, &BytesN::from_array(&t.env, &bytes));
}
