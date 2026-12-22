use soroban_sdk::{contractevent, Address, BytesN, MuxedAddress};

#[contractevent]
pub struct Announced {
    #[topic]
    pub id: u64,
    pub issuer: Address,
    pub asset: Address,
    pub payout: Address,
    pub total: i128,
    pub record_ledger: u32,
    pub review_secs: u64,
    pub claim_deadline: u64,
}

#[contractevent]
pub struct Cancelled {
    #[topic]
    pub id: u64,
    pub refunded: i128,
}

#[contractevent]
pub struct Published {
    #[topic]
    pub id: u64,
    pub root: BytesN<32>,
    pub leaf_count: u32,
    pub allocated: i128,
    pub report_hash: BytesN<32>,
    pub opens_at: u64,
}

#[contractevent]
pub struct Attested {
    #[topic]
    pub id: u64,
}

#[contractevent]
pub struct Paid {
    #[topic]
    pub id: u64,
    pub holder: Address,
    pub to: MuxedAddress,
    pub amount: i128,
    pub index: u32,
    pub pushed: bool,
}

#[contractevent]
pub struct HeldResolved {
    #[topic]
    pub id: u64,
    pub index: u32,
    pub holder: Address,
    pub amount: i128,
    pub child: u64,
}

#[contractevent]
pub struct Reclaimed {
    #[topic]
    pub id: u64,
    pub amount: i128,
}
