extern crate std;

use soroban_sdk::{
    contract, contractimpl, contracttype,
    testutils::{Address as _, Events as _, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, Env, Event as _, IntoVal, Map, String, Vec,
};
use stellar_tokens::{fungible::Transfer, vault::Deposit, vault::Withdraw};

use crate::{
    Positions, Request, Reserve, ReserveConfig, ReserveData, Vault, VaultClient, VaultError,
};

const RATE_1: i128 = 1_000_000_000_000;

#[contracttype]
enum Key {
    Asset,
    Rate,
    Short,
    Supply(Address),
}

/// Blend's supply and withdraw paths, including its rounding and auth.
#[contract]
struct MockPool;

#[contractimpl]
impl MockPool {
    pub fn __constructor(e: Env, asset: Address) {
        e.storage().instance().set(&Key::Asset, &asset);
        e.storage().instance().set(&Key::Rate, &RATE_1);
    }

    pub fn set_rate(e: Env, rate: i128) {
        e.storage().instance().set(&Key::Rate, &rate);
    }

    /// Pays out `short` units less than a withdrawal asks for.
    pub fn set_short(e: Env, short: i128) {
        e.storage().instance().set(&Key::Short, &short);
    }

    pub fn submit(
        e: Env,
        from: Address,
        spender: Address,
        to: Address,
        requests: Vec<Request>,
    ) -> Positions {
        spender.require_auth();
        if from != spender {
            from.require_auth();
        }
        let asset: Address = e.storage().instance().get(&Key::Asset).unwrap();
        let rate: i128 = e.storage().instance().get(&Key::Rate).unwrap();
        let short: i128 = e.storage().instance().get(&Key::Short).unwrap_or(0);
        let token = TokenClient::new(&e, &asset);
        let pool = e.current_contract_address();
        for r in requests.iter() {
            assert_eq!(r.address, asset);
            assert!(r.amount > 0);
            let key = Key::Supply(from.clone());
            let held: i128 = e.storage().persistent().get(&key).unwrap_or(0);
            match r.request_type {
                0 => {
                    let minted = r.amount * RATE_1 / rate;
                    assert!(minted > 0);
                    e.storage().persistent().set(&key, &(held + minted));
                    token.transfer(&spender, &pool, &r.amount);
                }
                1 => {
                    let mut burn = (r.amount * RATE_1 + rate - 1) / rate;
                    let mut out = r.amount;
                    if burn > held {
                        burn = held;
                        out = held * rate / RATE_1;
                    }
                    e.storage().persistent().set(&key, &(held - burn));
                    token.transfer(&pool, &to, &(out - short));
                }
                _ => panic!("unsupported request"),
            }
        }
        Self::get_positions(e, from)
    }

    pub fn get_positions(e: Env, address: Address) -> Positions {
        let mut supply = Map::new(&e);
        if let Some(held) = e.storage().persistent().get(&Key::Supply(address)) {
            supply.set(3, held);
        }
        Positions {
            liabilities: Map::new(&e),
            collateral: Map::new(&e),
            supply,
        }
    }

    pub fn get_reserve(e: Env, asset: Address) -> Reserve {
        Reserve {
            asset,
            config: ReserveConfig {
                index: 3,
                decimals: 7,
                c_factor: 0,
                l_factor: 0,
                util: 0,
                max_util: 0,
                r_base: 0,
                r_one: 0,
                r_two: 0,
                r_three: 0,
                reactivity: 0,
                supply_cap: i128::MAX,
                enabled: true,
            },
            data: ReserveData {
                d_rate: RATE_1,
                b_rate: e.storage().instance().get(&Key::Rate).unwrap(),
                ir_mod: 0,
                b_supply: 0,
                d_supply: 0,
                backstop_credit: 0,
                last_time: 0,
            },
            scalar: 10_000_000,
        }
    }
}

struct Ctx {
    e: Env,
    asset: Address,
    pool: Address,
    vault: Address,
}

impl Ctx {
    fn new() -> Self {
        let e = Env::default();
        let asset = e
            .register_stellar_asset_contract_v2(Address::generate(&e))
            .address();
        let pool = e.register(MockPool, (asset.clone(),));
        let vault = e.register(
            Vault,
            (
                asset.clone(),
                pool.clone(),
                String::from_str(&e, "Vault Share"),
                String::from_str(&e, "vSH"),
            ),
        );
        Ctx {
            e,
            asset,
            pool,
            vault,
        }
    }

    fn v(&self) -> VaultClient<'_> {
        VaultClient::new(&self.e, &self.vault)
    }

    fn token(&self) -> TokenClient<'_> {
        TokenClient::new(&self.e, &self.asset)
    }

    fn mint_asset(&self, to: &Address, amount: i128) {
        self.e.mock_all_auths();
        StellarAssetClient::new(&self.e, &self.asset).mint(to, &amount);
    }

    fn user(&self, amount: i128) -> Address {
        let user = Address::generate(&self.e);
        self.mint_asset(&user, amount);
        user
    }

    /// Raises the b_rate and funds the pool so it can pay the interest.
    fn set_rate(&self, rate: i128) {
        self.mint_asset(&self.pool, 1_000_000_000);
        MockPoolClient::new(&self.e, &self.pool).set_rate(&rate);
    }

    fn deposit(&self, user: &Address, assets: i128) -> i128 {
        self.v().deposit(&assets, user, user, user)
    }

    fn redeem(&self, user: &Address, shares: i128) -> i128 {
        self.v().redeem(&shares, user, user, user)
    }

    fn supplied(&self) -> i128 {
        MockPoolClient::new(&self.e, &self.pool)
            .get_positions(&self.vault)
            .supply
            .get(3)
            .unwrap_or(0)
    }
}

#[test]
fn metadata() {
    let c = Ctx::new();
    assert_eq!(c.v().decimals(), c.token().decimals());
    assert_eq!(c.v().symbol(), String::from_str(&c.e, "vSH"));
    assert_eq!(c.v().name(), String::from_str(&c.e, "Vault Share"));
    assert_eq!(c.v().query_asset(), c.asset);
    assert_eq!(c.v().total_assets(), 0);
}

#[test]
fn deposits_are_one_to_one_and_supplied() {
    let c = Ctx::new();
    let (a, b) = (c.user(1_000), c.user(500));
    assert_eq!(c.v().preview_deposit(&1_000), 1_000);
    assert_eq!(c.deposit(&a, 1_000), 1_000);
    assert_eq!(c.v().mint(&500, &b, &b, &b), 500);
    assert_eq!((c.v().balance(&a), c.v().balance(&b)), (1_000, 500));
    assert_eq!(c.v().total_supply(), 1_500);
    assert_eq!(c.v().total_assets(), 1_500);
    assert_eq!(c.supplied(), 1_500);
    assert_eq!(c.token().balance(&c.vault), 0);
    assert_eq!(c.token().balance(&c.pool), 1_500);
}

#[test]
fn partial_and_full_withdraw() {
    let c = Ctx::new();
    let a = c.user(1_000);
    c.deposit(&a, 1_000);
    assert_eq!(c.v().withdraw(&400, &a, &a, &a), 400);
    assert_eq!((c.token().balance(&a), c.supplied()), (400, 600));
    assert_eq!(c.v().max_redeem(&a), 600);
    assert_eq!(c.redeem(&a, 600), 600);
    assert_eq!((c.token().balance(&a), c.supplied()), (1_000, 0));
    assert_eq!((c.v().total_supply(), c.v().total_assets()), (0, 0));
}

#[test]
fn yield_from_b_rate() {
    let c = Ctx::new();
    let a = c.user(1_000);
    c.deposit(&a, 1_000);
    c.set_rate(RATE_1 * 11 / 10);
    assert_eq!(c.v().total_assets(), 1_100);
    // The virtual share keeps the last unit of yield: floor(1000 * 1101 / 1001).
    assert_eq!(c.v().max_withdraw(&a), 1_098);
    let b = c.user(1_100);
    let shares = c.deposit(&b, 1_100);
    assert!(shares < 1_100);
    assert!(c.v().max_withdraw(&b) <= 1_100);
    let max = c.v().max_withdraw(&a);
    assert!(c.v().withdraw(&max, &a, &a, &a) <= 1_000);
    assert_eq!(c.token().balance(&a), max);
}

#[test]
fn first_deposit_with_accrued_b_rate_gets_only_what_the_pool_credits() {
    let c = Ctx::new();
    c.set_rate(RATE_1 * 11 / 10);
    let a = c.user(1_000);
    // Blend mints floor(1000 / 1.1) = 909 bTokens, worth 999.
    assert_eq!(c.v().preview_deposit(&1_000), 999);
    assert_eq!(c.deposit(&a, 1_000), 999);
    assert_eq!(c.v().total_assets(), 999);
}

#[test]
fn mint_charges_enough_for_the_shares() {
    let c = Ctx::new();
    c.set_rate(1_234_567_890_123);
    let a = c.user(10_000);
    let assets = c.v().preview_mint(&1_000);
    assert_eq!(c.v().mint(&1_000, &a, &a, &a), assets);
    assert_eq!(c.v().balance(&a), 1_000);
    assert!(c.v().total_assets() >= 1_000);
}

#[test]
fn rounding_never_lowers_the_share_price() {
    let c = Ctx::new();
    let a = c.user(1_000_000);
    let mut last = (1, 1);
    let mut check = |c: &Ctx| {
        let now = (c.v().total_assets() + 1, c.v().total_supply() + 1);
        assert!(now.0 * last.1 >= last.0 * now.1, "{now:?} < {last:?}");
        last = now;
    };
    for (i, rate) in [
        1_000_000_000_001,
        1_333_333_333_333,
        2_718_281_828_459,
        7_000_000_000_003,
    ]
    .into_iter()
    .enumerate()
    {
        c.set_rate(rate);
        let n = 101 + i as i128 * 13;
        c.deposit(&a, n);
        check(&c);
        c.v().mint(&17, &a, &a, &a);
        check(&c);
        c.v().withdraw(&11, &a, &a, &a);
        check(&c);
        c.redeem(&a, 23);
        check(&c);
    }
    let all = c.v().balance(&a);
    assert_eq!(c.v().max_redeem(&a), all);
    c.redeem(&a, all);
    assert_eq!(c.v().total_supply(), 0);
}

#[test]
fn donation_is_shared_and_paid_out_from_idle_first() {
    let c = Ctx::new();
    let a = c.user(1_000);
    c.deposit(&a, 1_000);
    c.mint_asset(&c.vault, 500);
    assert_eq!(c.v().total_assets(), 1_500);
    c.v().withdraw(&300, &a, &a, &a);
    assert_eq!(c.supplied(), 1_000);
    assert_eq!(c.token().balance(&c.vault), 200);
    let rest = c.v().max_withdraw(&a);
    c.v().withdraw(&rest, &a, &a, &a);
    assert!(c.token().balance(&a) >= 1_498);
}

#[test]
fn inflation_attack_does_not_pay() {
    let c = Ctx::new();
    let attacker = c.user(10_001);
    c.deposit(&attacker, 1);
    c.mint_asset(&c.vault, 10_000);
    let victim = c.user(20_000);
    c.deposit(&victim, 20_000);
    // Offset 0 makes the attack unprofitable, not free of loss: the victim's shares
    // round down to 3, but the attacker loses about twice what the victim does.
    assert_eq!(c.v().balance(&victim), 3);
    assert_eq!(c.v().max_withdraw(&victim), 18_001);
    assert_eq!(c.redeem(&attacker, 1), 6_000); // put in 10_001

    // A deposit worth less than one share is refused rather than taken.
    let small = c.user(1);
    let err = c.v().try_deposit(&1, &small, &small, &small);
    assert_eq!(err, Err(Ok(soroban_sdk::Error::from_contract_error(411))));
}

#[test]
fn pool_returning_too_little_fails() {
    let c = Ctx::new();
    let a = c.user(1_000);
    c.deposit(&a, 1_000);
    MockPoolClient::new(&c.e, &c.pool).set_short(&1);
    let short = Err(Ok(VaultError::PoolShortfall.into()));
    assert_eq!(c.v().try_redeem(&1_000, &a, &a, &a), short);
    assert_eq!(c.v().try_withdraw(&10, &a, &a, &a), short);
    assert_eq!((c.v().balance(&a), c.supplied()), (1_000, 1_000));
}

#[test]
fn cannot_exceed_own_position() {
    let c = Ctx::new();
    let (a, b) = (c.user(1_000), c.user(1_000));
    c.deposit(&a, 1_000);
    c.deposit(&b, 1_000);
    let err = |code| Err(Ok(soroban_sdk::Error::from_contract_error(code)));
    assert_eq!(c.v().try_withdraw(&1_001, &a, &a, &a), err(407));
    assert_eq!(c.v().try_redeem(&1_001, &a, &a, &a), err(408));
    assert_eq!(c.v().try_deposit(&-1, &a, &a, &a), err(403));
}

#[test]
fn nobody_redeems_anothers_shares() {
    let c = Ctx::new();
    let (a, thief) = (c.user(1_000), c.user(0));
    c.deposit(&a, 1_000);

    // The thief signs as operator but has no allowance.
    assert!(c.v().try_redeem(&100, &thief, &a, &thief).is_err());
    assert!(c.v().try_withdraw(&100, &thief, &a, &thief).is_err());

    // The thief names the owner as operator without the owner's signature.
    c.e.mock_auths(&[MockAuth {
        address: &thief,
        invoke: &MockAuthInvoke {
            contract: &c.vault,
            fn_name: "redeem",
            args: (100_i128, &thief, &a, &a).into_val(&c.e),
            sub_invokes: &[],
        },
    }]);
    assert!(c.v().try_redeem(&100, &thief, &a, &a).is_err());
    assert_eq!(c.v().balance(&a), 1_000);
}

#[test]
fn allowance_lets_an_operator_redeem() {
    let c = Ctx::new();
    let (a, op) = (c.user(1_000), c.user(0));
    c.deposit(&a, 1_000);
    c.v().approve(&a, &op, &100, &1_000);
    c.v().redeem(&100, &op, &a, &op);
    assert_eq!((c.v().balance(&a), c.token().balance(&op)), (900, 100));
    assert!(c.v().try_redeem(&1, &op, &a, &op).is_err());
}

#[test]
fn depositor_signature_is_enough() {
    let c = Ctx::new();
    let a = c.user(1_000);
    c.e.mock_auths(&[MockAuth {
        address: &a,
        invoke: &MockAuthInvoke {
            contract: &c.vault,
            fn_name: "deposit",
            args: (1_000_i128, &a, &a, &a).into_val(&c.e),
            sub_invokes: &[MockAuthInvoke {
                contract: &c.asset,
                fn_name: "transfer",
                args: (&a, &c.vault, 1_000_i128).into_val(&c.e),
                sub_invokes: &[],
            }],
        },
    }]);
    // The pool's pull from the vault is covered only by the vault's own authorization.
    c.deposit(&a, 1_000);
    assert_eq!(c.supplied(), 1_000);

    c.e.mock_auths(&[MockAuth {
        address: &a,
        invoke: &MockAuthInvoke {
            contract: &c.vault,
            fn_name: "redeem",
            args: (1_000_i128, &a, &a, &a).into_val(&c.e),
            sub_invokes: &[],
        },
    }]);
    c.redeem(&a, 1_000);
    assert_eq!(c.token().balance(&a), 1_000);
}

#[test]
fn events() {
    let c = Ctx::new();
    let (a, b) = (c.user(1_000), c.user(0));
    let own = || c.e.events().all().filter_by_contract(&c.vault);

    c.v().deposit(&1_000, &b, &a, &a);
    let deposit = Deposit {
        operator: a.clone(),
        from: a.clone(),
        receiver: b.clone(),
        assets: 1_000,
        shares: 1_000,
    };
    assert_eq!(own(), std::vec![deposit.to_xdr(&c.e, &c.vault)]);

    c.v().transfer(&b, &a, &600);
    let transfer = Transfer {
        from: b.clone(),
        to: a.clone(),
        amount: 600,
    };
    assert_eq!(own(), std::vec![transfer.to_xdr(&c.e, &c.vault)]);

    c.v().redeem(&600, &b, &a, &a);
    let withdraw = Withdraw {
        operator: a.clone(),
        receiver: b.clone(),
        owner: a.clone(),
        assets: 600,
        shares: 600,
    };
    assert_eq!(own(), std::vec![withdraw.to_xdr(&c.e, &c.vault)]);
}
