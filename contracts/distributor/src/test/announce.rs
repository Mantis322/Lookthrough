use soroban_sdk::{
    contract, contractimpl,
    testutils::{AuthorizedFunction, AuthorizedInvocation},
    Address, Env, MuxedAddress, Symbol,
};

use super::*;
use crate::{Announced, Cancelled, Distribution};
use soroban_sdk::Event as _;

#[test]
fn announce_stores_and_funds() {
    let t = setup();
    let id = t.announce(1000, true);
    let events = t.events();
    assert_eq!(
        events,
        std::vec![Announced {
            id,
            issuer: t.issuer.clone(),
            asset: t.asset.clone(),
            payout: t.sac.address(),
            total: 1000,
            record_ledger: RECORD,
            review_secs: REVIEW,
            claim_deadline: DEADLINE,
        }
        .to_xdr(&t.env, &t.contract)]
    );
    assert_eq!(id, 1);
    assert_eq!(t.client.count(), 1);
    assert_eq!(t.client.status(&id), Status::AwaitingRecord);
    assert_eq!(t.token.balance(&t.contract), 1000);
    assert_eq!(
        t.client.get(&id),
        Distribution {
            issuer: t.issuer.clone(),
            asset: t.asset.clone(),
            payout: t.sac.address(),
            total: 1000,
            record_ledger: RECORD,
            review_secs: REVIEW,
            claim_deadline: DEADLINE,
            attestor: Some(public_key(&t.env)),
            parent: None,
            snapshot: None,
            attested: false,
            paid: 0,
            cancelled: false,
            reclaimed: false,
        }
    );
    assert_eq!(t.announce(5, false), 2);
    assert_eq!(t.client.get(&2).attestor, None);
    assert_eq!(t.client.try_get(&3), Err(Ok(Error::NotFound)));
    assert_eq!(t.client.try_status(&3), Err(Ok(Error::NotFound)));
}

#[test]
fn announce_rules() {
    let t = setup();
    let try_announce = |total: i128, record: u32, review: u64, deadline: u64| {
        flatten(t.client.try_announce(
            &t.issuer,
            &t.asset,
            &t.sac.address(),
            &total,
            &record,
            &review,
            &deadline,
            &None,
        ))
    };
    assert_eq!(
        try_announce(0, RECORD, REVIEW, DEADLINE),
        Err(Error::InvalidTotal)
    );
    assert_eq!(
        try_announce(-1, RECORD, REVIEW, DEADLINE),
        Err(Error::InvalidTotal)
    );
    assert_eq!(
        try_announce(1, SEQ - 1, REVIEW, DEADLINE),
        Err(Error::InvalidRecordLedger)
    );
    assert_eq!(
        try_announce(1, RECORD, REVIEW, NOW + REVIEW),
        Err(Error::InvalidDeadline)
    );
    assert_eq!(
        try_announce(1, RECORD, u64::MAX, DEADLINE),
        Err(Error::InvalidDeadline)
    );
    assert_eq!(try_announce(1, SEQ, REVIEW, NOW + REVIEW + 1), Ok(1));
    assert!(t
        .client
        .try_announce(
            &t.issuer,
            &t.asset,
            &t.sac.address(),
            &(FUNDS + 1),
            &RECORD,
            &REVIEW,
            &DEADLINE,
            &None
        )
        .is_err());
    assert_eq!(t.client.count(), 1);
}

#[contract]
struct FeeToken;

#[contractimpl]
impl FeeToken {
    pub fn balance(env: Env, id: Address) -> i128 {
        env.storage().instance().get(&id).unwrap_or(0)
    }

    pub fn transfer(env: Env, _from: Address, to: MuxedAddress, amount: i128) {
        let to = to.address();
        let balance = Self::balance(env.clone(), to.clone());
        env.storage().instance().set(&to, &(balance + amount - 1));
    }
}

#[test]
fn announce_rejects_a_short_transfer() {
    let t = setup();
    let fee = t.env.register(FeeToken, ());
    let result = t.client.try_announce(
        &t.issuer, &t.asset, &fee, &100, &RECORD, &REVIEW, &DEADLINE, &None,
    );
    assert_eq!(flatten(result), Err(Error::TransferMismatch));
    assert_eq!(t.client.count(), 0);
}

#[test]
fn announce_auth_tree() {
    let t = setup();
    t.announce(1000, false);
    assert_eq!(
        t.env.auths(),
        std::vec![(
            t.issuer.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    t.contract.clone(),
                    Symbol::new(&t.env, "announce"),
                    (
                        t.issuer.clone(),
                        t.asset.clone(),
                        t.sac.address(),
                        1000i128,
                        RECORD,
                        REVIEW,
                        DEADLINE,
                        None::<BytesN<1952>>,
                    )
                        .into_val(&t.env),
                )),
                sub_invocations: std::vec![AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        t.sac.address(),
                        Symbol::new(&t.env, "transfer"),
                        (t.issuer.clone(), t.contract.clone(), 1000i128).into_val(&t.env),
                    )),
                    sub_invocations: std::vec![],
                }],
            }
        )]
    );
}

#[test]
fn announce_needs_the_issuer() {
    let t = setup();
    t.env.set_auths(&[]);
    assert!(t
        .client
        .try_announce(
            &t.issuer,
            &t.asset,
            &t.sac.address(),
            &1,
            &RECORD,
            &REVIEW,
            &DEADLINE,
            &None
        )
        .is_err());
}

#[test]
fn cancel_refunds_until_the_record_ledger() {
    let t = setup();
    let a = t.announce(1000, false);
    let b = t.announce(500, false);
    t.env.ledger().set_sequence_number(RECORD);
    t.client.cancel(&a);
    let events = t.events();
    assert_eq!(
        events,
        std::vec![Cancelled {
            id: a,
            refunded: 1000
        }
        .to_xdr(&t.env, &t.contract)]
    );
    assert_eq!(t.client.status(&a), Status::Cancelled);
    assert_eq!(t.token.balance(&t.contract), 500);
    assert_eq!(t.token.balance(&t.issuer), FUNDS - 500);
    assert_eq!(flatten(t.client.try_cancel(&a)), Err(Error::WrongStatus));

    t.env.ledger().set_sequence_number(RECORD + 1);
    assert_eq!(t.client.status(&b), Status::AwaitingSnapshot);
    assert_eq!(flatten(t.client.try_cancel(&b)), Err(Error::WrongStatus));
    assert_eq!(flatten(t.client.try_cancel(&9)), Err(Error::NotFound));
}

#[test]
fn cancel_needs_the_issuer() {
    let t = setup();
    let id = t.announce(1000, false);
    t.only(&Address::generate(&t.env), "cancel", (id,));
    assert!(t.client.try_cancel(&id).is_err());
    t.only(&t.issuer, "cancel", (id,));
    t.client.cancel(&id);
}
