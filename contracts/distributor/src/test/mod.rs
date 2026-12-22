extern crate std;

mod announce;
mod claim;
mod conservation;
mod held;
mod publish;
mod reclaim;
mod ttl;
mod vectors;

use ml_dsa::{Keypair, MlDsa65, SigningKey};
use soroban_sdk::{
    testutils::{
        Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke, StellarAssetContract,
    },
    token::{StellarAssetClient, TokenClient},
    xdr, Address, BytesN, Env, IntoVal, Val, Vec,
};
use std::vec::Vec as StdVec;

use crate::{merkle, Distributor, DistributorClient, Error, Leaf, Status};

pub const NOW: u64 = 1_000_000;
pub const SEQ: u32 = 100;
pub const RECORD: u32 = 110;
pub const REVIEW: u64 = 100;
pub const DEADLINE: u64 = NOW + 10_000;
pub const FUNDS: i128 = 1 << 100;
pub const PASSPHRASE: &[u8] = b"Test SDF Network ; September 2015";

pub struct T {
    pub env: Env,
    pub contract: Address,
    pub client: DistributorClient<'static>,
    pub sac: StellarAssetContract,
    pub token: TokenClient<'static>,
    pub issuer: Address,
    pub asset: Address,
}

pub fn env() -> Env {
    let env = Env::new_with_config(soroban_sdk::testutils::EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    let network: [u8; 32] = env
        .crypto()
        .sha256(&soroban_sdk::Bytes::from_slice(&env, PASSPHRASE))
        .to_array();
    env.ledger().set_network_id(network);
    env.ledger().set_sequence_number(SEQ);
    env.ledger().set_timestamp(NOW);
    env
}

pub fn setup() -> T {
    let env = env();
    env.mock_all_auths();
    let contract = env.register(Distributor, ());
    let client = DistributorClient::new(&env, &contract);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let token = TokenClient::new(&env, &sac.address());
    let issuer = Address::generate(&env);
    StellarAssetClient::new(&env, &sac.address()).mint(&issuer, &FUNDS);
    let asset = Address::generate(&env);
    T {
        env,
        contract,
        client,
        sac,
        token,
        issuer,
        asset,
    }
}

fn signing_key() -> SigningKey<MlDsa65> {
    SigningKey::from_seed(&[7u8; 32].into())
}

pub fn public_key(env: &Env) -> BytesN<1952> {
    let bytes: [u8; 1952] = signing_key()
        .verifying_key()
        .encode()
        .as_slice()
        .try_into()
        .unwrap();
    BytesN::from_array(env, &bytes)
}

pub fn sign_with(env: &Env, message: &BytesN<32>, context: &[u8]) -> BytesN<3309> {
    let signature = signing_key()
        .expanded_key()
        .sign_deterministic(&message.to_array(), context)
        .unwrap()
        .encode();
    let bytes: [u8; 3309] = signature.as_slice().try_into().unwrap();
    BytesN::from_array(env, &bytes)
}

pub fn sign(env: &Env, message: &BytesN<32>) -> BytesN<3309> {
    sign_with(env, message, b"lookthrough/v1")
}

pub struct Tree {
    pub leaves: StdVec<Leaf>,
    pub levels: StdVec<StdVec<BytesN<32>>>,
}

impl Tree {
    pub fn new(env: &Env, leaves: StdVec<Leaf>, hashes: StdVec<BytesN<32>>) -> Self {
        let mut levels = std::vec![hashes];
        while levels.last().unwrap().len() > 1 {
            let next = levels
                .last()
                .unwrap()
                .chunks(2)
                .map(|pair| match pair {
                    [a, b] => merkle::node(env, a, b),
                    _ => pair[0].clone(),
                })
                .collect();
            levels.push(next);
        }
        Tree { leaves, levels }
    }

    pub fn root(&self) -> BytesN<32> {
        self.levels.last().unwrap()[0].clone()
    }

    pub fn proof(&self, env: &Env, mut i: usize) -> Vec<BytesN<32>> {
        let mut proof = Vec::new(env);
        for level in &self.levels[..self.levels.len() - 1] {
            if let Some(sibling) = level.get(i ^ 1) {
                proof.push_back(sibling.clone());
            }
            i /= 2;
        }
        proof
    }

    pub fn total(&self) -> i128 {
        self.leaves.iter().map(|l| l.amount).sum()
    }
}

impl T {
    pub fn announce(&self, total: i128, attestor: bool) -> u64 {
        self.client.announce(
            &self.issuer,
            &self.asset,
            &self.sac.address(),
            &total,
            &RECORD,
            &REVIEW,
            &DEADLINE,
            &attestor.then(|| public_key(&self.env)),
        )
    }

    /// Leaves for generated contract holders; `true` marks a held leaf.
    pub fn leaves(&self, specs: &[(i128, bool)]) -> StdVec<Leaf> {
        specs
            .iter()
            .enumerate()
            .map(|(i, (amount, held))| Leaf {
                index: i as u32,
                holder: Address::generate(&self.env),
                amount: *amount,
                held: *held,
            })
            .collect()
    }

    pub fn tree(&self, id: u64, leaves: StdVec<Leaf>) -> Tree {
        let hashes = leaves
            .iter()
            .map(|l| self.client.leaf_hash(&id, l))
            .collect();
        Tree::new(&self.env, leaves, hashes)
    }

    pub fn publish(&self, id: u64, tree: &Tree, allocated: i128) {
        self.client.publish(
            &id,
            &tree.root(),
            &(tree.leaves.len() as u32),
            &allocated,
            &self.report_hash(),
        );
    }

    pub fn report_hash(&self) -> BytesN<32> {
        BytesN::from_array(&self.env, &[9; 32])
    }

    pub fn past_record(&self) {
        if self.env.ledger().sequence() <= RECORD {
            self.env.ledger().set_sequence_number(RECORD + 1);
        }
    }

    pub fn advance(&self, secs: u64) {
        self.env
            .ledger()
            .set_timestamp(self.env.ledger().timestamp() + secs);
    }

    /// Announce, publish and pass the review, without an attestor.
    pub fn open(&self, specs: &[(i128, bool)]) -> (u64, Tree) {
        let leaves = self.leaves(specs);
        let total = specs.iter().map(|s| s.0).sum();
        let id = self.announce(total, false);
        let tree = self.tree(id, leaves);
        self.past_record();
        self.publish(id, &tree, total);
        self.advance(REVIEW);
        assert_eq!(self.client.status(&id), Status::Open);
        (id, tree)
    }

    pub fn claim(&self, id: u64, tree: &Tree, i: usize) -> Result<(), Error> {
        let leaf = &tree.leaves[i];
        flatten(self.client.try_claim(
            &id,
            leaf,
            &tree.proof(&self.env, i),
            soroban_sdk::MuxedAddress::from(&leaf.holder),
            &false,
        ))
    }

    /// From here on only `who` has signed, and only this one call.
    pub fn only(&self, who: &Address, fn_name: &str, args: impl IntoVal<Env, Vec<Val>>) {
        self.env.mock_auths(&[MockAuth {
            address: who,
            invoke: &MockAuthInvoke {
                contract: &self.contract,
                fn_name,
                args: args.into_val(&self.env),
                sub_invokes: &[],
            },
        }]);
    }

    /// Events this contract emitted in the last call (read before making any other call).
    pub fn events(&self) -> StdVec<xdr::ContractEvent> {
        self.env
            .events()
            .all()
            .filter_by_contract(&self.contract)
            .events()
            .to_vec()
    }
}

/// Collapses a `try_` result into the contract error.
pub fn flatten<V, C: core::fmt::Debug>(
    result: Result<Result<V, C>, Result<Error, soroban_sdk::InvokeError>>,
) -> Result<V, Error> {
    match result {
        Ok(value) => Ok(value.unwrap()),
        Err(error) => Err(error.expect("host error, not a contract error")),
    }
}
