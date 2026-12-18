// Anything on the page drives the sphere through this. It lives apart from the sphere, which loads later with
// three.js, and it keeps the latest steady state, so a sphere that arrives late starts from where the page is.
const listeners = new Set();
const last = new Map();
const STEADY = new Set(['think', 'state', 'mood']);

export const orb = {
  emit(kind, value) {
    if (STEADY.has(kind)) last.set(kind, value);
    for (const l of listeners) l(kind, value);
  },
  on(listener) {
    listeners.add(listener);
    for (const [kind, value] of last) listener(kind, value);
    return () => listeners.delete(listener);
  },
  pulse: (n = 1) => orb.emit('pulse', n), // a transaction landed
  flash: () => orb.emit('flash'), // a live chain value was read
  think: (level) => orb.emit('think', level), // 0 idle, 1 hearing, 2 writing
  state: (h) => orb.emit('state', h), // the model's hidden state, Int8Array
  mood: (name) => orb.emit('mood', name), // the mood of the latest journal entry, such as 'QUIET'
  fit: () => orb.emit('fit'), // the layout around the sphere changed
  // Another screen takes the sphere: it moves into host and sits behind rect(), at scale times its size.
  borrow: (host, rect, scale) => orb.emit('borrow', { host, rect, scale }),
  // The borrowing screen is closing: the sphere flies back over the hero's place, still drawn on that screen.
  homeward: () => orb.emit('home'),
  giveBack: () => orb.emit('return'),
};
