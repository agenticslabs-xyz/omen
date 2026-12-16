// Minimal MIDI reader: notes, time signatures and ticks per quarter note. Enough for one-line folk tunes.

export function readMidi(buf) {
  const d = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let p = 0;
  const str = (n) => String.fromCharCode(...buf.subarray(p, p + n));
  if (str(4) !== "MThd") throw new Error("not a MIDI file");
  const hdrLen = d.getUint32(4);
  const tracks = d.getUint16(10);
  const tpq = d.getUint16(12);
  if (tpq & 0x8000) throw new Error("SMPTE timing not supported");
  p = 8 + hdrLen;
  const notes = [];
  const timeSigs = [];
  for (let t = 0; t < tracks && p < buf.length; t++) {
    if (str(4) !== "MTrk") throw new Error("bad track");
    const len = d.getUint32(p + 4);
    let q = p + 8;
    const end = q + len;
    let tick = 0, status = 0;
    const open = new Map();
    const vlq = () => { let v = 0, b; do { b = buf[q++]; v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; };
    while (q < end) {
      tick += vlq();
      let s = buf[q];
      if (s & 0x80) q++; else s = status;
      if (s === 0xff) {
        const type = buf[q++];
        const n = vlq();
        if (type === 0x58) timeSigs.push({ tick, num: buf[q], den: 1 << buf[q + 1] });
        q += n;
        continue;
      }
      if (s === 0xf0 || s === 0xf7) { q += vlq(); continue; }
      status = s;
      const hi = s & 0xf0;
      const a = buf[q++];
      const b = hi === 0xc0 || hi === 0xd0 ? 0 : buf[q++];
      if (hi === 0x90 && b > 0) open.set(a, tick);
      else if (hi === 0x80 || (hi === 0x90 && b === 0)) {
        if (open.has(a)) { notes.push({ pitch: a, on: open.get(a), off: tick }); open.delete(a); }
      }
    }
    p = end;
  }
  notes.sort((x, y) => x.on - y.on || y.pitch - x.pitch);
  return { tpq, notes, timeSigs };
}
