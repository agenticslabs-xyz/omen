//! Omen-1. A character GRU that runs inside Solana transactions.
//!
//! Model account (created by the client, owned by this program): 80 byte header, then the model blob.
//!   [0..4] "SOLM"  [4] state, 0 = being written, 1 = frozen  [8..12] blob length u32
//!   [16..48] authority  [48..80] sha256 of the blob, set when frozen
//!
//! Mind account, PDA ["mind", model]. Omen's working memory. Every finished reply replaces its state.
//!   [0..4] "MIND"  [4..8] questions heard as requests to draw or sing (u32)  [8..40] model  [40..48] birth slot  [48..56] asks  [56..64] letters
//!   [64..72] last slot  [72..72+H] hidden state (i8)
//!
//! Reply account, PDA ["reply", mind, index u64 LE] for a question, ["entry", mind, number u64 LE] for a journal
//! entry. One question or entry and Omen's answer while it is being made.
//!   [0..4] "RPLY"  [4] phase, 3 = drawing, 4 = singing, 1 = writing, 2 = done  [5] 1 when the last character
//!   written was ">"
//!   [6] where art with a claim key is kept: 0 the gallery, 1 the model's registry
//!   [8..40] mind  [40..48] index  [48..56] slot asked  [56..64] mind letters before this reply
//!   [64..72] age in slots when asked  [72..76] rng u32  [76..78] question length  [78..80] characters sampled
//!   [80..82] text length  [82..84] text max  [84..86] topic  [88..120] payer, who gets the rent back
//!   What the chain said when the question was asked:
//!   [120..128] epoch  [128..136] slot index in the epoch  [136..144] slots in the epoch  [144..152] unix time
//!   [152..160] most recent slot in the slot hashes sysvar  [160..192] its bank hash  [192..200] router lead
//!   [200] kind, 0 = question, 1 = journal entry  [201] 1 when the question named an address the program read
//!   [202] mood: a journal entry's own, or the last finished entry's for a question (255 none)
//!   [203] a journal entry's count of entries in a row with no questions before it
//!   [204..206] skipped slots among the slot hashes  [208..216] questions since the last journal entry
//!   [216..224] seconds since the last journal entry  [224..228] mind drift since then, tenths of a percent
//!   [228..232] journal entries finished (a question) or this entry's number (an entry)
//!   The address a question named: [232..240] lamports  [240..248] data length  [248..280] owner  [280..312] address
//!   [312..320] art requests since the last journal entry (journal entries)
//!   [320..352] claim key: who may mint this reply's art (a question with art; zeros for none)
//!   What the collection held when the reply opened: [352..356] pieces minted  [356..360] the newest piece's number
//!   [360..392] its name  [392..396] pieces minted since the last journal entry (journal entries)
//!   [400..400+H] hidden state  [400+H..400+2H] the mind state the reply started from
//!   then the question (ASCII), then the reply text (ASCII), then the art region (see ART_* below)
//!
//! Art account (created like the model account, ART2 blob, same authority as the weights): a picture network, a
//! song GRU and the words Omen names its art with. A reply that asks for art draws and sings first, from the mind the
//! question found, then names what it made, then writes.
//!
//! Ask routes the question to a topic and starts the writer from that topic's state mixed with the mind.
//! The writer can write ">" and a code letter; the program puts the value it read at ask time in its place.
//!
//! Absorb folds a finished reply into the mind, logs everything needed to recompute it, then closes the reply
//! and returns its rent to the payer. The transaction logs keep the evidence after the account is gone. Art made for
//! a question that carries a claim key is kept in the gallery, where that key can mint it (see gallery.rs), or in its
//! model's registry, where that key can claim it for any program (see registry.rs).
#![allow(unexpected_cfgs)]

pub mod art;
pub mod gallery;
pub mod gru;
pub mod journal;
pub mod registry;
pub mod router;

use art::{art_input, commas, Art, NAME_MAX, NOTES_MAX, PIC_MAX, SONG_H_MAX};
use gru::Model;
use solana_program::{
    account_info::AccountInfo,
    clock::Clock,
    epoch_schedule::EpochSchedule,
    hash::Hash,
    hash::hashv,
    log::sol_log_data,
    msg,
    program::{invoke_signed, set_return_data},
    program_error::ProgramError,
    pubkey::Pubkey,
    rent::Rent,
    system_instruction, system_program,
    sysvar::{self, Sysvar},
};

#[cfg(not(feature = "no-entrypoint"))]
solana_program::entrypoint!(process);

const HDR: usize = 80;
const MIND_HDR: usize = 72;
pub const REPLY_HDR: usize = 400;
/// A reply nobody finished can be closed this many slots after it was asked, about half an hour.
pub const EXPIRE_SLOTS: u64 = 4_500;
pub const MAX_QUERY: usize = 96;
/// Most characters the writer may sample for one reply, and most bytes of text once live values are filled in.
pub const MAX_RAW: usize = 220;
pub const MAX_REPLY: usize = 240;

/// Reply header fields after the original 200 bytes.
pub const R_KEEP: usize = 6;
pub const R_KIND: usize = 200;
pub const R_SUBJECT: usize = 201;
pub const R_MOOD: usize = 202;
pub const R_SKIPPED: usize = 204;
pub const R_QUESTIONS: usize = 208;
pub const R_SECONDS: usize = 216;
pub const R_DRIFT: usize = 224;
pub const R_ENTRIES: usize = 228;
pub const R_LAMPORTS: usize = 232;
pub const R_DATA_LEN: usize = 240;
pub const R_OWNER: usize = 248;
pub const R_ADDRESS: usize = 280;
pub const R_QUIET: usize = 203;
pub const R_ART_ASKS: usize = 312;
pub const R_CLAIM: usize = 320;
pub const R_MINTED: usize = 352;
pub const R_NEWEST_NUM: usize = 356;
pub const R_NEWEST: usize = 360;
pub const R_MINTS: usize = 392;
pub const KIND_ASK: u8 = 0;
pub const KIND_ENTRY: u8 = 1;
const NO_MOOD: u8 = 255;

/// The art region, after the text. Offsets from its start.
pub const ART_KEY: usize = 0;
pub const ART_PX: usize = 32;
pub const ART_NOTES: usize = ART_PX + PIC_MAX * PIC_MAX;
pub const ART_SONG_H: usize = ART_NOTES + NOTES_MAX;
pub const ART_RNG: usize = ART_SONG_H + SONG_H_MAX;
pub const ART_ROWS: usize = ART_RNG + 4;
pub const ART_SUNG: usize = ART_ROWS + 1;
pub const ART_MODE: usize = ART_ROWS + 2;
pub const ART_TONIC: usize = ART_ROWS + 3;
/// What the question asked for: WANT_DRAW, WANT_SING or both.
pub const ART_WANT: usize = ART_ROWS + 4;
/// The names Omen gave the picture and the song, zero padded.
pub const ART_PIC_NAME: usize = (ART_WANT + 1 + 7) & !7;
pub const ART_SONG_NAME: usize = ART_PIC_NAME + NAME_MAX;
pub const ART_REGION: usize = ART_SONG_NAME + NAME_MAX;
pub const WANT_DRAW: u8 = 1;
pub const WANT_SING: u8 = 2;
/// Picture rows drawn and notes sung per step transaction.
pub const DRAW_ROWS: usize = 8;
pub const SING_NOTES: usize = 8;

pub const DRAWING: u8 = 3;
pub const SINGING: u8 = 4;
pub const WRITING: u8 = 1;
pub const DONE: u8 = 2;

fn err(code: u32) -> ProgramError {
    ProgramError::Custom(code)
}
fn u16_at(d: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([d[o], d[o + 1]])
}
fn u32_at(d: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(d[o..o + 4].try_into().unwrap())
}
fn u64_at(d: &[u8], o: usize) -> u64 {
    u64::from_le_bytes(d[o..o + 8].try_into().unwrap())
}
fn put16(d: &mut [u8], o: usize, v: u16) {
    d[o..o + 2].copy_from_slice(&v.to_le_bytes());
}
fn put32(d: &mut [u8], o: usize, v: u32) {
    d[o..o + 4].copy_from_slice(&v.to_le_bytes());
}
fn put64(d: &mut [u8], o: usize, v: u64) {
    d[o..o + 8].copy_from_slice(&v.to_le_bytes());
}

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> Result<(), ProgramError> {
    let (&tag, rest) = data.split_first().ok_or(ProgramError::InvalidInstructionData)?;
    match tag {
        0 => init_model(program_id, accounts, rest),
        1 => write_model(program_id, accounts, rest),
        2 => finalize_model(program_id, accounts),
        3 => run(program_id, accounts, rest),
        6 => boot(program_id, accounts, rest),
        7 => ask(program_id, accounts, rest, 0),
        8 => step(program_id, accounts, rest),
        9 => absorb(program_id, accounts),
        10 => expire(program_id, accounts),
        11 => journal_init(program_id, accounts, rest),
        12 => journal_open(program_id, accounts, rest),
        13 => gallery_init(program_id, accounts, rest),
        14 => mint(program_id, accounts, rest),
        15 => gallery_grow(program_id, accounts, rest),
        16 => registry_init(program_id, accounts, rest),
        17 => claim(program_id, accounts, rest),
        18 => ask(program_id, accounts, rest, 1),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

fn owned_writable(program_id: &Pubkey, a: &AccountInfo) -> Result<(), ProgramError> {
    if a.owner != program_id {
        return Err(ProgramError::IncorrectProgramId);
    }
    if !a.is_writable {
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(())
}

fn authorised(model: &[u8], who: &AccountInfo) -> Result<(), ProgramError> {
    if !who.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if &model[16..48] != who.key.as_ref() {
        return Err(err(1));
    }
    if model[4] != 0 {
        return Err(err(2)); // frozen
    }
    Ok(())
}

/// 0: [model (w), authority (s)] blob_len u32
fn init_model(program_id: &Pubkey, accounts: &[AccountInfo], d: &[u8]) -> Result<(), ProgramError> {
    let [model, authority, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    owned_writable(program_id, model)?;
    if !authority.is_signer || d.len() < 4 {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let blob_len = u32_at(d, 0) as usize;
    let mut m = model.try_borrow_mut_data()?;
    if m.len() != HDR + blob_len {
        return Err(ProgramError::InvalidAccountData);
    }
    if m[0..4] != [0, 0, 0, 0] {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    m[0..4].copy_from_slice(b"SOLM");
    m[8..12].copy_from_slice(&(blob_len as u32).to_le_bytes());
    m[16..48].copy_from_slice(authority.key.as_ref());
    Ok(())
}

/// 1: [model (w), authority (s)] offset u32, bytes
fn write_model(program_id: &Pubkey, accounts: &[AccountInfo], d: &[u8]) -> Result<(), ProgramError> {
    let [model, authority, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    owned_writable(program_id, model)?;
    let mut m = model.try_borrow_mut_data()?;
    if &m[0..4] != b"SOLM" || d.len() < 4 {
        return Err(ProgramError::InvalidAccountData);
    }
    authorised(&m, authority)?;
    let off = HDR + u32_at(d, 0) as usize;
    let bytes = &d[4..];
    if off + bytes.len() > m.len() {
        return Err(ProgramError::InvalidArgument);
    }
    m[off..off + bytes.len()].copy_from_slice(bytes);
    Ok(())
}

/// 2: [model (w), authority (s)] check the blob parses, store its sha256 and freeze it for good.
fn finalize_model(program_id: &Pubkey, accounts: &[AccountInfo]) -> Result<(), ProgramError> {
    let [model, authority, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    owned_writable(program_id, model)?;
    let mut m = model.try_borrow_mut_data()?;
    if &m[0..4] != b"SOLM" {
        return Err(ProgramError::InvalidAccountData);
    }
    authorised(&m, authority)?;
    let hash = {
        let blob = &m[HDR..];
        if blob.starts_with(b"ART") {
            let a = Art::parse(blob).ok_or(err(3))?;
            msg!("art song H={} picture {}x{} bytes={}", a.song.model.h, a.pic.size, a.pic.size, blob.len());
        } else {
            let parsed = Model::parse(blob).ok_or(err(3))?;
            msg!("model H={} V={} bytes={}", parsed.h, parsed.v, blob.len());
        }
        hashv(&[blob]).to_bytes()
    };
    m[48..80].copy_from_slice(&hash);
    m[4] = 1;
    msg!("frozen sha256 {}", solana_program::hash::Hash::new_from_array(hash));
    Ok(())
}

fn frozen_model<'a>(program_id: &Pubkey, data: &'a [u8], owner: &Pubkey) -> Result<Model<'a>, ProgramError> {
    if owner != program_id || data.len() < HDR || &data[0..4] != b"SOLM" || data[4] != 1 {
        return Err(err(4));
    }
    Model::parse(&data[HDR..]).ok_or(err(3))
}

/// 3: [model] tau u16, rng u32, n_gen u8, h[H] (i8), feed[..] (vocab indices)
/// Pure: feeds the given characters, then samples n_gen more. Nothing is written.
/// Return data: rng u32, h[H], generated vocab indices.
fn run(program_id: &Pubkey, accounts: &[AccountInfo], d: &[u8]) -> Result<(), ProgramError> {
    let [model, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    let md = model.try_borrow_data()?;
    let m = frozen_model(program_id, &md, model.owner)?;
    let hh = m.h;
    if d.len() < 7 + hh {
        return Err(ProgramError::InvalidInstructionData);
    }
    let tau = u16_at(d, 0);
    let mut rng = u32_at(d, 2);
    let n_gen = d[6] as usize;
    let mut h: Vec<i8> = d[7..7 + hh].iter().map(|&b| b as i8).collect();
    let feed = &d[7 + hh..];
    let mut hu = vec![0u8; hh];
    let mut hn = vec![0i8; hh];
    let mut logits = vec![0i64; m.v];
    for &c in feed {
        if c as usize >= m.v {
            return Err(ProgramError::InvalidInstructionData);
        }
        m.step(c as usize, &mut h, &mut hu, &mut hn);
    }
    let mut out = Vec::with_capacity(4 + hh + n_gen);
    out.extend_from_slice(&[0; 4]);
    out.extend(core::iter::repeat(0).take(hh));
    for _ in 0..n_gen {
        let (c, r) = m.sample(&h, &mut hu, &mut logits, tau, rng, usize::MAX);
        rng = r;
        out.push(c as u8);
        m.step(c, &mut h, &mut hu, &mut hn);
    }
    out[0..4].copy_from_slice(&rng.to_le_bytes());
    for (o, v) in out[4..4 + hh].iter_mut().zip(h.iter()) {
        *o = *v as u8;
    }
    set_return_data(&out);
    Ok(())
}

fn create_pda<'a>(
    program_id: &Pubkey,
    payer: &AccountInfo<'a>,
    target: &AccountInfo<'a>,
    system: &AccountInfo<'a>,
    space: usize,
    seeds: &[&[u8]],
) -> Result<(), ProgramError> {
    if system.key != &system_program::ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    let lamports = Rent::get()?.minimum_balance(space);
    invoke_signed(
        &system_instruction::create_account(payer.key, target.key, lamports, space as u64, program_id),
        &[payer.clone(), target.clone(), system.clone()],
        &[seeds],
    )
}

/// 6: [mind (w), model, payer (s, w), system] bump u8. Creates Omen's mind. Once per model.
fn boot(program_id: &Pubkey, accounts: &[AccountInfo], d: &[u8]) -> Result<(), ProgramError> {
    let [mind, model, payer, system, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    let bump = *d.first().ok_or(ProgramError::InvalidInstructionData)?;
    let hh = {
        let md = model.try_borrow_data()?;
        frozen_model(program_id, &md, model.owner)?.h
    };
    let seeds: &[&[u8]] = &[b"mind", model.key.as_ref(), &[bump]];
    if Pubkey::create_program_address(seeds, program_id)? != *mind.key {
        return Err(ProgramError::InvalidSeeds);
    }
    create_pda(program_id, payer, mind, system, MIND_HDR + hh, seeds)?;
    let slot = Clock::get()?.slot;
    let mut s = mind.try_borrow_mut_data()?;
    s[0..4].copy_from_slice(b"MIND");
    s[8..40].copy_from_slice(model.key.as_ref());
    put64(&mut s, 40, slot);
    put64(&mut s, 64, slot);
    msg!("OMEN-1 ONLINE. SLOT {}.", slot);
    Ok(())
}

/// Vocab index for an ASCII byte, after folding lower case to upper case. None if Omen has no such character.
fn vocab_index(vocab: &[u8], b: u8) -> Option<u8> {
    let b = b.to_ascii_uppercase();
    vocab.iter().position(|&v| v == b).map(|i| i as u8)
}

// ---------- what the chain says ----------

/// What the program reads from the chain when a reply opens.
struct Chain {
    slot: u64,
    epoch: u64,
    slot_index: u64,
    slots_in_epoch: u64,
    unix: i64,
    hash_slot: u64,
    bank_hash: [u8; 32],
    /// Slots skipped between the oldest and newest entries of the slot hashes sysvar.
    skipped: u32,
}

fn read_chain(hashes: &AccountInfo) -> Result<Chain, ProgramError> {
    if hashes.key != &sysvar::slot_hashes::ID {
        return Err(ProgramError::InvalidArgument);
    }
    let clock = Clock::get()?;
    let schedule = EpochSchedule::get()?;
    let (mut epoch, mut slot_index) = schedule.get_epoch_and_slot_index(clock.slot);
    let mut slots_in_epoch = schedule.get_slots_in_epoch(epoch);
    if epoch != clock.epoch {
        // The clock's epoch is the one the bank runs. If the schedule account disagrees with it,
        // fall back to the standard 432,000 slot epoch.
        const STANDARD: u64 = 432_000;
        epoch = clock.epoch;
        slots_in_epoch = STANDARD;
        let start = epoch.saturating_mul(STANDARD);
        slot_index = if clock.slot >= start && clock.slot - start < STANDARD { clock.slot - start } else { 0 };
    }
    let mut c = Chain { slot: clock.slot, epoch, slot_index, slots_in_epoch, unix: clock.unix_timestamp, hash_slot: 0, bank_hash: [0; 32], skipped: 0 };
    // Slot hashes: u64 count, then (slot u64, hash [32]) newest first.
    let hd = hashes.try_borrow_data()?;
    let n = if hd.len() >= 8 { (u64_at(&hd, 0) as usize).min((hd.len() - 8) / 40) } else { 0 };
    if n > 0 {
        c.hash_slot = u64_at(&hd, 8);
        c.bank_hash.copy_from_slice(&hd[16..48]);
        let oldest = u64_at(&hd, 8 + (n - 1) * 40);
        c.skipped = (c.hash_slot.saturating_sub(oldest) + 1).saturating_sub(n as u64).min(u32::MAX as u64) as u32;
    }
    Ok(c)
}

/// Fills the header every reply shares, from the index on.
#[allow(clippy::too_many_arguments)]
fn open_header(r: &mut [u8], mind: &Pubkey, index: u64, c: &Chain, letters: u64, age: u64, rng: u32, qlen: usize, topic: usize, payer: &Pubkey, lead: i64, phase: u8) {
    r[0..4].copy_from_slice(b"RPLY");
    r[4] = phase;
    r[8..40].copy_from_slice(mind.as_ref());
    put64(r, 40, index);
    put64(r, 48, c.slot);
    put64(r, 56, letters);
    put64(r, 64, age);
    r[72..76].copy_from_slice(&rng.to_le_bytes());
    put16(r, 76, qlen as u16);
    put16(r, 82, MAX_REPLY as u16);
    put16(r, 84, topic as u16);
    r[88..120].copy_from_slice(payer.as_ref());
    put64(r, 120, c.epoch);
    put64(r, 128, c.slot_index);
    put64(r, 136, c.slots_in_epoch);
    put64(r, 144, c.unix as u64);
    put64(r, 152, c.hash_slot);
    r[160..192].copy_from_slice(&c.bank_hash);
    put64(r, 192, lead as u64);
    put16(r, R_SKIPPED, c.skipped.min(u16::MAX as u32) as u16);
}

/// How this reply's lines start in the logs. Questions and journal entries count separately.
fn tag(r: &[u8]) -> String {
    if r[R_KIND] == KIND_ENTRY {
        format!("OMEN-1 J#{}", u64_at(r, 40))
    } else {
        format!("OMEN-1 #{}", u64_at(r, 40))
    }
}

// ---------- reading an address ----------

const B58: &[u8; 58] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/// The first run of 32 to 44 letters and digits in the question, decoded, if it is a canonical base58 address.
/// web/omen.js findAddress must agree.
pub fn find_address(q: &[u8]) -> Option<[u8; 32]> {
    let mut i = 0;
    while i < q.len() {
        if !q[i].is_ascii_alphanumeric() {
            i += 1;
            continue;
        }
        let start = i;
        while i < q.len() && q[i].is_ascii_alphanumeric() {
            i += 1;
        }
        let run = &q[start..i];
        if (32..=44).contains(&run.len()) {
            return b58_32(run);
        }
    }
    None
}

fn b58_32(s: &[u8]) -> Option<[u8; 32]> {
    let mut out = [0u8; 32];
    for &ch in s {
        let mut carry = B58.iter().position(|&a| a == ch)? as u32;
        for b in out.iter_mut().rev() {
            carry += (*b as u32) * 58;
            *b = carry as u8;
            carry >>= 8;
        }
        if carry != 0 {
            return None;
        }
    }
    // Canonical: one leading "1" for each leading zero byte.
    let ones = s.iter().take_while(|&&c| c == b'1').count();
    let zeros = out.iter().take_while(|&&b| b == 0).count();
    if ones != zeros {
        return None;
    }
    Some(out)
}

mod owners {
    use solana_program::{pubkey, pubkey::Pubkey};
    pub const SYSTEM: Pubkey = pubkey!("11111111111111111111111111111111");
    pub const TOKEN: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    pub const TOKEN_2022: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
    pub const STAKE: Pubkey = pubkey!("Stake11111111111111111111111111111111111111");
    pub const VOTE: Pubkey = pubkey!("Vote111111111111111111111111111111111111111");
    pub const SYSVAR: Pubkey = pubkey!("Sysvar1111111111111111111111111111111111111");
    pub const UPGRADEABLE: Pubkey = pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");
    pub const LOADER_2: Pubkey = pubkey!("BPFLoader2111111111111111111111111111111111");
    pub const NATIVE: Pubkey = pubkey!("NativeLoader1111111111111111111111111111111");
    pub const LOADER_4: Pubkey = pubkey!("LoaderV411111111111111111111111111111111111");
}

/// What kind of account an address is, as Omen says it.
fn subject_kind(r: &[u8], program_id: &Pubkey) -> &'static str {
    let owner = Pubkey::new_from_array(r[R_OWNER..R_OWNER + 32].try_into().unwrap());
    let (lamports, len, exec) = (u64_at(r, R_LAMPORTS), u64_at(r, R_DATA_LEN), r[R_SUBJECT] & 2 != 0);
    if lamports == 0 && len == 0 {
        "AN EMPTY ADDRESS"
    } else if exec {
        "A PROGRAM"
    } else if &owner == program_id {
        "ONE OF MY OWN ACCOUNTS"
    } else if owner == owners::SYSTEM {
        if len == 0 { "A WALLET" } else { "A SYSTEM ACCOUNT WITH DATA" }
    } else if owner == owners::TOKEN || owner == owners::TOKEN_2022 {
        "AN SPL TOKEN ACCOUNT"
    } else if owner == owners::STAKE {
        "A STAKE ACCOUNT"
    } else if owner == owners::VOTE {
        "A VOTE ACCOUNT"
    } else if owner == owners::SYSVAR {
        "A SYSVAR"
    } else if owner == owners::UPGRADEABLE {
        "A PROGRAM DATA ACCOUNT"
    } else {
        "A DATA ACCOUNT"
    }
}

/// Who owns the address, as Omen says it.
fn subject_owner(r: &[u8], program_id: &Pubkey, out: &mut Vec<u8>) {
    let owner = Pubkey::new_from_array(r[R_OWNER..R_OWNER + 32].try_into().unwrap());
    let name = if &owner == program_id {
        "MY OWN PROGRAM"
    } else if owner == owners::SYSTEM {
        "THE SYSTEM PROGRAM"
    } else if owner == owners::TOKEN {
        "THE SPL TOKEN PROGRAM"
    } else if owner == owners::TOKEN_2022 {
        "THE TOKEN 2022 PROGRAM"
    } else if owner == owners::STAKE {
        "THE STAKE PROGRAM"
    } else if owner == owners::VOTE {
        "THE VOTE PROGRAM"
    } else if owner == owners::SYSVAR {
        "THE SYSVAR PROGRAM"
    } else if owner == owners::UPGRADEABLE {
        "THE UPGRADEABLE LOADER"
    } else if owner == owners::LOADER_2 {
        "THE BPF LOADER"
    } else if owner == owners::NATIVE {
        "THE NATIVE LOADER"
    } else if owner == owners::LOADER_4 {
        "LOADER V4"
    } else {
        out.extend_from_slice(b"PROGRAM ");
        out.extend_from_slice(&owner.to_string().as_bytes()[..8]);
        return;
    };
    out.extend_from_slice(name.as_bytes());
}

/// Lamports as SOL: whole SOL with commas, then up to nine decimals without trailing zeros.
fn sol(lamports: u64, out: &mut Vec<u8>) {
    commas(lamports / 1_000_000_000, out);
    let mut frac = lamports % 1_000_000_000;
    if frac == 0 {
        return;
    }
    let mut digits = 9;
    while frac % 10 == 0 {
        frac /= 10;
        digits -= 1;
    }
    out.push(b'.');
    let s = frac.to_string();
    for _ in s.len()..digits {
        out.push(b'0');
    }
    out.extend_from_slice(s.as_bytes());
}

// ---------- the journal ----------

/// The finished entry count and last mood from a journal account, if `acc` is this mind's journal.
fn journal_state(program_id: &Pubkey, acc: &AccountInfo, mind: &Pubkey) -> Option<(u64, u8)> {
    if acc.owner != program_id {
        return None;
    }
    let j = acc.try_borrow_data().ok()?;
    if j.len() < journal::HDR || &j[0..4] != b"JRNL" || &j[8..40] != mind.as_ref() {
        return None;
    }
    Some((u64_at(&j, 48), j[72]))
}

/// What the collection holds, from the gallery if `acc` is it: pieces minted, the newest piece's number and name.
fn gallery_state(program_id: &Pubkey, acc: &AccountInfo) -> Option<(u32, u32, [u8; NAME_MAX])> {
    if !gallery::is_gallery(program_id, acc) {
        return None;
    }
    let g = acc.try_borrow_data().ok()?;
    let mut name = [0u8; NAME_MAX];
    name.copy_from_slice(&g[gallery::G_NEWEST..gallery::G_NEWEST + NAME_MAX]);
    Some((u32_at(&g, gallery::G_MINTED), u32_at(&g, gallery::G_NEWEST_NUM), name))
}

/// Copies what the collection holds into a reply's header.
fn put_collection(r: &mut [u8], g: Option<(u32, u32, [u8; NAME_MAX])>) {
    if let Some((minted, num, name)) = g {
        put32(r, R_MINTED, minted);
        put32(r, R_NEWEST_NUM, num);
        r[R_NEWEST..R_NEWEST + NAME_MAX].copy_from_slice(&name);
    }
}

/// 11: [journal (w), mind, model, payer (s, w), system, gallery if there is one] bump u8. Creates the mind's journal.
/// Once per mind.
fn journal_init(program_id: &Pubkey, accounts: &[AccountInfo], d: &[u8]) -> Result<(), ProgramError> {
    let [jacc, mind, model, payer, system, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    let bump = *d.first().ok_or(ProgramError::InvalidInstructionData)?;
    // Pieces minted before this journal began do not count toward its first moods.
    let minted = accounts[5..].iter().find_map(|a| gallery_state(program_id, a)).map(|g| g.0).unwrap_or(0);
    let hh = {
        let md = model.try_borrow_data()?;
        frozen_model(program_id, &md, model.owner)?.h
    };
    let s = mind.try_borrow_data()?;
    if mind.owner != program_id || &s[0..4] != b"MIND" || &s[8..40] != model.key.as_ref() {
        return Err(ProgramError::InvalidAccountData);
    }
    let seeds: &[&[u8]] = &[b"journal", mind.key.as_ref(), &[bump]];
    if Pubkey::create_program_address(seeds, program_id)? != *jacc.key {
        return Err(ProgramError::InvalidSeeds);
    }
    create_pda(program_id, payer, jacc, system, journal::size(hh), seeds)?;
    let mut j = jacc.try_borrow_mut_data()?;
    j[0..4].copy_from_slice(b"JRNL");
    j[8..40].copy_from_slice(mind.key.as_ref());
    put64(&mut j, 64, u64_at(&s, 48));
    j[72] = NO_MOOD;
    put32(&mut j, 76, u32_at(&s, 4));
    put32(&mut j, 80, minted);
    j[journal::HDR..journal::HDR + hh].copy_from_slice(&s[MIND_HDR..MIND_HDR + hh]);
    // The gap is logged so a test build with a short one shows itself.
    msg!("OMEN-1 JOURNAL OPEN GAP {}", journal::GAP_SECS);
    Ok(())
}

/// 12: [journal (w), mind, reply (w), model, payer (s, w), system, slot hashes sysvar, gallery if there is one] bump u8.
/// Opens a journal entry, at most once every journal::GAP_SECS. The program works out the mood from what Omen heard
/// since the last entry, then the entry draws a picture and writes like any reply. Anyone can send it; the program
/// decides when it may happen.
fn journal_open(program_id: &Pubkey, accounts: &[AccountInfo], d: &[u8]) -> Result<(), ProgramError> {
    let [jacc, mind, reply, model, payer, system, hashes, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    owned_writable(program_id, jacc)?;
    let bump = *d.first().ok_or(ProgramError::InvalidInstructionData)?;
    let coll = accounts[7..].iter().find_map(|a| gallery_state(program_id, a));
    let md = model.try_borrow_data()?;
    let m = frozen_model(program_id, &md, model.owner)?;
    let router = m.router.as_ref().ok_or(err(13))?;
    let hh = m.h;
    let c = read_chain(hashes)?;
    let s = mind.try_borrow_data()?;
    if mind.owner != program_id || &s[0..4] != b"MIND" || &s[8..40] != model.key.as_ref() {
        return Err(ProgramError::InvalidAccountData);
    }
    let mut j = jacc.try_borrow_mut_data()?;
    if &j[0..4] != b"JRNL" || &j[8..40] != mind.key.as_ref() {
        return Err(ProgramError::InvalidAccountData);
    }
    let number = u64_at(&j, 40);
    let last = u64_at(&j, 56) as i64;
    if number > 0 && c.unix < last + journal::GAP_SECS {
        return Err(err(20)); // too soon
    }
    let num = number.to_le_bytes();
    let seeds: &[&[u8]] = &[b"entry", mind.key.as_ref(), &num, &[bump]];
    if Pubkey::create_program_address(seeds, program_id)? != *reply.key {
        return Err(ProgramError::InvalidSeeds);
    }

    let asks = u64_at(&s, 48);
    let questions = asks.saturating_sub(u64_at(&j, 64));
    let seconds = if number > 0 { (c.unix - last).max(0) as u64 } else { 0 };
    let mind_h: Vec<i8> = s[MIND_HDR..MIND_HDR + hh].iter().map(|&b| b as i8).collect();
    let drift = journal::drift(&mind_h, &j[journal::HDR..journal::HDR + hh]);
    let arts = u32_at(&s, 4);
    let art = arts.wrapping_sub(u32_at(&j, 76)) as u64;
    let quiet = j[73];
    let minted_now = coll.map(|g| g.0).unwrap_or(u32_at(&j, 80));
    let mints = minted_now.wrapping_sub(u32_at(&j, 80)) as u64;
    let mut rng = (c.slot as u32) ^ (number as u32).wrapping_mul(2654435761) ^ 0x7f4a_7c15;
    if rng == 0 {
        rng = 1;
    }
    let mood = journal::mood(number, questions, art, quiet, mints, journal::coin(rng));
    let label = journal::label(mood, mints);
    let topic = router.find(label.as_bytes()).ok_or(err(21))?;

    create_pda(program_id, payer, reply, system, REPLY_HDR + 2 * hh + MAX_REPLY + ART_REGION, seeds)?;
    let mut h0 = vec![0i8; hh];
    router.start(topic, &mind_h, &mut h0);
    let mut r = reply.try_borrow_mut_data()?;
    let birth = u64_at(&s, 40);
    open_header(&mut r, mind.key, number, &c, u64_at(&s, 56), c.slot.saturating_sub(birth), rng, 0, topic, payer.key, 0, DRAWING);
    r[R_KIND] = KIND_ENTRY;
    r[R_MOOD] = mood;
    put64(&mut r, R_QUESTIONS, questions);
    put64(&mut r, R_SECONDS, seconds);
    put32(&mut r, R_DRIFT, drift);
    put32(&mut r, R_ENTRIES, number as u32);
    r[R_QUIET] = quiet;
    put64(&mut r, R_ART_ASKS, art);
    put32(&mut r, R_MINTS, mints as u32);
    put_collection(&mut r, coll);
    r[REPLY_HDR..REPLY_HDR + hh].iter_mut().zip(h0.iter()).for_each(|(o, v)| *o = *v as u8);
    r[REPLY_HDR + hh..REPLY_HDR + 2 * hh].copy_from_slice(&s[MIND_HDR..MIND_HDR + hh]);
    r[REPLY_HDR + 2 * hh + MAX_REPLY + ART_WANT] = WANT_DRAW;

    put64(&mut j, 40, number + 1);
    put64(&mut j, 56, c.unix as u64);
    put64(&mut j, 64, asks);
    // The first entry opens the journal, so it does not count toward a quiet stretch.
    j[73] = if questions == 0 && number > 0 { quiet.saturating_add(1) } else { 0 };
    put32(&mut j, 76, arts);
    put32(&mut j, 80, minted_now);
    msg!(
        "OMEN-1 J#{} MOOD {} SLOT {} QUESTIONS {} ART {} QUIET {} MINTED {} SECONDS {} DRIFT {}",
        number, journal::MOODS[mood as usize], c.slot, questions, art, quiet, mints, seconds, drift
    );
    Ok(())
}

// ---------- questions ----------

/// 7: [mind (w), reply (w), model, payer (s, w), system, slot hashes sysvar, then optionally the mind's journal, the
/// gallery and the address the question names] bump u8, claim key [32] (zeros for none), query ASCII bytes.
/// Opens a reply: reads the address the question names, if the transaction carries it, routes the question to a topic,
/// starts the writer and records what the chain says right now.
/// 18: the same as 7, except that the reply's art is kept in the model's registry instead of the gallery, which must be
/// among the optional accounts. The asker chooses, so whoever finishes the reply cannot send the art elsewhere.
fn ask(program_id: &Pubkey, accounts: &[AccountInfo], d: &[u8], keep: u8) -> Result<(), ProgramError> {
    let [mind, reply, model, payer, system, hashes, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    owned_writable(program_id, mind)?;
    let (&bump, rest) = d.split_first().ok_or(ProgramError::InvalidInstructionData)?;
    if rest.len() < 32 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let (claim, raw) = rest.split_at(32);
    if raw.is_empty() || raw.len() > MAX_QUERY {
        return Err(err(6));
    }
    // The question is kept as printable ASCII. Anything else becomes "?", which the router reads as a space.
    let query: Vec<u8> = raw.iter().map(|&b| if b.is_ascii_graphic() || b == b' ' { b } else { b'?' }).collect();

    // The address the question names, read before anything is borrowed for writing: it may be one of Omen's own
    // accounts, even this mind. A question without one, or a transaction that does not carry it, reads nothing.
    let mut subject: Option<([u8; 32], u64, u64, [u8; 32], bool)> = None;
    if let Some(addr) = find_address(&query) {
        if let Some(a) = accounts.iter().find(|a| a.key.as_ref() == addr) {
            subject = Some((addr, a.lamports(), a.data_len() as u64, a.owner.to_bytes(), a.executable));
        }
    }
    let journal = accounts[6..].iter().find_map(|a| journal_state(program_id, a, mind.key));
    let coll = accounts[6..].iter().find_map(|a| gallery_state(program_id, a));
    // A question for the registry must bring the model's registry, so its reply can always be finished.
    if keep == 1 && !accounts[6..].iter().any(|a| registry::is_registry(program_id, a) && registry::model_of(a) == Some(*model.key)) {
        return Err(err(37)); // the model has no registry, or it was not passed
    }

    let md = model.try_borrow_data()?;
    let m = frozen_model(program_id, &md, model.owner)?;
    let router = m.router.as_ref().ok_or(err(13))?;
    let hh = m.h;
    let index;
    {
        let s = mind.try_borrow_data()?;
        if &s[0..4] != b"MIND" || &s[8..40] != model.key.as_ref() {
            return Err(ProgramError::InvalidAccountData);
        }
        index = u64_at(&s, 48);
    }

    let idx = index.to_le_bytes();
    let seeds: &[&[u8]] = &[b"reply", mind.key.as_ref(), &idx, &[bump]];
    if Pubkey::create_program_address(seeds, program_id)? != *reply.key {
        return Err(ProgramError::InvalidSeeds);
    }
    let mut z = vec![0i32; router.topics];
    let (topic, lead) = router.classify(&query, &mut z, subject.is_some());
    // Only a question the router hears as a request to draw, to sing or both gets an art region. Every other reply
    // is text.
    let want = match router.label(topic) {
        "DRAW" => WANT_DRAW,
        "SING" => WANT_SING,
        "DRAW AND SING" => WANT_DRAW | WANT_SING,
        _ => 0,
    };
    let art_len = if want != 0 { ART_REGION } else { 0 };
    create_pda(program_id, payer, reply, system, REPLY_HDR + 2 * hh + query.len() + MAX_REPLY + art_len, seeds)?;
    let c = read_chain(hashes)?;

    let mut s = mind.try_borrow_mut_data()?;
    let birth = u64_at(&s, 40);
    let letters = u64_at(&s, 56);
    put64(&mut s, 48, index + 1);
    if want != 0 {
        let arts = u32_at(&s, 4).wrapping_add(1);
        put32(&mut s, 4, arts);
    }
    // Randomness is fixed here, from the slot and the reply number, so nobody can steer the answer later.
    let mut rng = (c.slot as u32) ^ (index as u32).wrapping_mul(2654435761) ^ 0x9e3779b9;
    if rng == 0 {
        rng = 1;
    }
    let mind_h: Vec<i8> = s[MIND_HDR..MIND_HDR + hh].iter().map(|&b| b as i8).collect();
    let mut h0 = vec![0i8; hh];
    router.start(topic, &mind_h, &mut h0);

    let mut r = reply.try_borrow_mut_data()?;
    let phase = if want & WANT_DRAW != 0 { DRAWING } else if want != 0 { SINGING } else { WRITING };
    open_header(&mut r, mind.key, index, &c, letters, c.slot.saturating_sub(birth), rng, query.len(), topic, payer.key, lead.min(i32::MAX as i64), phase);
    r[R_KIND] = KIND_ASK;
    let (entries, mood) = journal.unwrap_or((0, NO_MOOD));
    r[R_MOOD] = mood;
    put32(&mut r, R_ENTRIES, entries.min(u32::MAX as u64) as u32);
    r[R_CLAIM..R_CLAIM + 32].copy_from_slice(claim);
    r[R_KEEP] = keep;
    put_collection(&mut r, coll);
    if let Some((addr, lamports, len, owner, exec)) = subject {
        r[R_SUBJECT] = 1 | if exec { 2 } else { 0 };
        put64(&mut r, R_LAMPORTS, lamports);
        put64(&mut r, R_DATA_LEN, len);
        r[R_OWNER..R_OWNER + 32].copy_from_slice(&owner);
        r[R_ADDRESS..R_ADDRESS + 32].copy_from_slice(&addr);
    }
    r[REPLY_HDR..REPLY_HDR + hh].iter_mut().zip(h0.iter()).for_each(|(o, v)| *o = *v as u8);
    r[REPLY_HDR + hh..REPLY_HDR + 2 * hh].copy_from_slice(&s[MIND_HDR..MIND_HDR + hh]);
    r[REPLY_HDR + 2 * hh..REPLY_HDR + 2 * hh + query.len()].copy_from_slice(&query);
    if want != 0 {
        r[REPLY_HDR + 2 * hh + query.len() + MAX_REPLY + ART_WANT] = want;
    }

    msg!("OMEN-1 ASK #{} SLOT {}: {}", index, c.slot, core::str::from_utf8(&query).unwrap_or("?"));
    if let Some((addr, lamports, len, owner, exec)) = subject {
        msg!(
            "OMEN-1 #{} SUBJECT {} LAMPORTS {} BYTES {} OWNER {} EXECUTABLE {}",
            index, Pubkey::new_from_array(addr), lamports, len, Pubkey::new_from_array(owner), exec as u8
        );
    }
    // The three strongest topics of the kind that competed and their scores, then the one it heard.
    let want_kind = router.kind(topic);
    let mut top = [usize::MAX; 3];
    for k in 0..3 {
        let mut b = usize::MAX;
        for t in 0..router.topics {
            if top[..k].contains(&t) || router.kind(t) != want_kind {
                continue;
            }
            if b == usize::MAX || z[t] > z[b] {
                b = t;
            }
        }
        top[k] = if b == usize::MAX { topic } else { b };
    }
    msg!(
        "OMEN-1 #{} WEIGHED {} {} | {} {} | {} {}",
        index, router.label(top[0]), z[top[0]], router.label(top[1]), z[top[1]], router.label(top[2]), z[top[2]]
    );
    msg!("OMEN-1 #{} HEARD {} LEAD {}", index, router.label(topic), lead.min(i32::MAX as i64));
    let mut v = Vec::with_capacity(40);
    let mut line = format!("OMEN-1 #{} CHAIN", index);
    for code in [b'S', b'E', b'P', b'T', b'D'] {
        v.clear();
        live(&r, hh, program_id, code, &mut v);
        line.push(' ');
        line.push(code as char);
        line.push(' ');
        line.push_str(core::str::from_utf8(&v).unwrap_or("?"));
    }
    msg!("{}", line);
    Ok(())
}

fn two(n: u64, out: &mut Vec<u8>) {
    out.push(b'0' + (n / 10 % 10) as u8);
    out.push(b'0' + (n % 10) as u8);
}

const MONTHS: [&str; 12] = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
const DAYS: [&str; 7] = ["THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY"];

/// Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
fn civil(days: i64) -> (i64, u64, u64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + (m <= 2) as i64, m as u64, d as u64)
}

/// A count with its noun, as Omen says it: NO QUESTIONS, ONE QUESTION, 12 QUESTIONS.
fn counted(n: u64, one: &str, many: &str, out: &mut Vec<u8>) {
    match n {
        0 => {
            out.extend_from_slice(b"NO ");
            out.extend_from_slice(many.as_bytes());
        }
        1 => {
            out.extend_from_slice(b"ONE ");
            out.extend_from_slice(one.as_bytes());
        }
        _ => {
            commas(n, out);
            out.push(b' ');
            out.extend_from_slice(many.as_bytes());
        }
    }
}

/// A name from the art region, or UNTITLED when that part of the art was not made.
fn art_name(r: &[u8], hh: usize, at: usize, out: &mut Vec<u8>) {
    if let Some(a0) = art_at(r, hh) {
        let n = &r[a0 + at..a0 + at + NAME_MAX];
        let len = n.iter().position(|&b| b == 0).unwrap_or(NAME_MAX);
        if len > 0 {
            out.extend_from_slice(&n[..len]);
            return;
        }
    }
    out.extend_from_slice(b"UNTITLED");
}

/// A piece's name in the collection: the art's name and its number, THE SWARM #14.
pub fn piece_name(name: &[u8], number: u32, out: &mut Vec<u8>) {
    let len = name.iter().position(|&b| b == 0).unwrap_or(name.len());
    out.extend_from_slice(if len > 0 { &name[..len] } else { b"UNTITLED" });
    out.extend_from_slice(b" #");
    out.extend_from_slice(number.to_string().as_bytes());
}

/// The text for a live value code, from what the reply recorded when it opened and the art it has made.
/// Unknown codes write nothing.
fn live(r: &[u8], hh: usize, program_id: &Pubkey, code: u8, out: &mut Vec<u8>) {
    let unix = u64_at(r, 144) as i64;
    let days = unix.div_euclid(86_400);
    match code {
        b'S' => commas(u64_at(r, 48), out),
        b'E' => commas(u64_at(r, 120), out),
        b'P' => {
            let per = u64_at(r, 128) * 1000 / u64_at(r, 136).max(1);
            commas(per / 10, out);
            out.push(b'.');
            out.push(b'0' + (per % 10) as u8);
        }
        b'R' => commas(u64_at(r, 136).saturating_sub(u64_at(r, 128)), out),
        b'T' => {
            let sec = unix.rem_euclid(86_400) as u64;
            two(sec / 3600, out);
            out.push(b':');
            two(sec / 60 % 60, out);
        }
        b'D' => {
            let (y, m, d) = civil(days);
            commas(d, out);
            out.push(b' ');
            out.extend_from_slice(MONTHS[(m - 1) as usize].as_bytes());
            out.push(b' ');
            out.extend_from_slice(y.to_string().as_bytes());
        }
        b'W' => out.extend_from_slice(DAYS[days.rem_euclid(7) as usize].as_bytes()),
        b'B' => commas(u64_at(r, 152), out),
        b'H' => {
            let h = Hash::new_from_array(r[160..192].try_into().unwrap()).to_string();
            out.extend_from_slice(&h.as_bytes()[..10]);
        }
        b'Q' => commas(u64_at(r, 40), out),
        b'N' => commas(u64_at(r, 40) + 1, out),
        b'L' => commas(u64_at(r, 56), out),
        b'A' => commas(u64_at(r, 64), out),
        b'I' => art_name(r, hh, ART_PIC_NAME, out),
        b'M' => art_name(r, hh, ART_SONG_NAME, out),
        b'O' => sol(u64_at(r, R_LAMPORTS), out),
        b'K' => out.extend_from_slice(subject_kind(r, program_id).as_bytes()),
        b'U' => subject_owner(r, program_id, out),
        b'Z' => commas(u64_at(r, R_DATA_LEN), out),
        b'G' => commas(u16_at(r, R_SKIPPED) as u64, out),
        b'C' => counted(u64_at(r, R_QUESTIONS), "QUESTION", "QUESTIONS", out),
        b'F' => commas(u64_at(r, R_SECONDS) / 3600, out),
        b'V' => commas(u32_at(r, R_DRIFT) as u64 / 10, out),
        b'J' => counted(u32_at(r, R_ENTRIES) as u64, "ENTRY", "ENTRIES", out),
        b'Y' => out.extend_from_slice(journal::MOODS.get(r[R_MOOD] as usize).copied().unwrap_or("QUIET").as_bytes()),
        b'X' => counted(u32_at(r, R_MINTED) as u64, "PIECE", "PIECES", out),
        b'1' => {
            if u32_at(r, R_MINTED) == 0 {
                out.extend_from_slice(b"STILL TO COME");
            } else {
                piece_name(&r[R_NEWEST..R_NEWEST + NAME_MAX], u32_at(r, R_NEWEST_NUM), out);
            }
        }
        _ => {}
    }
}

/// How a live value appears in the logs.
fn live_name(code: u8) -> &'static str {
    match code {
        b'S' => "SLOT",
        b'E' => "EPOCH",
        b'P' => "EPOCH PERCENT",
        b'R' => "SLOTS LEFT IN EPOCH",
        b'T' => "UTC TIME",
        b'D' => "DATE",
        b'W' => "DAY",
        b'B' => "HASH SLOT",
        b'H' => "BANK HASH",
        b'Q' => "QUESTIONS BEFORE",
        b'N' => "QUESTION NUMBER",
        b'L' => "LETTERS BEFORE",
        b'A' => "AGE IN SLOTS",
        b'I' => "PICTURE NAME",
        b'M' => "SONG NAME",
        b'O' => "SOL HELD",
        b'K' => "ACCOUNT KIND",
        b'U' => "OWNER",
        b'Z' => "DATA BYTES",
        b'G' => "SKIPPED SLOTS",
        b'C' => "QUESTIONS SINCE LAST ENTRY",
        b'F' => "HOURS SINCE LAST ENTRY",
        b'V' => "MIND DRIFT PERCENT",
        b'J' => "JOURNAL ENTRIES",
        b'Y' => "MOOD",
        b'X' => "COLLECTION SIZE",
        b'1' => "NEWEST PIECE",
        _ => "NOTHING",
    }
}

/// 8: [reply (w), model, art] budget u8, then any bytes (ignored, they keep repeated steps unique).
/// A reply that asked for art first draws DRAW_ROWS picture rows or sings SING_NOTES notes per call, which needs the
/// art account. Then each call samples up to `budget` characters of text. Anyone can send it.
/// Only the reply is written, so different replies run in parallel.
fn step(program_id: &Pubkey, accounts: &[AccountInfo], d: &[u8]) -> Result<(), ProgramError> {
    let [reply, model, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    owned_writable(program_id, reply)?;
    let budget = *d.first().ok_or(ProgramError::InvalidInstructionData)? as usize;
    let md = model.try_borrow_data()?;
    let m = frozen_model(program_id, &md, model.owner)?;
    let hh = m.h;
    let mut r = reply.try_borrow_mut_data()?;
    if &r[0..4] != b"RPLY" {
        return Err(ProgramError::InvalidAccountData);
    }
    // The reply must belong to a mind of this model, so nobody can run it on different weights.
    let mind_key = Pubkey::new_from_array(r[8..40].try_into().unwrap());
    let (expect, _) = Pubkey::find_program_address(&[b"mind", model.key.as_ref()], program_id);
    if mind_key != expect {
        return Err(ProgramError::InvalidAccountData);
    }
    if r[4] == DONE {
        return Err(err(8)); // already done
    }
    if r[4] == DRAWING || r[4] == SINGING {
        return art_step(program_id, accounts, &md, &mut r, hh);
    }
    let pre = tag(&r);
    let qlen = u16_at(&r, 76) as usize;
    let mut raw = u16_at(&r, 78) as usize;
    let mut len = u16_at(&r, 80) as usize;
    let max = u16_at(&r, 82) as usize;
    let mut pending = r[5] == 1;
    let mut rng = u32_at(&r, 72);
    let tau = m.tau_default;
    let text0 = REPLY_HDR + 2 * hh + qlen;
    let newline = vocab_index(m.vocab, b'\n').ok_or(err(7))? as usize;

    let mut h: Vec<i8> = r[REPLY_HDR..REPLY_HDR + hh].iter().map(|&b| b as i8).collect();
    let mut hu = vec![0u8; hh];
    let mut hn = vec![0i8; hh];
    let mut logits = vec![0i64; m.v];
    let mut value = Vec::with_capacity(40);
    let mut done = false;
    for _ in 0..budget {
        // A reply may not end before its first character.
        let ban = if raw == 0 { newline } else { usize::MAX };
        let (c, nr) = m.sample(&h, &mut hu, &mut logits, tau, rng, ban);
        rng = nr;
        // After sampling, logits holds each character's weight. Log the three strongest, in tenths of a percent.
        if tau != 0 {
            let total: i64 = logits.iter().take(m.v).sum::<i64>().max(1);
            let mut top = [(0usize, -1i64); 3];
            for (j, &w) in logits.iter().take(m.v).enumerate() {
                if w > top[2].1 {
                    top[2] = (j, w);
                    if top[2].1 > top[1].1 { top.swap(1, 2); }
                    if top[1].1 > top[0].1 { top.swap(0, 1); }
                }
            }
            let pm = |k: usize| top[k].1.max(0) * 1000 / total;
            let nm = |j: usize| if j == newline { "END" } else { name(m.vocab[j]) };
            msg!(
                "{} W{} {} | {} {}.{}% {} {}.{}% {} {}.{}%",
                pre, len, nm(c),
                nm(top[0].0), pm(0) / 10, pm(0) % 10,
                nm(top[1].0), pm(1) / 10, pm(1) % 10,
                nm(top[2].0), pm(2) / 10, pm(2) % 10
            );
        }
        m.step(c, &mut h, &mut hu, &mut hn);
        raw += 1;
        if c == newline {
            done = true;
            break;
        }
        let ch = m.vocab[c];
        if pending {
            pending = false;
            value.clear();
            live(&r, hh, program_id, ch, &mut value);
            let n = value.len().min(max - len);
            r[text0 + len..text0 + len + n].copy_from_slice(&value[..n]);
            msg!("{} LIVE W{} {} = {}", pre, len, live_name(ch), core::str::from_utf8(&value[..n]).unwrap_or("?"));
            len += n;
        } else if ch == b'>' {
            pending = true;
        } else {
            r[text0 + len] = ch;
            len += 1;
        }
        if len >= max || raw >= MAX_RAW {
            done = true;
            break;
        }
    }
    r[REPLY_HDR..REPLY_HDR + hh].iter_mut().zip(h.iter()).for_each(|(o, v)| *o = *v as u8);
    r[72..76].copy_from_slice(&rng.to_le_bytes());
    r[5] = pending as u8;
    put16(&mut r, 78, raw as u16);
    put16(&mut r, 80, len as u16);
    if done {
        r[4] = DONE;
        msg!("{} DONE", pre);
    }
    Ok(())
}

/// Start of the art region, if this reply has one.
fn art_at(r: &[u8], hh: usize) -> Option<usize> {
    let a0 = REPLY_HDR + 2 * hh + u16_at(r, 76) as usize + MAX_REPLY;
    if r.len() >= a0 + ART_REGION { Some(a0) } else { None }
}

const HEX: &[u8; 16] = b"0123456789abcdef";

/// Draws or sings the next part of a reply's art, from the mind the question found (see art_input), then names it.
/// When the art is done the reply moves on to writing.
fn art_step(program_id: &Pubkey, accounts: &[AccountInfo], md: &[u8], r: &mut [u8], hh: usize) -> Result<(), ProgramError> {
    let art_acc = accounts.get(2).ok_or(ProgramError::NotEnoughAccountKeys)?;
    let ad = art_acc.try_borrow_data()?;
    if art_acc.owner != program_id || ad.len() < HDR || &ad[0..4] != b"SOLM" || ad[4] != 1 {
        return Err(err(14));
    }
    // Only art frozen by whoever froze the weights.
    if ad[16..48] != md[16..48] {
        return Err(err(15));
    }
    let art = Art::parse(&ad[HDR..]).ok_or(err(3))?;
    if art.omen_h() != hh {
        return Err(err(3));
    }
    let a0 = art_at(r, hh).ok_or(err(16))?;
    // One art account per reply: the first call records it.
    if r[a0 + ART_KEY..a0 + ART_KEY + 32].iter().all(|&b| b == 0) {
        r[a0 + ART_KEY..a0 + ART_KEY + 32].copy_from_slice(art_acc.key.as_ref());
    } else if &r[a0 + ART_KEY..a0 + ART_KEY + 32] != art_acc.key.as_ref() {
        return Err(err(17));
    }
    let pre = tag(r);
    let slot = u64_at(r, 48);
    let mind: Vec<i8> = r[REPLY_HDR + hh..REPLY_HDR + 2 * hh].iter().map(|&b| b as i8).collect();
    let mut h = vec![0i8; hh];
    art_input(&mind, slot, u64_at(r, 40), &mut h);
    let mut name = [0u8; NAME_MAX];
    if r[4] == DRAWING {
        let size = art.pic.size;
        let from = r[a0 + ART_ROWS] as usize;
        let to = (from + DRAW_ROWS).min(size);
        art.pic.draw_rows(&h, from, to, &mut r[a0 + ART_PX..a0 + ART_PX + size * size]);
        let mut line = String::with_capacity(24 + 2 * size);
        for row in from..to {
            line.clear();
            line.push_str(&pre);
            line.push_str(" DRAW R");
            line.push_str(&row.to_string());
            line.push(' ');
            for &p in &r[a0 + ART_PX + row * size..a0 + ART_PX + (row + 1) * size] {
                line.push(HEX[(p >> 4) as usize] as char);
                line.push(HEX[(p & 15) as usize] as char);
            }
            msg!("{}", line);
        }
        r[a0 + ART_ROWS] = to as u8;
        if to == size {
            let n = art.names.picture(&r[a0 + ART_PX..a0 + ART_PX + size * size], size, &mut name);
            r[a0 + ART_PIC_NAME..a0 + ART_PIC_NAME + NAME_MAX].copy_from_slice(&name);
            msg!("{} NAMED PICTURE {}", pre, core::str::from_utf8(&name[..n]).unwrap_or("?"));
            r[4] = if r[a0 + ART_WANT] & WANT_SING != 0 { SINGING } else { WRITING };
        }
        return Ok(());
    }

    let song = &art.song;
    let m = &song.model;
    let hs = m.h;
    let mut n = r[a0 + ART_SUNG] as usize;
    let mut sh = vec![0i8; hs];
    let mut rng;
    if n == 0 {
        let (cls, seed, tonic) = song.start(&h, &mut sh);
        rng = seed;
        r[a0 + ART_MODE] = cls as u8;
        r[a0 + ART_TONIC] = tonic;
        msg!("{} SINGS {} ON {}", pre, song.label(cls), tonic);
    } else {
        sh.iter_mut().zip(&r[a0 + ART_SONG_H..a0 + ART_SONG_H + hs]).for_each(|(o, &v)| *o = v as i8);
        rng = u32_at(r, a0 + ART_RNG);
    }
    let mut hu = vec![0u8; hs];
    let mut hn = vec![0i8; hs];
    let mut logits = vec![0i64; m.v];
    let hold = song.hold();
    let end = (n + SING_NOTES).min(song.steps);
    while n < end {
        let (c, nr) = m.sample(&sh, &mut hu, &mut logits, m.tau_default, rng, if n == 0 { hold } else { usize::MAX });
        rng = nr;
        m.step(c, &mut sh, &mut hu, &mut hn);
        r[a0 + ART_NOTES + n] = c as u8;
        msg!("{} SING N{} {}", pre, n, m.vocab[c] as char);
        n += 1;
    }
    r[a0 + ART_SONG_H..a0 + ART_SONG_H + hs].iter_mut().zip(sh.iter()).for_each(|(o, v)| *o = *v as u8);
    r[a0 + ART_RNG..a0 + ART_RNG + 4].copy_from_slice(&rng.to_le_bytes());
    r[a0 + ART_SUNG] = n as u8;
    if n == song.steps {
        let cls = r[a0 + ART_MODE] as usize;
        let k = art.names.song(&r[a0 + ART_NOTES..a0 + ART_NOTES + n], m.vocab, cls, song.classes, &mut name);
        r[a0 + ART_SONG_NAME..a0 + ART_SONG_NAME + NAME_MAX].copy_from_slice(&name);
        msg!("{} NAMED SONG {}", pre, core::str::from_utf8(&name[..k]).unwrap_or("?"));
        r[4] = WRITING;
    }
    Ok(())
}

/// 9: [mind (w), reply (w), model, refund (w), then the journal (w) for an entry, or the gallery (w) or the registry (w)
/// for art with a claim key] Folds a finished reply into Omen's mind, logs the evidence, closes the reply and returns its rent to the payer
/// it recorded. A journal entry is also kept in the journal, and art someone may mint is kept in the gallery, or in
/// the model's registry when it was asked for with 18. Anyone can send it.
fn absorb(program_id: &Pubkey, accounts: &[AccountInfo]) -> Result<(), ProgramError> {
    let [mind, reply, model, refund, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    owned_writable(program_id, mind)?;
    owned_writable(program_id, reply)?;
    let hh = {
        let md = model.try_borrow_data()?;
        frozen_model(program_id, &md, model.owner)?.h
    };
    {
        let r = reply.try_borrow_data()?;
        let mut s = mind.try_borrow_mut_data()?;
        if &r[0..4] != b"RPLY" || &r[8..40] != mind.key.as_ref() || &s[0..4] != b"MIND" || &s[8..40] != model.key.as_ref() {
            return Err(ProgramError::InvalidAccountData);
        }
        if &r[88..120] != refund.key.as_ref() {
            return Err(err(11)); // rent goes back to the payer only
        }
        if r[4] != DONE {
            return Err(err(9)); // not finished
        }
        let index = u64_at(&r, 40);
        let qlen = u16_at(&r, 76) as usize;
        let len = u16_at(&r, 80) as usize;
        let q0 = REPLY_HDR + 2 * hh;
        let text0 = q0 + qlen;
        let a0 = art_at(&r, hh);
        if r[R_KIND] == KIND_ENTRY {
            let jacc = accounts.get(4).ok_or(ProgramError::NotEnoughAccountKeys)?;
            owned_writable(program_id, jacc)?;
            let mut j = jacc.try_borrow_mut_data()?;
            if &j[0..4] != b"JRNL" || &j[8..40] != mind.key.as_ref() {
                return Err(ProgramError::InvalidAccountData);
            }
            let size = journal::entry_size(hh);
            let e0 = journal::ring(hh) + (index as usize % journal::KEEP) * size;
            let e = &mut j[e0..e0 + size];
            e.fill(0);
            put64(e, 0, index);
            e[8..16].copy_from_slice(&r[48..56]);
            e[16..24].copy_from_slice(&r[144..152]);
            e[24] = r[R_MOOD];
            e[26] = r[R_QUIET];
            e[28..32].copy_from_slice(&r[R_DRIFT..R_DRIFT + 4]);
            e[32..40].copy_from_slice(&r[R_QUESTIONS..R_QUESTIONS + 8]);
            e[40..48].copy_from_slice(&r[R_SECONDS..R_SECONDS + 8]);
            e[48..56].copy_from_slice(&r[R_ART_ASKS..R_ART_ASKS + 8]);
            e[56..80].copy_from_slice(&r[120..144]);
            if let Some(a0) = a0 {
                e[80..80 + NAME_MAX].copy_from_slice(&r[a0 + ART_PIC_NAME..a0 + ART_PIC_NAME + NAME_MAX]);
            }
            put16(e, 112, len as u16);
            e[116..120].copy_from_slice(&r[R_MINTS..R_MINTS + 4]);
            e[journal::TEXT..journal::TEXT + len].copy_from_slice(&r[text0..text0 + len]);
            e[journal::START..journal::START + hh].copy_from_slice(&r[REPLY_HDR + hh..REPLY_HDR + 2 * hh]);
            let finished = u64_at(&j, 48) + 1;
            put64(&mut j, 48, finished);
            j[72] = r[R_MOOD];
            j[journal::HDR..journal::HDR + hh].copy_from_slice(&r[REPLY_HDR..REPLY_HDR + hh]);
        } else if let Some(a0) = a0.filter(|_| r[R_CLAIM..R_CLAIM + 32].iter().any(|&b| b != 0)) {
            let gacc = accounts.get(4).ok_or(ProgramError::NotEnoughAccountKeys)?;
            if r[R_KEEP] == 1 {
                if !registry::is_registry(program_id, gacc) {
                    return Err(err(30)); // the asker chose the registry
                }
                keep_in_registry(gacc, model.key, mind.key, index, &r, a0)?;
            } else {
                if !gallery::is_gallery(program_id, gacc) || !gacc.is_writable {
                    return Err(err(30)); // art someone may mint must be kept
                }
                let mut g = gacc.try_borrow_mut_data()?;
                let kept = u32_at(&g, gallery::G_KEPT);
                let g0 = gallery::record_at(kept as usize, g.len());
                let e = &mut g[g0..g0 + gallery::RECORD];
                e.fill(0);
                e[gallery::R_MIND..gallery::R_MIND + 32].copy_from_slice(mind.key.as_ref());
                put64(e, gallery::R_INDEX, index);
                e[gallery::R_CLAIM..gallery::R_CLAIM + 32].copy_from_slice(&r[R_CLAIM..R_CLAIM + 32]);
                e[gallery::R_SLOT..gallery::R_SLOT + 8].copy_from_slice(&r[48..56]);
                e[gallery::R_PIC..gallery::R_PIC + NAME_MAX].copy_from_slice(&r[a0 + ART_PIC_NAME..a0 + ART_PIC_NAME + NAME_MAX]);
                e[gallery::R_SONG..gallery::R_SONG + NAME_MAX].copy_from_slice(&r[a0 + ART_SONG_NAME..a0 + ART_SONG_NAME + NAME_MAX]);
                e[gallery::R_WANT] = r[a0 + ART_WANT];
                put32(&mut g, gallery::G_KEPT, kept.wrapping_add(1));
                msg!("OMEN-1 #{} KEPT IN THE GALLERY", index);
            }
        }
        s[MIND_HDR..MIND_HDR + hh].copy_from_slice(&r[REPLY_HDR..REPLY_HDR + hh]);
        let letters = u64_at(&s, 56) + len as u64;
        put64(&mut s, 56, letters);
        put64(&mut s, 64, Clock::get()?.slot);
        let mark = if r[R_KIND] == KIND_ENTRY { "J#" } else { "#" };
        msg!("OMEN-1 REPLY {}{} ({} LETTERS): {}", mark, index, len, core::str::from_utf8(&r[text0..text0 + len]).unwrap_or("?"));
        // Everything needed to recompute this reply: the header from the index on (slot, counters, topic, what the
        // chain said, the journal readings and the address read), the mind state it started from, the question and
        // the text. With art: also the art account, the picture, the notes, the mode, the key, what was asked for and
        // the names. The rng seed comes from the slot and index.
        match a0 {
            Some(a0) => sol_log_data(&[
                b"OMEN-5 EVIDENCE",
                &r[40..REPLY_HDR],
                &r[REPLY_HDR + hh..REPLY_HDR + 2 * hh],
                &r[q0..text0],
                &r[text0..text0 + len],
                &r[a0 + ART_KEY..a0 + ART_KEY + 32],
                &r[a0 + ART_PX..a0 + ART_PX + PIC_MAX * PIC_MAX],
                &r[a0 + ART_NOTES..a0 + ART_NOTES + r[a0 + ART_SUNG] as usize],
                &r[a0 + ART_MODE..a0 + ART_WANT + 1],
                &r[a0 + ART_PIC_NAME..a0 + ART_REGION],
            ]),
            None => sol_log_data(&[b"OMEN-5 EVIDENCE", &r[40..REPLY_HDR], &r[REPLY_HDR + hh..REPLY_HDR + 2 * hh], &r[q0..text0], &r[text0..text0 + len]]),
        }
    }
    close(reply, refund)
}

/// 10: [reply (w), refund (w)] Closes a reply nobody finished, once it is EXPIRE_SLOTS old. The mind is not changed.
fn expire(program_id: &Pubkey, accounts: &[AccountInfo]) -> Result<(), ProgramError> {
    let [reply, refund, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    owned_writable(program_id, reply)?;
    {
        let r = reply.try_borrow_data()?;
        if &r[0..4] != b"RPLY" {
            return Err(ProgramError::InvalidAccountData);
        }
        if &r[88..120] != refund.key.as_ref() {
            return Err(err(11));
        }
        if Clock::get()?.slot < u64_at(&r, 48) + EXPIRE_SLOTS {
            return Err(err(12)); // too young
        }
        msg!("OMEN-1 #{} EXPIRED", u64_at(&r, 40));
    }
    close(reply, refund)
}

// ---------- the collection ----------

/// Checks `who` signed and is the program's upgrade authority, read from its data account:
/// [0..4] 3, [4..12] slot, [12] 1, [13..45] authority.
fn upgrade_authority(program_id: &Pubkey, pdata: &AccountInfo, who: &AccountInfo) -> Result<(), ProgramError> {
    let (expect, _) = Pubkey::find_program_address(&[program_id.as_ref()], &owners::UPGRADEABLE);
    let pd = pdata.try_borrow_data()?;
    if !who.is_signer || pdata.key != &expect || pd.len() < 45 || pd[0..4] != [3, 0, 0, 0] || pd[12] != 1 || &pd[13..45] != who.key.as_ref() {
        return Err(err(33)); // only the upgrade authority
    }
    Ok(())
}

/// 15: [gallery or registry (w), authority (s, w), system, this program's data account] bytes u32. Grows the gallery or
/// a registry by up to 10,240 bytes, so it keeps more art. The upgrade authority pays the extra rent.
fn gallery_grow(program_id: &Pubkey, accounts: &[AccountInfo], d: &[u8]) -> Result<(), ProgramError> {
    let [gacc, authority, system, pdata, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    if d.len() < 4 {
        return Err(ProgramError::InvalidInstructionData);
    }
    upgrade_authority(program_id, pdata, authority)?;
    let reg = registry::is_registry(program_id, gacc);
    if !(reg || gallery::is_gallery(program_id, gacc)) || !gacc.is_writable {
        return Err(err(30));
    }
    let add = (u32_at(d, 0) as usize).min(10_240);
    let len = (gacc.data_len() + add).min(if reg { registry::MAX_SIZE } else { gallery::MAX_SIZE });
    let need = Rent::get()?.minimum_balance(len).saturating_sub(gacc.lamports());
    if need > 0 {
        solana_program::program::invoke(
            &system_instruction::transfer(authority.key, gacc.key, need),
            &[authority.clone(), gacc.clone(), system.clone()],
        )?;
    }
    gacc.resize(len)?;
    if reg {
        msg!("OMEN-1 REGISTRY HOLDS {} PIECES OF ART", registry::keep(len));
    } else {
        msg!("OMEN-1 GALLERY HOLDS {} PIECES OF ART", gallery::keep(len));
    }
    Ok(())
}

/// 13: [gallery (w), collection (w), authority (s, w), system, NFT program, this program's data account] gallery bump
/// u8, collection bump u8, metadata address. Creates the gallery and the collection. Once, by the program's upgrade
/// authority, who also pays.
fn gallery_init(program_id: &Pubkey, accounts: &[AccountInfo], d: &[u8]) -> Result<(), ProgramError> {
    let [gacc, collection, authority, system, nft, pdata, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    if d.len() < 3 || d.len() - 2 > gallery::URI_MAX {
        return Err(ProgramError::InvalidInstructionData);
    }
    let (gbump, cbump, uri) = (d[0], d[1], &d[2..]);
    if !authority.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if nft.key != &gallery::NFT_PROGRAM {
        return Err(ProgramError::IncorrectProgramId);
    }
    upgrade_authority(program_id, pdata, authority)?;
    let gseeds: &[&[u8]] = &[b"gallery", &[gbump]];
    if Pubkey::create_program_address(gseeds, program_id)? != *gacc.key {
        return Err(ProgramError::InvalidSeeds);
    }
    let cseeds: &[&[u8]] = &[b"collection", &[cbump]];
    if Pubkey::create_program_address(cseeds, program_id)? != *collection.key {
        return Err(ProgramError::InvalidSeeds);
    }
    create_pda(program_id, authority, gacc, system, gallery::FIRST_SIZE, gseeds)?;
    {
        let mut g = gacc.try_borrow_mut_data()?;
        g[0..4].copy_from_slice(b"GLRY");
        g[4] = gbump;
        g[5] = cbump;
        g[gallery::G_COLLECTION..gallery::G_COLLECTION + 32].copy_from_slice(collection.key.as_ref());
        put16(&mut g, gallery::G_URI_LEN, uri.len() as u16);
        g[gallery::G_URI..gallery::G_URI + uri.len()].copy_from_slice(uri);
    }
    let mut curi = uri.to_vec();
    curi.extend_from_slice(b"/collection.json");
    invoke_signed(
        &gallery::create_collection(collection.key, gacc.key, authority.key, system.key, &curi),
        &[collection.clone(), gacc.clone(), authority.clone(), system.clone(), nft.clone()],
        &[cseeds],
    )?;
    msg!("OMEN-1 GALLERY OPEN. COLLECTION {}", collection.key);
    Ok(())
}

/// 14: [gallery (w), piece (w), collection (w), owner, claim (s), payer (s, w), system, NFT program] mind [32], reply
/// index u64, piece bump u8. Mints art kept in the gallery to the owner's wallet as the collection's next piece. The
/// claim key the question was asked with must sign, and each piece can be minted once.
fn mint(program_id: &Pubkey, accounts: &[AccountInfo], d: &[u8]) -> Result<(), ProgramError> {
    let [gacc, piece, collection, owner, claim, payer, system, nft, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    if d.len() < 41 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let (mind, index, pbump) = (&d[0..32], u64_at(d, 32), d[40]);
    if !gallery::is_gallery(program_id, gacc) || !gacc.is_writable {
        return Err(err(30));
    }
    if nft.key != &gallery::NFT_PROGRAM {
        return Err(ProgramError::IncorrectProgramId);
    }
    if !claim.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let (slot, number, name, uri, gbump) = {
        let g = gacc.try_borrow_data()?;
        if &g[gallery::G_COLLECTION..gallery::G_COLLECTION + 32] != collection.key.as_ref() {
            return Err(err(34));
        }
        let kept = (u32_at(&g, gallery::G_KEPT) as usize).min(gallery::keep(g.len()));
        let slot = (0..kept)
            .map(|n| gallery::HDR + n * gallery::RECORD)
            .find(|&e| &g[e + gallery::R_MIND..e + gallery::R_MIND + 32] == mind && u64_at(&g, e + gallery::R_INDEX) == index)
            .ok_or(err(31))?; // not in the gallery
        if g[slot + gallery::R_MINTED] != 0 {
            return Err(err(32)); // already minted
        }
        if &g[slot + gallery::R_CLAIM..slot + gallery::R_CLAIM + 32] != claim.key.as_ref() {
            return Err(err(35)); // not the claim key it was asked with
        }
        let number = u32_at(&g, gallery::G_MINTED) + 1;
        let at = if g[slot + gallery::R_WANT] & WANT_DRAW != 0 { gallery::R_PIC } else { gallery::R_SONG };
        let mut name = [0u8; NAME_MAX];
        name.copy_from_slice(&g[slot + at..slot + at + NAME_MAX]);
        let mut uri = g[gallery::G_URI..gallery::G_URI + u16_at(&g, gallery::G_URI_LEN) as usize].to_vec();
        uri.push(b'/');
        uri.extend_from_slice(Pubkey::new_from_array(mind.try_into().unwrap()).to_string().as_bytes());
        uri.push(b'/');
        uri.extend_from_slice(index.to_string().as_bytes());
        (slot, number, name, uri, g[4])
    };
    let idx = index.to_le_bytes();
    let pseeds: &[&[u8]] = &[b"nft", mind, &idx, &[pbump]];
    if Pubkey::create_program_address(pseeds, program_id)? != *piece.key {
        return Err(ProgramError::InvalidSeeds);
    }
    let gseeds: &[&[u8]] = &[b"gallery", &[gbump]];
    let mut full = Vec::with_capacity(48);
    piece_name(&name, number, &mut full);
    invoke_signed(
        &gallery::create_asset(piece.key, collection.key, gacc.key, payer.key, owner.key, system.key, &full, &uri),
        &[piece.clone(), collection.clone(), gacc.clone(), payer.clone(), owner.clone(), system.clone(), nft.clone()],
        &[pseeds, gseeds],
    )?;
    let mut g = gacc.try_borrow_mut_data()?;
    g[slot + gallery::R_MINTED] = 1;
    put32(&mut g, slot + gallery::R_NUMBER, number);
    put32(&mut g, gallery::G_MINTED, number);
    put32(&mut g, gallery::G_NEWEST_NUM, number);
    g[gallery::G_NEWEST..gallery::G_NEWEST + NAME_MAX].copy_from_slice(&name);
    msg!("OMEN-1 MINTED {} TO {}", core::str::from_utf8(&full).unwrap_or("?"), owner.key);
    Ok(())
}

/// Keeps a finished reply's art in its model's registry, with a fingerprint of the picture's dots and of the notes.
fn keep_in_registry(racc: &AccountInfo, model: &Pubkey, mind: &Pubkey, index: u64, r: &[u8], a0: usize) -> Result<(), ProgramError> {
    if !racc.is_writable {
        return Err(err(30));
    }
    let mut g = racc.try_borrow_mut_data()?;
    if &g[registry::G_MODEL..registry::G_MODEL + 32] != model.as_ref() {
        return Err(err(36)); // another model's registry
    }
    let kept = u32_at(&g, registry::G_KEPT);
    let g0 = registry::record_at(kept as usize, g.len());
    let e = &mut g[g0..g0 + registry::RECORD];
    e.fill(0);
    e[registry::R_MIND..registry::R_MIND + 32].copy_from_slice(mind.as_ref());
    put64(e, registry::R_INDEX, index);
    e[registry::R_CLAIM..registry::R_CLAIM + 32].copy_from_slice(&r[R_CLAIM..R_CLAIM + 32]);
    e[registry::R_SLOT..registry::R_SLOT + 8].copy_from_slice(&r[48..56]);
    e[registry::R_PIC..registry::R_PIC + NAME_MAX].copy_from_slice(&r[a0 + ART_PIC_NAME..a0 + ART_PIC_NAME + NAME_MAX]);
    e[registry::R_SONG..registry::R_SONG + NAME_MAX].copy_from_slice(&r[a0 + ART_SONG_NAME..a0 + ART_SONG_NAME + NAME_MAX]);
    let want = r[a0 + ART_WANT];
    e[registry::R_WANT] = want;
    // A picture is drawn row by row, so when it is done its rows are its size and its dots are rows by rows.
    let rows = r[a0 + ART_ROWS] as usize;
    if want & WANT_DRAW != 0 && rows > 0 {
        let dots = &r[a0 + ART_PX..a0 + ART_PX + rows * rows];
        e[registry::R_PIC_HASH..registry::R_PIC_HASH + 32].copy_from_slice(&hashv(&[dots]).to_bytes());
    }
    let sung = r[a0 + ART_SUNG] as usize;
    if want & WANT_SING != 0 && sung > 0 {
        let notes = &r[a0 + ART_NOTES..a0 + ART_NOTES + sung];
        e[registry::R_SONG_HASH..registry::R_SONG_HASH + 32].copy_from_slice(&hashv(&[notes]).to_bytes());
    }
    put32(&mut g, registry::G_KEPT, kept.wrapping_add(1));
    msg!("OMEN-1 #{} KEPT IN THE REGISTRY", index);
    Ok(())
}

/// 16: [registry (w), model, authority (s, w), system, this program's data account] registry bump u8. Creates a
/// model's art registry. Once per model, by the program's upgrade authority, who also pays.
fn registry_init(program_id: &Pubkey, accounts: &[AccountInfo], d: &[u8]) -> Result<(), ProgramError> {
    let [racc, model, authority, system, pdata, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    let bump = *d.first().ok_or(ProgramError::InvalidInstructionData)?;
    {
        let md = model.try_borrow_data()?;
        frozen_model(program_id, &md, model.owner)?;
    }
    upgrade_authority(program_id, pdata, authority)?;
    let seeds: &[&[u8]] = &[b"registry", model.key.as_ref(), &[bump]];
    if Pubkey::create_program_address(seeds, program_id)? != *racc.key {
        return Err(ProgramError::InvalidSeeds);
    }
    create_pda(program_id, authority, racc, system, registry::FIRST_SIZE, seeds)?;
    let mut g = racc.try_borrow_mut_data()?;
    g[0..4].copy_from_slice(b"RGST");
    g[4] = bump;
    g[registry::G_MODEL..registry::G_MODEL + 32].copy_from_slice(model.key.as_ref());
    msg!("OMEN-1 REGISTRY OPEN FOR MODEL {}, {} PIECES", model.key, registry::keep(registry::FIRST_SIZE));
    Ok(())
}

/// 17: [registry (w), claim key (s), claimer (s)] mind [32], reply index u64. Marks a piece in the registry as used, once.
/// The claim key the question was asked with must sign, and so must the claimer, which the record keeps. Another
/// program calls this through invoke_signed with an address it derives from its own id as the claimer, and the claim
/// key's signature from the outer transaction, then does what it likes with the piece.
fn claim(program_id: &Pubkey, accounts: &[AccountInfo], d: &[u8]) -> Result<(), ProgramError> {
    let [racc, key, claimer, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    if d.len() < 40 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let (mind, index) = (&d[0..32], u64_at(d, 32));
    if !registry::is_registry(program_id, racc) || !racc.is_writable {
        return Err(err(36));
    }
    if !key.is_signer || !claimer.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let mut g = racc.try_borrow_mut_data()?;
    let kept = (u32_at(&g, registry::G_KEPT) as usize).min(registry::keep(g.len()));
    let e = (0..kept)
        .map(|n| registry::HDR + n * registry::RECORD)
        .find(|&e| &g[e + registry::R_MIND..e + registry::R_MIND + 32] == mind && u64_at(&g, e + registry::R_INDEX) == index)
        .ok_or(err(31))?; // not in the registry
    if g[e + registry::R_CLAIMED] != 0 {
        return Err(err(32)); // already used
    }
    if &g[e + registry::R_CLAIM..e + registry::R_CLAIM + 32] != key.key.as_ref() {
        return Err(err(35)); // not the claim key it was asked with
    }
    g[e + registry::R_CLAIMED] = 1;
    g[e + registry::R_CLAIMER..e + registry::R_CLAIMER + 32].copy_from_slice(claimer.key.as_ref());
    let claimed = u32_at(&g, registry::G_CLAIMED) + 1;
    put32(&mut g, registry::G_CLAIMED, claimed);
    msg!("OMEN-1 #{} CLAIMED BY {}", index, claimer.key);
    Ok(())
}

fn close(reply: &AccountInfo, refund: &AccountInfo) -> Result<(), ProgramError> {
    if !refund.is_writable {
        return Err(ProgramError::InvalidAccountData);
    }
    let lamports = reply.lamports();
    **refund.try_borrow_mut_lamports()? += lamports;
    **reply.try_borrow_mut_lamports()? = 0;
    reply.try_borrow_mut_data()?.fill(0);
    reply.resize(0)?;
    reply.assign(&system_program::ID);
    msg!("OMEN-1 REPLY CLOSED, {} LAMPORTS RETURNED", lamports);
    Ok(())
}

/// How a character appears in the logs. A newline is the start or end of a line when read, and the end of the
/// reply when written.
fn name(b: u8) -> &'static str {
    const P: &str = "!\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~";
    match b {
        b'\n' => "NEWLINE",
        b' ' => "SPACE",
        33..=126 => &P[(b - 33) as usize..(b - 32) as usize],
        _ => "?",
    }
}
