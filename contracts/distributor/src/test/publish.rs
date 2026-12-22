use soroban_sdk::{Address, Bytes, BytesN, Event as _};

use super::*;
use crate::{Attested, Published, Snapshot};

#[test]
fn publish_rules() {
    let t = setup();
    let id = t.announce(100, false);
    let tree = t.tree(id, t.leaves(&[(60, false), (40, false)]));
    let publish = |count: u32, allocated: i128| {
        flatten(
            t.client
                .try_publish(&id, &tree.root(), &count, &allocated, &t.report_hash()),
        )
    };
    assert_eq!(publish(2, 100), Err(Error::WrongStatus));
    t.env.ledger().set_sequence_number(RECORD);
    assert_eq!(publish(2, 100), Err(Error::WrongStatus));
    t.past_record();
    assert_eq!(publish(2, 0), Err(Error::InvalidAllocation));
    assert_eq!(publish(2, -1), Err(Error::InvalidAllocation));
    assert_eq!(publish(2, 101), Err(Error::InvalidAllocation));
    assert_eq!(publish(0, 100), Err(Error::InvalidLeafCount));

    t.env.ledger().set_timestamp(DEADLINE - REVIEW);
    assert_eq!(publish(2, 100), Err(Error::InvalidDeadline));
    t.env.ledger().set_timestamp(DEADLINE + 1);
    assert_eq!(publish(2, 100), Err(Error::WrongStatus));

    t.env.ledger().set_timestamp(DEADLINE - REVIEW - 1);
    assert_eq!(publish(2, 100), Ok(()));
    let events = t.events();
    let opens_at = DEADLINE - 1;
    assert_eq!(
        events,
        std::vec![Published {
            id,
            root: tree.root(),
            leaf_count: 2,
            allocated: 100,
            report_hash: t.report_hash(),
            opens_at,
        }
        .to_xdr(&t.env, &t.contract)]
    );
    assert_eq!(
        t.client.get(&id).snapshot(&t.env),
        Some(Snapshot {
            root: tree.root(),
            leaf_count: 2,
            allocated: 100,
            report_hash: t.report_hash(),
            opens_at,
        })
    );
    assert_eq!(t.client.status(&id), Status::InReview);
}

#[test]
fn republish_restarts_review_until_open() {
    let t = setup();
    let id = t.announce(100, false);
    let first = t.tree(id, t.leaves(&[(100, false)]));
    let second = t.tree(id, t.leaves(&[(90, false)]));
    t.past_record();
    t.publish(id, &first, 100);
    t.advance(REVIEW - 1);
    t.publish(id, &second, 90);
    t.advance(REVIEW - 1);
    assert_eq!(t.client.status(&id), Status::InReview);
    assert_eq!(t.claim(id, &second, 0), Err(Error::WrongStatus));
    t.advance(1);
    assert_eq!(t.client.status(&id), Status::Open);
    let again = t
        .client
        .try_publish(&id, &first.root(), &1, &100, &t.report_hash());
    assert_eq!(flatten(again), Err(Error::WrongStatus));
    assert_eq!(t.claim(id, &first, 0), Err(Error::InvalidProof));
    assert_eq!(t.claim(id, &second, 0), Ok(()));
}

#[test]
fn publish_needs_the_issuer() {
    let t = setup();
    let id = t.announce(100, false);
    t.past_record();
    let root = BytesN::from_array(&t.env, &[1; 32]);
    let args = (id, root.clone(), 1u32, 100i128, t.report_hash());
    t.only(&Address::generate(&t.env), "publish", args.clone());
    assert!(t
        .client
        .try_publish(&id, &root, &1, &100, &t.report_hash())
        .is_err());
    t.only(&t.issuer, "publish", args);
    t.client.publish(&id, &root, &1, &100, &t.report_hash());
}

#[test]
fn attestation_gates_claims_and_republish_clears_it() {
    let t = setup();
    let id = t.announce(100, true);
    let other = t.announce(100, true);
    let tree = t.tree(id, t.leaves(&[(100, false)]));
    let zero = BytesN::from_array(&t.env, &[0; 3309]);
    assert_eq!(
        flatten(t.client.try_attest(&id, &zero)),
        Err(Error::NoSnapshot)
    );
    assert_eq!(
        flatten(t.client.try_attestation_message(&id)),
        Err(Error::NoSnapshot)
    );
    t.past_record();
    t.publish(id, &tree, 100);
    t.publish(other, &tree, 100);
    assert_eq!(t.client.status(&id), Status::AwaitingAttestation);
    t.advance(REVIEW);
    assert_eq!(t.client.status(&id), Status::AwaitingAttestation);
    assert_eq!(t.claim(id, &tree, 0), Err(Error::WrongStatus));

    let message = t.client.attestation_message(&id);
    let signature = sign(&t.env, &message);
    assert!(t.client.try_attest(&id, &zero).is_err());
    assert!(t
        .client
        .try_attest(&id, &sign_with(&t.env, &message, b""))
        .is_err());
    let others = sign(&t.env, &t.client.attestation_message(&other));
    assert!(t.client.try_attest(&id, &others).is_err());

    t.env.set_auths(&[]);
    t.client.attest(&id, &signature);
    let events = t.events();
    assert_eq!(
        events,
        std::vec![Attested { id }.to_xdr(&t.env, &t.contract)]
    );
    assert!(t.client.get(&id).attested);
    assert_eq!(t.client.status(&id), Status::Open);
    assert_eq!(
        flatten(t.client.try_attest(&id, &signature)),
        Err(Error::WrongStatus)
    );
}

#[test]
fn republish_after_attestation_needs_a_new_one() {
    let t = setup();
    let id = t.announce(100, true);
    let first = t.tree(id, t.leaves(&[(100, false)]));
    let second = t.tree(id, t.leaves(&[(99, false)]));
    t.past_record();
    t.publish(id, &first, 100);
    let old = sign(&t.env, &t.client.attestation_message(&id));
    t.client.attest(&id, &old);
    assert_eq!(t.client.status(&id), Status::InReview);

    t.publish(id, &second, 99);
    assert!(!t.client.get(&id).attested);
    assert_eq!(t.client.status(&id), Status::AwaitingAttestation);
    assert!(t.client.try_attest(&id, &old).is_err());
    t.advance(REVIEW);
    assert_eq!(t.claim(id, &second, 0), Err(Error::WrongStatus));
    let new = sign(&t.env, &t.client.attestation_message(&id));
    t.client.attest(&id, &new);
    assert_eq!(t.claim(id, &second, 0), Ok(()));
}

#[test]
fn attest_without_attestor() {
    let t = setup();
    let (id, _) = t.open(&[(1, false)]);
    let zero = BytesN::from_array(&t.env, &[0; 3309]);
    assert_eq!(
        flatten(t.client.try_attest(&id, &zero)),
        Err(Error::NoAttestor)
    );
    let message = t.client.attestation_message(&id);
    assert_ne!(Bytes::from(message), Bytes::new(&t.env));
}
