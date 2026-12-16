//! Checks the program's art heads against web/art.js on fixed states.
//! The blob and vectors come from model/song: ART_BLOB and ART_VECTORS name them.
use solana_model::art::Art;

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

#[test]
fn art_matches_reference() {
    let (Ok(bp), Ok(vp)) = (std::env::var("ART_BLOB"), std::env::var("ART_VECTORS")) else {
        eprintln!("ART_BLOB and ART_VECTORS not set, skipping");
        return;
    };
    let blob = std::fs::read(bp).unwrap();
    let art = Art::parse(&blob).expect("art blob parses");
    let m = &art.song.model;
    let mut n = 0;
    for line in std::fs::read_to_string(vp).unwrap().lines() {
        let f: Vec<&str> = line.split(' ').collect();
        let h: Vec<i8> = unhex(f[0]).into_iter().map(|b| b as i8).collect();
        let size = art.pic.size;
        let mut px = vec![0u8; size * size];
        // In parts, the way the program draws it.
        for from in (0..size).step_by(8) {
            art.pic.draw_rows(&h, from, from + 8, &mut px);
        }
        assert_eq!(px, unhex(f[1]), "picture differs on line {n}");
        let mut sh = vec![0i8; m.h];
        let (cls, seed, tonic) = art.song.start(&h, &mut sh);
        assert_eq!((cls, tonic as usize, seed), (f[3].parse().unwrap(), f[4].parse().unwrap(), f[5].parse::<u32>().unwrap()), "start differs on line {n}");
        let (mut hu, mut hn, mut lg) = (vec![0u8; m.h], vec![0i8; m.h], vec![0i64; m.v]);
        let mut rng = seed;
        let mut notes = vec![];
        for i in 0..art.song.steps {
            let (c, r) = m.sample(&sh, &mut hu, &mut lg, m.tau_default, rng, if i == 0 { art.song.hold() } else { usize::MAX });
            rng = r;
            m.step(c, &mut sh, &mut hu, &mut hn);
            notes.push(c as u8);
        }
        assert_eq!(notes, unhex(f[2]), "song differs on line {n}");
        n += 1;
    }
    assert!(n > 0);
    println!("{n} states match");
}
