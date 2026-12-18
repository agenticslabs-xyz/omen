//! A model's art registry: a record of the art the model made for someone, that any program can read and use. Programs
//! read accounts, not transaction logs, so each record keeps a SHA-256 fingerprint of the picture's dots and of the
//! song's notes. A program handed the art can hash it and compare. The claim instruction marks a piece as used, once,
//! by the claim key the question was asked with and a claimer, usually an address the calling program derives from its
//! own id.
//!
//! A piece is kept in the gallery, where the built-in mint can use it, or in its model's registry, where any program
//! can claim it, never both. The asker chooses: instruction 7 keeps it in the gallery and 18 in the registry, and the
//! reply's absorb must be handed that account. Must match web/omen.js.
//!
//! Registry account, PDA ["registry", model]:
//!   [0..4] "RGST"  [4] bump  [8..40] the model  [40..44] art kept so far (the next record goes in slot kept % room)
//!   [44..48] pieces claimed
//!   then records, RECORD bytes each, as many as the account holds. It starts at FIRST_SIZE and the upgrade authority
//!   can grow it.
//!
//! Record: [0..32] mind  [32..40] reply index  [40..72] claim key, which must sign a claim  [72..80] slot asked
//!   [80..112] picture name  [112..144] song name  [144] what was asked for (1 draw, 2 sing)  [145] 1 when claimed
//!   [152..184] SHA-256 of the picture's dots, zeros without a picture  [184..216] SHA-256 of the song's notes, zeros
//!   without a song  [216..248] the claimer, once claimed

use solana_program::{account_info::AccountInfo, pubkey::Pubkey};

pub const HDR: usize = 128;
pub const RECORD: usize = 248;
/// A program can create at most 10,240 bytes in one call.
pub const FIRST_SIZE: usize = 10_240;
/// Most a registry may grow to.
pub const MAX_SIZE: usize = HDR + 1024 * RECORD;

pub const G_MODEL: usize = 8;
pub const G_KEPT: usize = 40;
pub const G_CLAIMED: usize = 44;

pub const R_MIND: usize = 0;
pub const R_INDEX: usize = 32;
pub const R_CLAIM: usize = 40;
pub const R_SLOT: usize = 72;
pub const R_PIC: usize = 80;
pub const R_SONG: usize = 112;
pub const R_WANT: usize = 144;
pub const R_CLAIMED: usize = 145;
pub const R_PIC_HASH: usize = 152;
pub const R_SONG_HASH: usize = 184;
pub const R_CLAIMER: usize = 216;

/// How many records a registry of `len` bytes holds.
pub fn keep(len: usize) -> usize {
    (len - HDR) / RECORD
}

/// Where record number `n` goes in a registry of `len` bytes.
pub fn record_at(n: usize, len: usize) -> usize {
    HDR + (n % keep(len)) * RECORD
}

/// Whether `acc` is one of this program's registries. Only registry_init writes "RGST", and only at the PDA.
pub fn is_registry(program_id: &Pubkey, acc: &AccountInfo) -> bool {
    acc.owner == program_id && acc.data_len() >= HDR + RECORD && acc.try_borrow_data().map(|d| &d[0..4] == b"RGST").unwrap_or(false)
}

/// The model a registry belongs to.
pub fn model_of(acc: &AccountInfo) -> Option<Pubkey> {
    let d = acc.try_borrow_data().ok()?;
    Some(Pubkey::new_from_array(d.get(G_MODEL..G_MODEL + 32)?.try_into().ok()?))
}
