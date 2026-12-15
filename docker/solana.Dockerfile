FROM rust:1-bookworm

RUN apt-get update && apt-get install -y --no-install-recommends \
      curl ca-certificates bzip2 libudev-dev pkg-config libssl-dev \
    && rm -rf /var/lib/apt/lists/*

RUN sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"
ENV PATH="/root/.local/share/solana/install/active_release/bin:${PATH}"

# Pull the SBF platform tools into the image so builds work offline.
RUN cargo new --lib /tmp/warm && cd /tmp/warm \
    && printf '[lib]\ncrate-type = ["cdylib", "lib"]\n' >> Cargo.toml \
    && cargo build-sbf || true && rm -rf /tmp/warm

WORKDIR /work
