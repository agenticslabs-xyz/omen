//! Omen's collection. Anything Omen draws or sings for someone can be minted to a wallet as an NFT, once, by whoever
//! asked for it. The gallery account is the collection's update authority, so only this program can add to it. It
//! belongs to the program, not to one set of weights, so the collection carries on across retrains. Must match
//! web/gallery.js.
//!
//! Gallery account, PDA ["gallery"]:
//!   [0..4] "GLRY"  [4] bump  [5] the collection's bump  [8..40] the collection
//!   [40..44] pieces minted  [44..48] art kept so far (the next record goes in slot kept % KEEP)
//!   [48..52] the newest piece's number  [52..84] its name, zero padded
//!   [84..86] length of the metadata address  [88..216] the metadata address, without a trailing slash
//!   then records, RECORD bytes each, of art made for someone who can mint it, as many as the account holds. It
//!   starts at FIRST_SIZE and the upgrade authority can grow it.
//!
//! Record: [0..32] mind  [32..40] reply index  [40..72] claim key, which must sign the mint  [72..80] slot asked
//!   [80..112] picture name  [112..144] song name  [144] what was asked for (1 draw, 2 sing)  [145] 1 when minted
//!   [148..152] its number in the collection
//!
//! Collection, PDA ["collection"], owned by the NFT program. Each piece, PDA ["nft", mind, reply index], is named
//! after the art with its number, THE SWARM #14, and points at {metadata address}/{mind}/{reply index}.

use solana_program::{
    account_info::AccountInfo,
    instruction::{AccountMeta, Instruction},
    pubkey,
    pubkey::Pubkey,
};

/// The NFT program wallets show collections from.
pub const NFT_PROGRAM: Pubkey = pubkey!("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");
pub const COLLECTION_NAME: &str = "OMEN-1";

pub const HDR: usize = 256;
pub const RECORD: usize = 152;
/// A program can create at most 10,240 bytes in one call.
pub const FIRST_SIZE: usize = 10_240;
/// Most the gallery may grow to.
pub const MAX_SIZE: usize = HDR + 1024 * RECORD;
pub const URI_MAX: usize = 128;

pub const G_COLLECTION: usize = 8;
pub const G_MINTED: usize = 40;
pub const G_KEPT: usize = 44;
pub const G_NEWEST_NUM: usize = 48;
pub const G_NEWEST: usize = 52;
pub const G_URI_LEN: usize = 84;
pub const G_URI: usize = 88;

pub const R_MIND: usize = 0;
pub const R_INDEX: usize = 32;
pub const R_CLAIM: usize = 40;
pub const R_SLOT: usize = 72;
pub const R_PIC: usize = 80;
pub const R_SONG: usize = 112;
pub const R_WANT: usize = 144;
pub const R_MINTED: usize = 145;
pub const R_NUMBER: usize = 148;

/// How many records a gallery of `len` bytes holds.
pub fn keep(len: usize) -> usize {
    (len - HDR) / RECORD
}

/// Where record number `n` goes in a gallery of `len` bytes.
pub fn record_at(n: usize, len: usize) -> usize {
    HDR + (n % keep(len)) * RECORD
}

/// The gallery's data, if `acc` is this program's gallery. Only gallery_init writes "GLRY", and only at the PDA.
pub fn is_gallery(program_id: &Pubkey, acc: &AccountInfo) -> bool {
    acc.owner == program_id && acc.data_len() >= HDR + RECORD && acc.try_borrow_data().map(|d| &d[0..4] == b"GLRY").unwrap_or(false)
}

fn borsh_str(out: &mut Vec<u8>, s: &[u8]) {
    out.extend_from_slice(&(s.len() as u32).to_le_bytes());
    out.extend_from_slice(s);
}

/// CreateCollectionV2: [collection (w, s), update authority, payer (w, s), system] name, uri, no plugins.
pub fn create_collection(collection: &Pubkey, authority: &Pubkey, payer: &Pubkey, system: &Pubkey, uri: &[u8]) -> Instruction {
    let mut data = vec![21u8];
    borsh_str(&mut data, COLLECTION_NAME.as_bytes());
    borsh_str(&mut data, uri);
    data.extend_from_slice(&[0, 0]);
    Instruction {
        program_id: NFT_PROGRAM,
        accounts: vec![
            AccountMeta::new(*collection, true),
            AccountMeta::new_readonly(*authority, false),
            AccountMeta::new(*payer, true),
            AccountMeta::new_readonly(*system, false),
        ],
        data,
    }
}

/// CreateV2: [asset (w, s), collection (w), authority (s), payer (w, s), owner, update authority, system, log wrapper]
/// account state, name, uri, no plugins. Accounts left out are passed as the NFT program itself.
pub fn create_asset(asset: &Pubkey, collection: &Pubkey, authority: &Pubkey, payer: &Pubkey, owner: &Pubkey, system: &Pubkey, name: &[u8], uri: &[u8]) -> Instruction {
    let mut data = vec![20u8, 0];
    borsh_str(&mut data, name);
    borsh_str(&mut data, uri);
    data.extend_from_slice(&[0, 0]);
    Instruction {
        program_id: NFT_PROGRAM,
        accounts: vec![
            AccountMeta::new(*asset, true),
            AccountMeta::new(*collection, false),
            AccountMeta::new_readonly(*authority, true),
            AccountMeta::new(*payer, true),
            AccountMeta::new_readonly(*owner, false),
            AccountMeta::new_readonly(NFT_PROGRAM, false),
            AccountMeta::new_readonly(*system, false),
            AccountMeta::new_readonly(NFT_PROGRAM, false),
        ],
        data,
    }
}
