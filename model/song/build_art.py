"""Pack Omen's art blob: the song head (quantized GRU1), its start settings (SNG1) and the picture network (PIC1).
Layout in web/art.js. The integer song GRU is quant.py's, unchanged.

usage: python build_art.py --ckpt data/song/song.pt --pic data/song/pic.bin --out out/omen-art.bin
"""
import argparse, hashlib, os, struct, sys
import numpy as np
import torch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from quant import QModel  # noqa: E402

# Keys Omen can sing in, as MIDI root notes: D, G, A, E and C, the usual keys for these tunes.
TONICS = [62, 67, 69, 64, 60]


def pad(b):
    return b + b"\0" * (-len(b) % 8)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", required=True)
    ap.add_argument("--pic", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--tau", type=int, default=205)
    a = ap.parse_args()
    ck = torch.load(a.ckpt, weights_only=False)
    q = QModel(ck)
    song = q.blob(a.tau)
    C, hs, H = ck["classes"], ck["hidden"], ck["omen_h"]
    E = np.clip(np.round(127 * np.tanh(ck["state"]["emb"].numpy().astype(np.float64))), -127, 127).astype(np.int8)
    mix = int(round(ck["mix"] * 256))
    labels = b"".join(m.encode()[:16].ljust(16, b"\0") for m in ck["modes"])
    sng = struct.pack("<4sHHHhBBHH6x", b"SNG1", C, 64, hs, mix, ck["shift_c"], ck["shift_m"], len(TONICS), H)
    sng += pad(np.asarray(ck["pc"], dtype=np.int8).tobytes())
    sng += pad(np.asarray(ck["pc_bias"], dtype="<i4").tobytes())
    sng += pad(np.asarray(ck["pm"], dtype=np.int8).tobytes())
    sng += pad(E.tobytes())
    sng += pad(bytes(TONICS))
    sng += pad(labels)
    pic = open(a.pic, "rb").read()
    assert pic[:4] == b"PIC1" and len(pic) % 8 == 0
    blob = struct.pack("<4sIII", b"ART1", len(song), len(sng), len(pic)) + song + sng + pic
    open(a.out, "wb").write(blob)
    print(f"song H={hs} V={q.V}, {len(song)} bytes; start settings {len(sng)}; picture {len(pic)}")
    print(f"art blob {len(blob)} bytes sha256 {hashlib.sha256(blob).hexdigest()}")


if __name__ == "__main__":
    main()
