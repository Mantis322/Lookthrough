use soroban_sdk::{
    contracterror, contracttype, Address, BytesN, Env, IntoVal, Map, Symbol, TryFromVal, Val, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotFound = 1,
    InvalidTotal = 2,
    InvalidRecordLedger = 3,
    InvalidDeadline = 4,
    TransferMismatch = 5,
    WrongStatus = 6,
    HasParent = 7,
    InvalidAllocation = 8,
    InvalidLeafCount = 9,
    NoAttestor = 10,
    NoSnapshot = 11,
    InvalidLeaf = 12,
    ProofTooLong = 13,
    InvalidProof = 14,
    AlreadySpent = 15,
    OverAllocated = 16,
    LeafHeld = 17,
    LeafNotHeld = 18,
    InvalidRecipient = 19,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Distribution {
    pub issuer: Address,
    pub asset: Address,
    pub payout: Address,
    pub total: i128,
    pub record_ledger: u32,
    pub review_secs: u64,
    pub claim_deadline: u64,
    pub attestor: Option<BytesN<1952>>,
    // `Option<(u64, u32)>` and `Option<Snapshot>` do not compile as contract type fields with
    // the SDK's testutils. A vec and a symbol-keyed map have the identical XDR encoding.
    /// `(parent id, held leaf index)`.
    pub parent: Option<Vec<Val>>,
    /// A [`Snapshot`].
    pub snapshot: Option<Map<Symbol, Val>>,
    pub attested: bool,
    pub paid: i128,
    pub cancelled: bool,
    pub reclaimed: bool,
}

impl Distribution {
    pub fn snapshot(&self, env: &Env) -> Option<Snapshot> {
        let map = self.snapshot.as_ref()?;
        // Only `Snapshot::to_map` writes this field.
        Snapshot::try_from_val(env, map.as_val()).ok()
    }
}

impl Snapshot {
    pub fn to_map(&self, env: &Env) -> Option<Map<Symbol, Val>> {
        let val: Val = self.into_val(env);
        Map::try_from_val(env, &val).ok()
    }
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Snapshot {
    pub root: BytesN<32>,
    pub leaf_count: u32,
    pub allocated: i128,
    pub report_hash: BytesN<32>,
    pub opens_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Leaf {
    pub index: u32,
    pub holder: Address,
    pub amount: i128,
    pub held: bool,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Status {
    AwaitingRecord,
    AwaitingSnapshot,
    AwaitingAttestation,
    InReview,
    Open,
    Expired,
    Cancelled,
    Reclaimed,
}
