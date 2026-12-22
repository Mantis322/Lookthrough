use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, AuthorizedInvocation},
    Address, Event as _, Symbol,
};

use super::*;
use crate::HeldResolved;

#[test]
fn resolve_held_then_child_lifecycle() {
    let t = setup();
    let id = t.announce(100, true);
    let tree = t.tree(id, t.leaves(&[(30, false), (70, true)]));
    t.past_record();
    t.publish(id, &tree, 100);
    let leaf = tree.leaves[1].clone();
    let proof = tree.proof(&t.env, 1);
    assert_eq!(
        flatten(t.client.try_resolve_held(&id, &leaf, &proof)),
        Err(Error::WrongStatus)
    );
    t.client
        .attest(&id, &sign(&t.env, &t.client.attestation_message(&id)));
    t.advance(REVIEW);

    assert_eq!(
        flatten(
            t.client
                .try_resolve_held(&id, &tree.leaves[0], &tree.proof(&t.env, 0))
        ),
        Err(Error::LeafNotHeld)
    );
    let child = t.client.resolve_held(&id, &leaf, &proof);
    let events = t.events();
    assert_eq!(
        events,
        std::vec![HeldResolved {
            id,
            index: 1,
            holder: leaf.holder.clone(),
            amount: 70,
            child,
        }
        .to_xdr(&t.env, &t.contract)]
    );
    assert_eq!(child, 2);
    assert_eq!(t.client.get(&id).paid, 70);
    assert_eq!(t.token.balance(&t.contract), 100);
    let (parent, made) = (t.client.get(&id), t.client.get(&child));
    assert_eq!(
        made,
        crate::Distribution {
            total: 70,
            parent: Some((id, 1u32).into_val(&t.env)),
            snapshot: None,
            attested: false,
            paid: 0,
            ..parent
        }
    );
    assert_eq!(made.attestor, Some(public_key(&t.env)));
    assert_eq!(t.client.status(&child), Status::AwaitingSnapshot);
    assert_eq!(
        flatten(t.client.try_resolve_held(&id, &leaf, &proof)),
        Err(Error::AlreadySpent)
    );
    assert_eq!(t.claim(id, &tree, 1), Err(Error::AlreadySpent));
    assert_eq!(flatten(t.client.try_cancel(&child)), Err(Error::HasParent));

    let owners = t.tree(child, t.leaves(&[(50, false), (20, false)]));
    t.publish(child, &owners, 70);
    t.client
        .attest(&child, &sign(&t.env, &t.client.attestation_message(&child)));
    t.advance(REVIEW);
    assert_eq!(t.claim(child, &owners, 0), Ok(()));
    t.client
        .push(&child, &owners.leaves[1], &owners.proof(&t.env, 1));
    assert_eq!(t.claim(id, &tree, 0), Ok(()));
    assert_eq!(t.token.balance(&owners.leaves[0].holder), 50);
    assert_eq!(t.token.balance(&t.contract), 0);
}

#[test]
fn held_holder_can_still_claim() {
    let t = setup();
    let (id, tree) = t.open(&[(70, true)]);
    assert_eq!(t.claim(id, &tree, 0), Ok(()));
    let again = t
        .client
        .try_resolve_held(&id, &tree.leaves[0], &tree.proof(&t.env, 0));
    assert_eq!(flatten(again), Err(Error::AlreadySpent));
}

#[test]
fn resolve_held_needs_room_for_the_child() {
    let t = setup();
    let (id, tree) = t.open(&[(70, true)]);
    t.env.ledger().set_timestamp(DEADLINE - REVIEW);
    let late = t
        .client
        .try_resolve_held(&id, &tree.leaves[0], &tree.proof(&t.env, 0));
    assert_eq!(flatten(late), Err(Error::InvalidDeadline));
    assert_eq!(t.client.count(), 1);
    assert_eq!(t.claim(id, &tree, 0), Ok(()));
}

#[test]
fn resolve_held_auth() {
    let t = setup();
    let (id, tree) = t.open(&[(70, true)]);
    let leaf = tree.leaves[0].clone();
    let proof = tree.proof(&t.env, 0);
    let args = (id, leaf.clone(), proof.clone());
    for stranger in [Address::generate(&t.env), leaf.holder.clone()] {
        t.only(&stranger, "resolve_held", args.clone());
        assert!(t.client.try_resolve_held(&id, &leaf, &proof).is_err());
    }
    t.only(&t.issuer, "resolve_held", args.clone());
    t.client.resolve_held(&id, &leaf, &proof);
    assert_eq!(
        t.env.auths(),
        std::vec![(
            t.issuer.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    t.contract.clone(),
                    Symbol::new(&t.env, "resolve_held"),
                    args.into_val(&t.env),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
}
