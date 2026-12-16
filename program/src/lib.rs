//! Omen-1. A character GRU that runs inside Solana transactions.
//!
//! Model account (created by the client, owned by this program): 80 byte header, then the model blob.
//!   [0..4] "SOLM"  [4] state, 0 = being written, 1 = frozen  [8..12] blob length u32
//!   [16..48] authority  [48..80] sha256 of the blob, set when frozen
//!
//! Mind account, PDA ["mind", model]. Omen's working memory. Every finished reply replaces its state.
//!   [0..4] "MIND"  [8..40] model  [40..48] birth slot  [48..56] asks  [56..64] letters
//!   [64..72] last slot  [72..72+H] hidden state (i8)
//!
//! Reply account, PDA ["reply", mind, index u64 LE]. One question and Omen's answer while it is being written.
//!   [0..4] "RPLY"  [4] phase, 1 = writing, 3 = drawing, 4 = singing, 2 = done  [5] 1 when the last character written was ">"
//!   [8..40] mind  [40..48] index  [48..56] slot asked  [56..64] mind letters before this reply
//!   [64..72] age in slots when asked  [72..76] rng u32  [76..78] question length  [78..80] characters sampled
//!   [80..82] text length  [82..84] text max  [84..86] topic  [88..120] payer, who gets the rent back
//!   What the chain said when the question was asked:
//!   [120..128] epoch  [128..136] slot index in the epoch  [136..144] slots in the epoch  [144..152] unix time
//!   [152..160] most recent slot in the slot hashes sysvar  [160..192] its bank hash  [192..200] router lead
//!   [200..200+H] hidden state  [200+H..200+2H] the mind state the reply started from
//!   then the question (ASCII), then the reply text (ASCII), then the art region (see ART_* below)
//!
//! Art account (created like the model account, ART1 blob, same authority as the weights): a picture network and a
//! song GRU. After the text, Omen draws a picture and sings a phrase from the state its mind is now in.
//!
//! Ask routes the question to a topic and starts the writer from that topic's state mixed with the mind.
//! The writer can write ">" and a code letter; the program puts the value it read at ask time in its place.
//!
//! Absorb folds a finished reply into the mind, logs everything needed to recompute it, then closes the reply
//! and returns its rent to the payer. The transaction logs keep the evidence after the account is gone.
#![allow(unexpected_cfgs)]

pub mod art;
pub mod gru;
pub mod router;

use art::{Art, NOTES_MAX, PIC_MAX, SONG_H_MAX};
use gru::Model;
use solana_program::{
    account_info::AccountInfo,
    clock::Clock,
    epoch_schedule::EpochSchedule,
    hash::Hash,
    hash::hashv,
    msg,
    log::sol_log_data,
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
const REPLY_HDR: usize = 200;
/// A reply nobody finished can be closed this many slots after it was asked, about half an hour.
pub const EXPIRE_SLOTS: u64 = 4_500;
pub const MAX_QUERY: usize = 96;
/// Most characters the writer may sample for one reply, and most bytes of text once live values are filled in.
pub const MAX_RAW: usize = 220;
pub const MAX_REPLY: usize = 240;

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
pub const ART_REGION: usize = (ART_WANT + 1 + 7) & !7;
pub const WANT_DRAW: u8 = 1;
pub const WANT_SING: u8 = 2;
/// Picture rows drawn and notes sung per step transaction.
pub const DRAW_ROWS: usize = 8;
pub const SING_NOTES: usize = 8;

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
        7 => ask(program_id, accounts, rest),
        8 => step(program_id, accounts, rest),
        9 => absorb(program_id, accounts),
        10 => expire(program_id, accounts),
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
        if blob.starts_with(b"ART1") {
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

/// 7: [mind (w), reply (w), model, payer (s, w), system, slot hashes sysvar] bump u8, query ASCII bytes.
/// Opens a reply: routes the question to a topic, starts the writer and records what the chain says right now.
fn ask(program_id: &Pubkey, accounts: &[AccountInfo], d: &[u8]) -> Result<(), ProgramError> {
    let [mind, reply, model, payer, system, hashes, ..] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    owned_writable(program_id, mind)?;
    if hashes.key != &sysvar::slot_hashes::ID {
        return Err(ProgramError::InvalidArgument);
    }
    let (&bump, raw) = d.split_first().ok_or(ProgramError::InvalidInstructionData)?;
    if raw.is_empty() || raw.len() > MAX_QUERY {
        return Err(err(6));
    }
    // The question is kept as printable ASCII. Anything else becomes "?", which the router reads as a space.
    let query: Vec<u8> = raw.iter().map(|&b| if b.is_ascii_graphic() || b == b' ' { b } else { b'?' }).collect();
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
    let (topic, lead) = router.classify(&query, &mut z);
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
    let mut hash_slot = 0u64;
    let mut bank_hash = [0u8; 32];
    {
        // Slot hashes: u64 count, then (slot u64, hash [32]) newest first.
        let hd = hashes.try_borrow_data()?;
        if hd.len() >= 48 && u64_at(&hd, 0) > 0 {
            hash_slot = u64_at(&hd, 8);
            bank_hash.copy_from_slice(&hd[16..48]);
        }
    }

    let mut s = mind.try_borrow_mut_data()?;
    let birth = u64_at(&s, 40);
    let letters = u64_at(&s, 56);
    put64(&mut s, 48, index + 1);
    // Randomness is fixed here, from the slot and the reply number, so nobody can steer the answer later.
    let mut rng = (clock.slot as u32) ^ (index as u32).wrapping_mul(2654435761) ^ 0x9e3779b9;
    if rng == 0 {
        rng = 1;
    }
    let mind_h: Vec<i8> = s[MIND_HDR..MIND_HDR + hh].iter().map(|&b| b as i8).collect();
    let mut h0 = vec![0i8; hh];
    router.start(topic, &mind_h, &mut h0);

    let mut r = reply.try_borrow_mut_data()?;
    r[0..4].copy_from_slice(b"RPLY");
    r[4] = 1;
    r[8..40].copy_from_slice(mind.key.as_ref());
    put64(&mut r, 40, index);
    put64(&mut r, 48, clock.slot);
    put64(&mut r, 56, letters);
    put64(&mut r, 64, clock.slot.saturating_sub(birth));
    r[72..76].copy_from_slice(&rng.to_le_bytes());
    put16(&mut r, 76, query.len() as u16);
    put16(&mut r, 82, MAX_REPLY as u16);
    put16(&mut r, 84, topic as u16);
    r[88..120].copy_from_slice(payer.key.as_ref());
    put64(&mut r, 120, epoch);
    put64(&mut r, 128, slot_index);
    put64(&mut r, 136, slots_in_epoch);
    put64(&mut r, 144, clock.unix_timestamp as u64);
    put64(&mut r, 152, hash_slot);
    r[160..192].copy_from_slice(&bank_hash);
    put64(&mut r, 192, lead as u64);
    r[REPLY_HDR..REPLY_HDR + hh].iter_mut().zip(h0.iter()).for_each(|(o, v)| *o = *v as u8);
    r[REPLY_HDR + hh..REPLY_HDR + 2 * hh].copy_from_slice(&s[MIND_HDR..MIND_HDR + hh]);
    r[REPLY_HDR + 2 * hh..REPLY_HDR + 2 * hh + query.len()].copy_from_slice(&query);
    if want != 0 {
        r[REPLY_HDR + 2 * hh + query.len() + MAX_REPLY + ART_WANT] = want;
    }

    msg!("OMEN-1 ASK #{} SLOT {}: {}", index, clock.slot, core::str::from_utf8(&query).unwrap_or("?"));
    // The three strongest topics and their scores, then the one it heard.
    let mut top = [0usize; 3];
    for k in 0..3 {
        let mut b = usize::MAX;
        for c in 0..router.topics {
            if top[..k].contains(&c) {
                continue;
            }
            if b == usize::MAX || z[c] > z[b] {
                b = c;
            }
        }
        top[k] = b;
    }
    msg!(
        "OMEN-1 #{} WEIGHED {} {} | {} {} | {} {}",
        index, router.label(top[0]), z[top[0]], router.label(top[1]), z[top[1]], router.label(top[2]), z[top[2]]
    );
    msg!("OMEN-1 #{} HEARD {} LEAD {}", index, router.label(topic), lead);
    let mut v = Vec::with_capacity(40);
    let mut line = format!("OMEN-1 #{} CHAIN", index);
    for code in [b'S', b'E', b'P', b'T', b'D'] {
        v.clear();
        live(&r, code, &mut v);
        line.push(' ');
        line.push(code as char);
        line.push(' ');
        line.push_str(core::str::from_utf8(&v).unwrap_or("?"));
    }
    msg!("{}", line);
    Ok(())
}

fn commas(mut n: u64, out: &mut Vec<u8>) {
    let mut d = [0u8; 27];
    let mut i = d.len();
    let mut k = 0;
    loop {
        if k > 0 && k % 3 == 0 {
            i -= 1;
            d[i] = b',';
        }
        i -= 1;
        d[i] = b'0' + (n % 10) as u8;
        n /= 10;
        k += 1;
        if n == 0 {
            break;
        }
    }
    out.extend_from_slice(&d[i..]);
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

/// The text for a live value code, from what the reply recorded at ask time. Unknown codes write nothing.
fn live(r: &[u8], code: u8, out: &mut Vec<u8>) {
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
        _ => "NOTHING",
    }
}

/// 8: [reply (w), model, art] budget u8, then any bytes (ignored, they keep repeated steps unique).
/// Samples up to `budget` characters of a reply, then draws DRAW_ROWS picture rows or sings SING_NOTES notes per
/// call once the text is done. The art account is needed from the drawing on. Anyone can send it.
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
    if r[4] == 2 {
        return Err(err(8)); // already done
    }
    if r[4] == 3 || r[4] == 4 {
        return art_step(program_id, accounts, &md, &mut r, hh);
    }
    let index = u64_at(&r, 40);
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
                "OMEN-1 #{} W{} {} | {} {}.{}% {} {}.{}% {} {}.{}%",
                index, len, nm(c),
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
            live(&r, ch, &mut value);
            let n = value.len().min(max - len);
            r[text0 + len..text0 + len + n].copy_from_slice(&value[..n]);
            msg!("OMEN-1 #{} LIVE W{} {} = {}", index, len, live_name(ch), core::str::from_utf8(&value[..n]).unwrap_or("?"));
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
        if let Some(a0) = art_at(&r, hh) {
            r[4] = if r[a0 + ART_WANT] & WANT_DRAW != 0 { 3 } else { 4 };
            msg!("OMEN-1 #{} WRITTEN", index);
        } else {
            r[4] = 2;
            msg!("OMEN-1 #{} DONE", index);
        }
    }
    Ok(())
}

/// Start of the art region, if this reply has one. Replies opened before it existed do not.
fn art_at(r: &[u8], hh: usize) -> Option<usize> {
    let a0 = REPLY_HDR + 2 * hh + u16_at(r, 76) as usize + MAX_REPLY;
    if r.len() >= a0 + ART_REGION { Some(a0) } else { None }
}

const HEX: &[u8; 16] = b"0123456789abcdef";

/// Draws or sings the next part of a reply's art, from the state Omen's mind is in after the text.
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
    let index = u64_at(r, 40);
    let h: Vec<i8> = r[REPLY_HDR..REPLY_HDR + hh].iter().map(|&b| b as i8).collect();
    if r[4] == 3 {
        let size = art.pic.size;
        let from = r[a0 + ART_ROWS] as usize;
        let to = (from + DRAW_ROWS).min(size);
        art.pic.draw_rows(&h, from, to, &mut r[a0 + ART_PX..a0 + ART_PX + size * size]);
        let mut line = String::with_capacity(24 + 2 * size);
        for row in from..to {
            line.clear();
            line.push_str("OMEN-1 #");
            line.push_str(&index.to_string());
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
            if r[a0 + ART_WANT] & WANT_SING != 0 {
                r[4] = 4;
            } else {
                r[4] = 2;
                msg!("OMEN-1 #{} DONE", index);
            }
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
        msg!("OMEN-1 #{} SINGS {} ON {}", index, song.label(cls), tonic);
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
        msg!("OMEN-1 #{} SING N{} {}", index, n, m.vocab[c] as char);
        n += 1;
    }
    r[a0 + ART_SONG_H..a0 + ART_SONG_H + hs].iter_mut().zip(sh.iter()).for_each(|(o, v)| *o = *v as u8);
    r[a0 + ART_RNG..a0 + ART_RNG + 4].copy_from_slice(&rng.to_le_bytes());
    r[a0 + ART_SUNG] = n as u8;
    if n == song.steps {
        r[4] = 2;
        msg!("OMEN-1 #{} DONE", index);
    }
    Ok(())
}

/// 9: [mind (w), reply (w), model, refund (w)] Folds a finished reply into Omen's mind, logs the evidence,
/// closes the reply and returns its rent to the payer it recorded. Anyone can send it.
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
        if r[4] != 2 {
            return Err(err(9)); // not finished
        }
        let index = u64_at(&r, 40);
        let qlen = u16_at(&r, 76) as usize;
        let len = u16_at(&r, 80) as usize;
        let q0 = REPLY_HDR + 2 * hh;
        let text0 = q0 + qlen;
        s[MIND_HDR..MIND_HDR + hh].copy_from_slice(&r[REPLY_HDR..REPLY_HDR + hh]);
        let letters = u64_at(&s, 56) + len as u64;
        put64(&mut s, 56, letters);
        put64(&mut s, 64, Clock::get()?.slot);
        msg!("OMEN-1 REPLY #{} ({} LETTERS): {}", index, len, core::str::from_utf8(&r[text0..text0 + len]).unwrap_or("?"));
        // Everything needed to recompute this reply: the header from the index on (slot, counters, topic and what
        // the chain said at ask time), the mind state it started from, the question and the text.
        // The rng seed comes from the slot and index.
        match art_at(&r, hh) {
            // With art: also the art account, the picture, the notes, the mode, the key and what was asked for.
            Some(a0) => sol_log_data(&[
                b"OMEN-3 EVIDENCE",
                &r[40..REPLY_HDR],
                &r[REPLY_HDR + hh..REPLY_HDR + 2 * hh],
                &r[q0..text0],
                &r[text0..text0 + len],
                &r[a0 + ART_KEY..a0 + ART_KEY + 32],
                &r[a0 + ART_PX..a0 + ART_PX + PIC_MAX * PIC_MAX],
                &r[a0 + ART_NOTES..a0 + ART_NOTES + r[a0 + ART_SUNG] as usize],
                &r[a0 + ART_MODE..a0 + ART_WANT + 1],
            ]),
            None => sol_log_data(&[b"OMEN-2 EVIDENCE", &r[40..REPLY_HDR], &r[REPLY_HDR + hh..REPLY_HDR + 2 * hh], &r[q0..text0], &r[text0..text0 + len]]),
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
