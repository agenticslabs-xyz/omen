// Site switches. The relayer URL can also come from VITE_RELAYER at build time.
// A production build talks to the relayer on its own origin, where the Worker serves both.
export const site = {
  name: 'Omen-1',
  relayer: import.meta.env.VITE_RELAYER ?? (import.meta.env.DEV ? 'http://127.0.0.1:8787' : ''),
  // Who made Omen. Hosted under Agentics Labs at omen.agenticslabs.xyz.
  creator: { name: 'Agentics Labs', url: 'https://agenticslabs.xyz' },
  showCreator: true,
  // The source, linked from the top bar. Leave empty to hide the link.
  github: 'https://github.com/agenticslabs-xyz/omen',
};
