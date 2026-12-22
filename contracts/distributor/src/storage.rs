use soroban_sdk::{contracttype, BytesN, Env};

use crate::types::{Distribution, Error};

const DAY: u32 = 17_280;
const BUMP_THRESHOLD: u32 = 30 * DAY;
const BUMP_TO: u32 = 120 * DAY;
// The instance extension also extends the code, and whoever calls next pays its rent: keep each step about a day.
pub const INSTANCE_THRESHOLD: u32 = 30 * DAY;
pub const INSTANCE_BUMP_TO: u32 = 31 * DAY;

#[contracttype]
enum Key {
    Count,
    Dist(u64),
    Attestor(u64),
    Spent(u64, u32),
}

/// The attestor key is 1952 bytes, so it lives under its own entry and claims never rewrite it.
/// `distribution.attestor` is always `None` here.
#[contracttype]
#[derive(Clone)]
pub struct Stored {
    pub distribution: Distribution,
    pub has_attestor: bool,
}

fn bump(env: &Env, key: &Key) {
    env.storage()
        .persistent()
        .extend_ttl(key, BUMP_THRESHOLD, BUMP_TO);
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP_TO);
}

pub fn count(env: &Env) -> u64 {
    env.storage().instance().get(&Key::Count).unwrap_or(0)
}

/// Stores a new distribution (and its attestor key) under the next id.
pub fn create(env: &Env, mut distribution: Distribution) -> u64 {
    let id = count(env) + 1;
    env.storage().instance().set(&Key::Count, &id);
    let attestor = distribution.attestor.take();
    if let Some(key) = &attestor {
        env.storage().persistent().set(&Key::Attestor(id), key);
        bump(env, &Key::Attestor(id));
    }
    let has_attestor = attestor.is_some();
    save(
        env,
        id,
        &Stored {
            distribution,
            has_attestor,
        },
    );
    id
}

pub fn load(env: &Env, id: u64) -> Result<Stored, Error> {
    let key = Key::Dist(id);
    let stored = env
        .storage()
        .persistent()
        .get(&key)
        .ok_or(Error::NotFound)?;
    bump(env, &key);
    bump_instance(env);
    Ok(stored)
}

pub fn save(env: &Env, id: u64, stored: &Stored) {
    let key = Key::Dist(id);
    env.storage().persistent().set(&key, stored);
    bump(env, &key);
    bump_instance(env);
}

pub fn attestor(env: &Env, id: u64) -> Option<BytesN<1952>> {
    let key = Key::Attestor(id);
    let value = env.storage().persistent().get(&key);
    if value.is_some() {
        bump(env, &key);
    }
    value
}

fn spent_slot(id: u64, index: u32) -> (Key, u128) {
    (Key::Spent(id, index / 128), 1u128 << (index % 128))
}

pub fn is_spent(env: &Env, id: u64, index: u32) -> bool {
    let (key, bit) = spent_slot(id, index);
    let word: Option<u128> = env.storage().persistent().get(&key);
    if word.is_some() {
        bump(env, &key);
    }
    word.unwrap_or(0) & bit != 0
}

pub fn set_spent(env: &Env, id: u64, index: u32) {
    let (key, bit) = spent_slot(id, index);
    let word: u128 = env.storage().persistent().get(&key).unwrap_or(0);
    env.storage().persistent().set(&key, &(word | bit));
    bump(env, &key);
}
