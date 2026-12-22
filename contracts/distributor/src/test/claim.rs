use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, AuthorizedInvocation, MuxedAddress as _},
    token::TokenClient,
    Address, BytesN, Event as _, MuxedAddress, Symbol, Vec,
};

use super::*;
use crate::{Leaf, Paid};

#[test]
fn claim_pays_once() {
    let t = setup();
    let (id, tree) = t.open(&[(10, false), (20, false), (30, false)]);
    let leaf = &tree.leaves[1];
    let to: MuxedAddress = (&leaf.holder).into();
    t.client
        .claim(&id, leaf, &tree.proof(&t.env, 1), &to, &false);
    let events = t.events();
    assert_eq!(
        events,
        std::vec![Paid {
            id,
            holder: leaf.holder.clone(),
            to,
            amount: 20,
            index: 1,
            pushed: false,
        }
        .to_xdr(&t.env, &t.contract)]
    );
    assert_eq!(t.token.balance(&leaf.holder), 20);
    assert_eq!(t.token.balance(&t.contract), 40);
    assert_eq!(t.client.get(&id).paid, 20);
    assert!(t.client.is_spent(&id, &1));
    assert!(!t.client.is_spent(&id, &0));
    assert_eq!(t.claim(id, &tree, 1), Err(Error::AlreadySpent));
    assert_eq!(
        flatten(t.client.try_push(&id, leaf, &tree.proof(&t.env, 1))),
        Err(Error::AlreadySpent)
    );
}

#[test]
fn claim_rejects_bad_leaves_and_proofs() {
    let t = setup();
    let (id, tree) = t.open(&[(10, false), (20, false)]);
    let try_claim = |leaf: &Leaf, proof: &Vec<BytesN<32>>| {
        flatten(
            t.client
                .try_claim(&id, leaf, proof, MuxedAddress::from(&leaf.holder), &false),
        )
    };
    let proof = tree.proof(&t.env, 0);
    let good = tree.leaves[0].clone();
    assert_eq!(
        try_claim(&good, &tree.proof(&t.env, 1)),
        Err(Error::InvalidProof)
    );
    for bad in [
        Leaf {
            amount: 11,
            ..good.clone()
        },
        Leaf {
            held: true,
            ..good.clone()
        },
        Leaf {
            index: 1,
            ..good.clone()
        },
        Leaf {
            holder: Address::generate(&t.env),
            ..good.clone()
        },
    ] {
        assert_eq!(try_claim(&bad, &proof), Err(Error::InvalidProof));
    }
    let outside = Leaf {
        index: 2,
        ..good.clone()
    };
    assert_eq!(try_claim(&outside, &proof), Err(Error::InvalidLeaf));
    let empty = Leaf {
        amount: 0,
        ..good.clone()
    };
    assert_eq!(try_claim(&empty, &proof), Err(Error::InvalidLeaf));
    let mut long = Vec::new(&t.env);
    for _ in 0..33 {
        long.push_back(BytesN::from_array(&t.env, &[0; 32]));
    }
    assert_eq!(try_claim(&good, &long), Err(Error::ProofTooLong));
}

#[test]
fn a_proof_is_bound_to_its_distribution() {
    let t = setup();
    let leaves = t.leaves(&[(10, false), (20, false)]);
    let a = t.announce(30, false);
    let b = t.announce(30, false);
    let tree_a = t.tree(a, leaves.clone());
    t.past_record();
    t.publish(a, &tree_a, 30);
    // b publishes a's root: the leaf hashes still name a.
    t.publish(b, &tree_a, 30);
    t.advance(REVIEW);
    assert_eq!(t.claim(b, &tree_a, 0), Err(Error::InvalidProof));
    assert_eq!(t.claim(a, &tree_a, 0), Ok(()));
    assert_eq!(t.claim(9, &tree_a, 0), Err(Error::NotFound));
}

#[test]
fn payments_never_exceed_the_allocation() {
    let t = setup();
    let id = t.announce(100, false);
    let other = t.announce(100, false);
    let tree = t.tree(id, t.leaves(&[(60, false), (60, false)]));
    t.past_record();
    t.publish(id, &tree, 100);
    t.advance(REVIEW);
    assert_eq!(t.claim(id, &tree, 0), Ok(()));
    assert_eq!(t.claim(id, &tree, 1), Err(Error::OverAllocated));
    assert!(!t.client.is_spent(&id, &1));
    assert_eq!(t.token.balance(&t.contract), 140);
    assert_eq!(t.client.get(&other).paid, 0);
}

#[test]
fn claim_window_boundaries() {
    let t = setup();
    let (id, tree) = t.open(&[(1, false), (1, false)]);
    t.env.ledger().set_timestamp(DEADLINE);
    assert_eq!(t.client.status(&id), Status::Open);
    assert_eq!(t.claim(id, &tree, 0), Ok(()));
    t.advance(1);
    assert_eq!(t.client.status(&id), Status::Expired);
    assert_eq!(t.claim(id, &tree, 1), Err(Error::WrongStatus));
}

#[test]
fn claim_auth_tree_and_stranger() {
    let t = setup();
    let (id, tree) = t.open(&[(10, false), (20, false)]);
    let leaf = tree.leaves[0].clone();
    let proof = tree.proof(&t.env, 0);
    let to: MuxedAddress = (&leaf.holder).into();
    let args = (id, leaf.clone(), proof.clone(), to.clone(), false);

    t.only(&Address::generate(&t.env), "claim", args.clone());
    assert!(t.client.try_claim(&id, &leaf, &proof, &to, &false).is_err());
    t.only(&t.issuer, "claim", args.clone());
    assert!(t.client.try_claim(&id, &leaf, &proof, &to, &false).is_err());

    t.only(&leaf.holder, "claim", args.clone());
    t.client.claim(&id, &leaf, &proof, &to, &false);
    assert_eq!(
        t.env.auths(),
        std::vec![(
            leaf.holder.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    t.contract.clone(),
                    Symbol::new(&t.env, "claim"),
                    args.into_val(&t.env),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
}

#[test]
fn claim_to_muxed_and_other_addresses() {
    let t = setup();
    let (id, tree) = t.open(&[(10, false), (20, false), (30, false)]);
    let exchange = Address::generate(&t.env);
    let muxed = MuxedAddress::new(&exchange, 42);
    t.client
        .claim(&id, &tree.leaves[0], &tree.proof(&t.env, 0), &muxed, &false);
    assert_eq!(t.token.balance(&exchange), 10);

    let own = MuxedAddress::new(&tree.leaves[1].holder, 7);
    t.client
        .claim(&id, &tree.leaves[1], &tree.proof(&t.env, 1), &own, &false);
    assert_eq!(t.token.balance(&tree.leaves[1].holder), 20);

    let leaf = &tree.leaves[2];
    let proof = tree.proof(&t.env, 2);
    let to_self: MuxedAddress = (&t.contract).into();
    assert_eq!(
        flatten(t.client.try_claim(&id, leaf, &proof, &to_self, &false)),
        Err(Error::InvalidRecipient)
    );
    assert_eq!(
        flatten(
            t.client
                .try_claim(&id, leaf, &proof, MuxedAddress::from(&exchange), &true)
        ),
        Err(Error::InvalidRecipient)
    );
}

#[test]
fn claim_can_open_the_trustline() {
    let t = setup();
    // An existing classic account with no trustline for the payout asset.
    let holder = t
        .env
        .register_stellar_asset_contract_v2(Address::generate(&t.env))
        .issuer()
        .address();
    let leaves = std::vec![Leaf {
        index: 0,
        holder: holder.clone(),
        amount: 10,
        held: false,
    }];
    let id = t.announce(10, false);
    let tree = t.tree(id, leaves);
    t.past_record();
    t.publish(id, &tree, 10);
    t.advance(REVIEW);

    let proof = tree.proof(&t.env, 0);
    let to: MuxedAddress = (&holder).into();
    assert!(t
        .client
        .try_claim(&id, &tree.leaves[0], &proof, &to, &false)
        .is_err());
    t.client.claim(&id, &tree.leaves[0], &proof, &to, &true);
    assert_eq!(
        t.env.auths(),
        std::vec![(
            holder.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    t.contract.clone(),
                    Symbol::new(&t.env, "claim"),
                    (id, tree.leaves[0].clone(), proof, to, true).into_val(&t.env),
                )),
                sub_invocations: std::vec![AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        t.sac.address(),
                        Symbol::new(&t.env, "trust"),
                        (holder.clone(),).into_val(&t.env),
                    )),
                    sub_invocations: std::vec![],
                }],
            }
        )]
    );
    assert_eq!(
        TokenClient::new(&t.env, &t.sac.address()).balance(&holder),
        10
    );
}

#[test]
fn push_pays_the_holder_without_auth_and_skips_held() {
    let t = setup();
    let (id, tree) = t.open(&[(10, false), (20, true)]);
    t.env.set_auths(&[]);
    assert_eq!(
        flatten(
            t.client
                .try_push(&id, &tree.leaves[1], &tree.proof(&t.env, 1))
        ),
        Err(Error::LeafHeld)
    );
    let leaf = &tree.leaves[0];
    t.client.push(&id, leaf, &tree.proof(&t.env, 0));
    let events = t.events();
    assert!(t.env.auths().is_empty());
    assert_eq!(
        events,
        std::vec![Paid {
            id,
            holder: leaf.holder.clone(),
            to: (&leaf.holder).into(),
            amount: 10,
            index: 0,
            pushed: true,
        }
        .to_xdr(&t.env, &t.contract)]
    );
    assert_eq!(t.token.balance(&leaf.holder), 10);
}
