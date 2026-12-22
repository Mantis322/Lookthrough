use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, AuthorizedInvocation},
    Address, Event as _, Symbol,
};

use super::*;
use crate::Reclaimed;

#[test]
fn reclaim_returns_the_unpaid_rest_once() {
    let t = setup();
    let other = t.announce(1000, false);
    let (id, tree) = t.open(&[(10, false), (20, false)]);
    assert_eq!(t.claim(id, &tree, 0), Ok(()));
    t.env.ledger().set_timestamp(DEADLINE);
    assert_eq!(flatten(t.client.try_reclaim(&id)), Err(Error::WrongStatus));
    t.advance(1);
    t.client.reclaim(&id);
    let events = t.events();
    assert_eq!(
        events,
        std::vec![Reclaimed { id, amount: 20 }.to_xdr(&t.env, &t.contract)]
    );
    assert_eq!(t.client.status(&id), Status::Reclaimed);
    assert_eq!(t.token.balance(&t.contract), 1000);
    assert_eq!(t.token.balance(&t.issuer), FUNDS - 1000 - 10);
    assert_eq!(flatten(t.client.try_reclaim(&id)), Err(Error::WrongStatus));
    assert_eq!(t.claim(id, &tree, 1), Err(Error::WrongStatus));
    assert_eq!(t.client.status(&other), Status::Expired);
}

#[test]
fn reclaim_works_without_a_snapshot_and_not_after_cancel() {
    let t = setup();
    let a = t.announce(5, true);
    let b = t.announce(7, true);
    t.client.cancel(&b);
    t.env.ledger().set_timestamp(DEADLINE + 1);
    assert_eq!(flatten(t.client.try_reclaim(&b)), Err(Error::WrongStatus));
    t.client.reclaim(&a);
    assert_eq!(t.token.balance(&t.issuer), FUNDS);
}

#[test]
fn reclaim_excludes_what_moved_to_a_child() {
    let t = setup();
    let (id, tree) = t.open(&[(30, false), (70, true)]);
    let child = t
        .client
        .resolve_held(&id, &tree.leaves[1], &tree.proof(&t.env, 1));
    t.env.ledger().set_timestamp(DEADLINE + 1);
    t.client.reclaim(&id);
    assert_eq!(t.token.balance(&t.contract), 70);
    t.client.reclaim(&child);
    assert_eq!(t.token.balance(&t.contract), 0);
    assert_eq!(t.token.balance(&t.issuer), FUNDS);
}

#[test]
fn reclaim_auth_tree_and_stranger() {
    let t = setup();
    let id = t.announce(5, false);
    t.env.ledger().set_timestamp(DEADLINE + 1);
    t.only(&Address::generate(&t.env), "reclaim", (id,));
    assert!(t.client.try_reclaim(&id).is_err());
    t.only(&t.issuer, "reclaim", (id,));
    t.client.reclaim(&id);
    assert_eq!(
        t.env.auths(),
        std::vec![(
            t.issuer.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    t.contract.clone(),
                    Symbol::new(&t.env, "reclaim"),
                    (id,).into_val(&t.env),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
}
