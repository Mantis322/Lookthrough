#![no_std]
//! SEP-56 vault that keeps its assets in a Blend v2 pool as non-collateral supply.

use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contracterror, contractimpl, contracttype, panic_with_error,
    symbol_short, token, vec, Address, Env, IntoVal, Map, MuxedAddress, String, Vec,
};
use stellar_contract_utils::math::{i128_fixed_point::mul_div_with_rounding, Rounding};
use stellar_tokens::{
    fungible::{
        total_supply::{FungibleTotalSupply, TotalSupply},
        Base, Compose, FungibleToken,
    },
    vault::{emit_deposit, emit_withdraw, FungibleVault, Vault as OzVault, VaultTokenError},
};

#[cfg(test)]
mod test;

const SUPPLY: u32 = 0;
const WITHDRAW: u32 = 1;
/// Blend's b_rate has 12 decimals.
const RATE_SCALAR: i128 = 1_000_000_000_000;
const DAY_LEDGERS: u32 = 17_280;

// The types below mirror Blend v2; `contracttype` maps are keyed by field name.

#[contracttype]
#[derive(Clone)]
pub struct Request {
    pub request_type: u32,
    pub address: Address,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone)]
pub struct Positions {
    pub liabilities: Map<u32, i128>,
    pub collateral: Map<u32, i128>,
    pub supply: Map<u32, i128>,
}

#[contracttype]
#[derive(Clone)]
pub struct Reserve {
    pub asset: Address,
    pub config: ReserveConfig,
    pub data: ReserveData,
    pub scalar: i128,
}

#[contracttype]
#[derive(Clone)]
pub struct ReserveConfig {
    pub index: u32,
    pub decimals: u32,
    pub c_factor: u32,
    pub l_factor: u32,
    pub util: u32,
    pub max_util: u32,
    pub r_base: u32,
    pub r_one: u32,
    pub r_two: u32,
    pub r_three: u32,
    pub reactivity: u32,
    pub supply_cap: i128,
    pub enabled: bool,
}

#[contracttype]
#[derive(Clone)]
pub struct ReserveData {
    pub d_rate: i128,
    pub b_rate: i128,
    pub ir_mod: i128,
    pub b_supply: i128,
    pub d_supply: i128,
    pub backstop_credit: i128,
    pub last_time: u64,
}

#[contractclient(name = "PoolClient")]
pub trait Pool {
    fn submit(
        e: Env,
        from: Address,
        spender: Address,
        to: Address,
        requests: Vec<Request>,
    ) -> Positions;
    fn get_positions(e: Env, address: Address) -> Positions;
    fn get_reserve(e: Env, asset: Address) -> Reserve;
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    /// The pool paid out less than the withdrawal needs.
    PoolShortfall = 1,
}

#[contracttype]
enum DataKey {
    Pool,
}

/// What the vault owns right now. Every quote is derived from this so that
/// Blend's bToken rounding is charged to the caller, never to other holders.
struct Holdings {
    idle: i128,
    b_tokens: i128,
    b_rate: i128,
    supply: i128,
}

impl Holdings {
    fn load(e: &Env) -> Self {
        let asset = OzVault::query_asset(e);
        let vault = e.current_contract_address();
        let pool = PoolClient::new(e, &pool(e));
        let reserve = pool.get_reserve(&asset);
        Holdings {
            idle: token::TokenClient::new(e, &asset).balance(&vault),
            b_tokens: pool
                .get_positions(&vault)
                .supply
                .get(reserve.config.index)
                .unwrap_or(0),
            b_rate: reserve.data.b_rate,
            supply: TotalSupply::total_supply(e),
        }
    }

    /// Asset value of `b_tokens`, as Blend computes it.
    fn value(&self, e: &Env, b_tokens: i128) -> i128 {
        mul_div_with_rounding(e, b_tokens, self.b_rate, RATE_SCALAR, Rounding::Floor)
    }

    fn b_tokens_for(&self, e: &Env, assets: i128, rounding: Rounding) -> i128 {
        mul_div_with_rounding(e, assets, RATE_SCALAR, self.b_rate, rounding)
    }

    fn total(&self, e: &Env) -> i128 {
        self.idle + self.value(e, self.b_tokens)
    }

    // The +1 terms are OpenZeppelin's virtual asset and share (offset 0).
    fn to_shares(&self, e: &Env, assets: i128, rounding: Rounding) -> i128 {
        mul_div_with_rounding(e, assets, self.supply + 1, self.total(e) + 1, rounding)
    }

    fn to_assets(&self, e: &Env, shares: i128, rounding: Rounding) -> i128 {
        mul_div_with_rounding(e, shares, self.total(e) + 1, self.supply + 1, rounding)
    }

    /// By how much supplying `assets` raises `total`.
    fn credited(&self, e: &Env, assets: i128) -> i128 {
        let minted = self.b_tokens_for(e, assets, Rounding::Floor);
        self.value(e, self.b_tokens + minted) - self.value(e, self.b_tokens)
    }

    /// Smallest deposit for which `credited` is at least `gain`.
    fn assets_to_credit(&self, e: &Env, gain: i128) -> i128 {
        if gain == 0 {
            return 0;
        }
        let target = self.value(e, self.b_tokens) + gain;
        let minted = self.b_tokens_for(e, target, Rounding::Ceil) - self.b_tokens;
        mul_div_with_rounding(e, minted, self.b_rate, RATE_SCALAR, Rounding::Ceil)
    }

    /// By how much paying out `assets` lowers `total`.
    fn cost(&self, e: &Env, assets: i128) -> i128 {
        if assets <= self.idle || assets > self.total(e) {
            return assets;
        }
        let burnt = self.b_tokens_for(e, assets - self.idle, Rounding::Ceil);
        self.total(e) - self.value(e, self.b_tokens - burnt)
    }

    /// Largest payout whose `cost` is at most `budget`.
    fn assets_for_cost(&self, e: &Env, budget: i128) -> i128 {
        if budget <= self.idle || budget > self.total(e) {
            return budget;
        }
        let kept = self.b_tokens_for(e, self.total(e) - budget, Rounding::Ceil);
        self.idle + self.value(e, self.b_tokens - kept)
    }

    fn quote_deposit(&self, e: &Env, assets: i128) -> i128 {
        require_assets(e, assets);
        self.to_shares(e, self.credited(e, assets), Rounding::Floor)
    }

    fn quote_mint(&self, e: &Env, shares: i128) -> i128 {
        require_shares(e, shares);
        self.assets_to_credit(e, self.to_assets(e, shares, Rounding::Ceil))
    }

    fn quote_withdraw(&self, e: &Env, assets: i128) -> i128 {
        require_assets(e, assets);
        self.to_shares(e, self.cost(e, assets), Rounding::Ceil)
    }

    fn quote_redeem(&self, e: &Env, shares: i128) -> i128 {
        require_shares(e, shares);
        self.assets_for_cost(e, self.to_assets(e, shares, Rounding::Floor))
    }
}

fn require_assets(e: &Env, assets: i128) {
    if assets < 0 {
        panic_with_error!(e, VaultTokenError::VaultInvalidAssetsAmount);
    }
}

fn require_shares(e: &Env, shares: i128) {
    if shares < 0 {
        panic_with_error!(e, VaultTokenError::VaultInvalidSharesAmount);
    }
}

fn pool(e: &Env) -> Address {
    e.storage()
        .instance()
        .get(&DataKey::Pool)
        .expect("set by the constructor")
}

fn submit(e: &Env, request_type: u32, amount: i128) {
    let vault = e.current_contract_address();
    let request = Request {
        request_type,
        address: OzVault::query_asset(e),
        amount,
    };
    PoolClient::new(e, &pool(e)).submit(&vault, &vault, &vault, &vec![e, request]);
}

/// Pulls the deposit, mints the shares and supplies the assets to the pool.
fn enter(
    e: &Env,
    assets: i128,
    shares: i128,
    receiver: &Address,
    from: &Address,
    operator: &Address,
) {
    extend_instance(e);
    OzVault::deposit_internal(e, receiver, assets, shares, from, operator);
    if assets > 0 {
        // Blend pulls the tokens itself, one call below `submit`.
        e.authorize_as_current_contract(vec![
            e,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: OzVault::query_asset(e),
                    fn_name: symbol_short!("transfer"),
                    args: (e.current_contract_address(), pool(e), assets).into_val(e),
                },
                sub_invocations: vec![e],
            }),
        ]);
        submit(e, SUPPLY, assets);
    }
    emit_deposit(e, operator, from, receiver, assets, shares);
}

/// Frees the assets from the pool, burns the shares and pays out.
fn exit(
    e: &Env,
    assets: i128,
    shares: i128,
    receiver: &Address,
    owner: &Address,
    operator: &Address,
    idle: i128,
) {
    extend_instance(e);
    if assets > idle {
        submit(e, WITHDRAW, assets - idle);
        let token = token::TokenClient::new(e, &OzVault::query_asset(e));
        if token.balance(&e.current_contract_address()) < assets {
            panic_with_error!(e, VaultError::PoolShortfall);
        }
    }
    OzVault::withdraw_internal(e, receiver, owner, assets, shares, operator);
    emit_withdraw(e, operator, receiver, owner, assets, shares);
}

fn extend_instance(e: &Env) {
    e.storage()
        .instance()
        .extend_ttl(29 * DAY_LEDGERS, 30 * DAY_LEDGERS);
}

#[contract]
pub struct Vault;

#[contractimpl]
impl Vault {
    pub fn __constructor(e: &Env, asset: Address, pool: Address, name: String, symbol: String) {
        OzVault::set_asset(e, asset);
        e.storage().instance().set(&DataKey::Pool, &pool);
        Base::set_metadata(e, OzVault::decimals(e), name, symbol);
    }
}

#[contractimpl(contracttrait)]
impl FungibleToken for Vault {
    type ContractType = Compose<(OzVault, TotalSupply)>;
}

#[contractimpl(contracttrait)]
impl FungibleTotalSupply for Vault {}

// OpenZeppelin's conversions only see the idle balance, so each one is replaced.
#[contractimpl(contracttrait)]
impl FungibleVault for Vault {
    fn total_assets(e: &Env) -> i128 {
        Holdings::load(e).total(e)
    }

    fn convert_to_shares(e: &Env, assets: i128) -> i128 {
        require_assets(e, assets);
        Holdings::load(e).to_shares(e, assets, Rounding::Floor)
    }

    fn convert_to_assets(e: &Env, shares: i128) -> i128 {
        require_shares(e, shares);
        Holdings::load(e).to_assets(e, shares, Rounding::Floor)
    }

    fn max_deposit(_e: &Env, _receiver: Address) -> i128 {
        i128::MAX
    }

    fn max_mint(_e: &Env, _receiver: Address) -> i128 {
        i128::MAX
    }

    fn max_withdraw(e: &Env, owner: Address) -> i128 {
        Holdings::load(e).quote_redeem(e, Base::balance(e, &owner))
    }

    fn max_redeem(e: &Env, owner: Address) -> i128 {
        let shares = Base::balance(e, &owner);
        if Holdings::load(e).quote_redeem(e, shares) == 0 {
            return 0;
        }
        shares
    }

    fn preview_deposit(e: &Env, assets: i128) -> i128 {
        Holdings::load(e).quote_deposit(e, assets)
    }

    fn preview_mint(e: &Env, shares: i128) -> i128 {
        Holdings::load(e).quote_mint(e, shares)
    }

    fn preview_withdraw(e: &Env, assets: i128) -> i128 {
        Holdings::load(e).quote_withdraw(e, assets)
    }

    fn preview_redeem(e: &Env, shares: i128) -> i128 {
        Holdings::load(e).quote_redeem(e, shares)
    }

    fn deposit(e: &Env, assets: i128, receiver: Address, from: Address, operator: Address) -> i128 {
        operator.require_auth();
        let shares = Holdings::load(e).quote_deposit(e, assets);
        if shares == 0 && assets > 0 {
            panic_with_error!(e, VaultTokenError::VaultZeroShares);
        }
        enter(e, assets, shares, &receiver, &from, &operator);
        shares
    }

    fn mint(e: &Env, shares: i128, receiver: Address, from: Address, operator: Address) -> i128 {
        operator.require_auth();
        let assets = Holdings::load(e).quote_mint(e, shares);
        enter(e, assets, shares, &receiver, &from, &operator);
        assets
    }

    fn withdraw(
        e: &Env,
        assets: i128,
        receiver: Address,
        owner: Address,
        operator: Address,
    ) -> i128 {
        operator.require_auth();
        let holdings = Holdings::load(e);
        if assets > holdings.quote_redeem(e, Base::balance(e, &owner)) {
            panic_with_error!(e, VaultTokenError::VaultExceededMaxWithdraw);
        }
        let shares = holdings.quote_withdraw(e, assets);
        exit(
            e,
            assets,
            shares,
            &receiver,
            &owner,
            &operator,
            holdings.idle,
        );
        shares
    }

    fn redeem(e: &Env, shares: i128, receiver: Address, owner: Address, operator: Address) -> i128 {
        operator.require_auth();
        if shares > Base::balance(e, &owner) {
            panic_with_error!(e, VaultTokenError::VaultExceededMaxRedeem);
        }
        let holdings = Holdings::load(e);
        let assets = holdings.quote_redeem(e, shares);
        if assets == 0 && shares > 0 {
            panic_with_error!(e, VaultTokenError::VaultZeroAssets);
        }
        exit(
            e,
            assets,
            shares,
            &receiver,
            &owner,
            &operator,
            holdings.idle,
        );
        assets
    }
}
