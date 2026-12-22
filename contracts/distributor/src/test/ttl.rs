use soroban_sdk::testutils::{storage::Instance as _, Ledger as _};

use super::*;
use crate::storage::{INSTANCE_BUMP_TO, INSTANCE_THRESHOLD};

fn instance_ttl(t: &T) -> u32 {
    t.env
        .as_contract(&t.contract, || t.env.storage().instance().get_ttl())
}

fn pass(t: &T, ledgers: u32) {
    t.env
        .ledger()
        .set_sequence_number(t.env.ledger().sequence() + ledgers);
}

#[test]
fn the_instance_is_extended_only_when_low_and_only_to_31_days() {
    let t = setup();
    t.env.ledger().set_max_entry_ttl(200 * 17_280);
    assert!(instance_ttl(&t) < INSTANCE_THRESHOLD);

    let id = t.announce(100, false);
    assert_eq!(instance_ttl(&t), INSTANCE_BUMP_TO);

    pass(&t, 100);
    t.client.get(&id);
    assert_eq!(instance_ttl(&t), INSTANCE_BUMP_TO - 100);

    pass(&t, INSTANCE_BUMP_TO - INSTANCE_THRESHOLD);
    assert!(instance_ttl(&t) < INSTANCE_THRESHOLD);
    t.client.get(&id);
    assert_eq!(instance_ttl(&t), INSTANCE_BUMP_TO);
}
