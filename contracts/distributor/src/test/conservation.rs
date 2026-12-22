//! Randomized claim, push, resolve and replay orders over two distributions sharing a token.
use super::*;

struct Rng(u64);

impl Rng {
    fn next(&mut self, below: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % below
    }
}

fn held_by_contract(t: &T) -> i128 {
    (1..=t.client.count())
        .map(|id| t.client.get(&id))
        .filter(|d| !d.cancelled && !d.reclaimed)
        .map(|d| d.total - d.paid)
        .sum()
}

#[test]
fn balances_are_conserved() {
    for seed in [1u64, 0xfeed_beef] {
        run(seed);
    }
}

fn run(seed: u64) {
    let t = setup();
    let mut rng = Rng(seed);
    let mut pending: StdVec<(u64, std::rc::Rc<Tree>, usize)> = StdVec::new();
    let mut trees = StdVec::new();
    // More than 128 leaves, so the spent bitmap spans several words.
    for count in [150usize, 133] {
        let specs: StdVec<(i128, bool)> = (0..count)
            .map(|_| (1 + rng.next(1_000_000) as i128, rng.next(10) == 0))
            .collect();
        let allocated: i128 = specs.iter().map(|s| s.0).sum();
        let leaves = t.leaves(&specs);
        let id = t.announce(allocated + 17, false);
        trees.push((id, allocated, std::rc::Rc::new(t.tree(id, leaves))));
    }
    t.past_record();
    for (id, allocated, tree) in &trees {
        t.publish(*id, tree, *allocated);
        pending.extend((0..tree.leaves.len()).map(|i| (*id, tree.clone(), i)));
    }
    t.advance(REVIEW);

    let mut done = StdVec::new();
    let mut paid_out = 0i128;
    let mut steps = 0;
    while !pending.is_empty() {
        let pick = rng.next(pending.len() as u64) as usize;
        // Leave some unclaimed for reclaim.
        let (id, tree, i) = pending.swap_remove(pick);
        let leaf = tree.leaves[i].clone();
        let proof = tree.proof(&t.env, i);
        match rng.next(8) {
            0 => continue,
            1 | 2 if leaf.held => {
                let child = t.client.resolve_held(&id, &leaf, &proof);
                let half = leaf.amount / 2;
                let specs: StdVec<(i128, bool)> = [(half, false), (leaf.amount - half, false)]
                    .into_iter()
                    .filter(|s| s.0 > 0)
                    .collect();
                let owners = std::rc::Rc::new(t.tree(child, t.leaves(&specs)));
                t.publish(child, &owners, leaf.amount);
                t.advance(REVIEW);
                pending.extend((0..specs.len()).map(|i| (child, owners.clone(), i)));
            }
            1..=4 if !leaf.held => {
                t.client.push(&id, &leaf, &proof);
                paid_out += leaf.amount;
            }
            _ => {
                assert_eq!(t.claim(id, &tree, i), Ok(()));
                paid_out += leaf.amount;
            }
        }
        done.push((id, tree, i));
        let (old_id, old_tree, old) = &done[rng.next(done.len() as u64) as usize];
        assert_eq!(t.claim(*old_id, old_tree, *old), Err(Error::AlreadySpent));
        steps += 1;
        if steps % 20 == 0 {
            assert_eq!(t.token.balance(&t.contract), held_by_contract(&t));
        }
    }
    assert_eq!(t.token.balance(&t.contract), held_by_contract(&t));
    assert!(t.client.count() > 2, "no held leaf was resolved");

    t.env.ledger().set_timestamp(DEADLINE + 1);
    for id in 1..=t.client.count() {
        t.client.reclaim(&id);
        assert_eq!(t.token.balance(&t.contract), held_by_contract(&t));
    }
    assert_eq!(t.token.balance(&t.contract), 0);
    assert_eq!(t.token.balance(&t.issuer), FUNDS - paid_out);
}
