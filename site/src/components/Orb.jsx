// Omen's core: a sphere of particles linked like a network, with a glow inside.
// It moves with Omen's hidden state, pulses with every transaction the program runs, and flares when Omen reads a
// live value from the chain.
import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';

// Anything on the page can drive the core through this.
const listeners = new Set();
export const orb = {
  emit(kind, value) {
    for (const l of listeners) l(kind, value);
  },
  pulse: (n = 1) => orb.emit('pulse', n), // a transaction landed
  flash: () => orb.emit('flash'), // a live chain value was read
  think: (level) => orb.emit('think', level), // 0 idle, 1 hearing, 2 writing
  state: (h) => orb.emit('state', h), // Omen's hidden state, Int8Array
  mood: (name) => orb.emit('mood', name), // the mood of Omen's latest journal entry, such as 'QUIET'
  fit: () => orb.emit('fit'), // the layout around the sphere changed
  // Another screen takes the sphere: it moves into host and sits behind rect(), at scale times its size.
  borrow: (host, rect, scale) => orb.emit('borrow', { host, rect, scale }),
  // The borrowing screen is closing: the sphere flies back over the hero's place, still drawn on that screen.
  homeward: () => orb.emit('home'),
  giveBack: () => orb.emit('return'),
};

const GROUPS = 64;
// How each journal mood moves the sphere while it is idle: the pace of its motion and how much it glows.
const MOODS = {
  'BRAND NEW': [1.05, 0.1], INSPIRED: [1.35, 0.12], BUSY: [1.3, 0.1], HAPPY: [1.15, 0.1], CURIOUS: [1.1, 0.08],
  CALM: [0.8, 0.04], QUIET: [0.6, 0], THOUGHTFUL: [0.7, 0.03], LONELY: [0.5, 0.02],
};

const NOISE = /* glsl */ `
vec3 mod289(vec3 x){return x-floor(x*(1./289.))*289.;}
vec4 mod289(vec4 x){return x-floor(x*(1./289.))*289.;}
vec4 permute(vec4 x){return mod289(((x*34.)+1.)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1./6.,1./3.);const vec4 D=vec4(0.,.5,1.,2.);
  vec3 i=floor(v+dot(v,C.yyy));vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz);vec3 l=1.-g;vec3 i1=min(g.xyz,l.zxy);vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx;vec3 x2=x0-i2+C.yyy;vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.,i1.z,i2.z,1.))+i.y+vec4(0.,i1.y,i2.y,1.))+i.x+vec4(0.,i1.x,i2.x,1.));
  float n_=.142857142857;vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.*floor(p*ns.z*ns.z);vec4 x_=floor(j*ns.z);vec4 y_=floor(j-7.*x_);
  vec4 x=x_*ns.x+ns.yyyy;vec4 y=y_*ns.x+ns.yyyy;vec4 h=1.-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy);vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.+1.;vec4 s1=floor(b1)*2.+1.;vec4 sh=-step(h,vec4(0.));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x);vec3 p1=vec3(a0.zw,h.y);vec3 p2=vec3(a1.xy,h.z);vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.);m=m*m;
  return 42.*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}`;

// Where a point on the shell sits this frame. Shared by the points and the links so the links follow.
const SHELL = /* glsl */ `
uniform float uTime, uPulse, uThink, uFlash, uIntro, uState[${GROUPS}];
uniform vec3 uPointer; uniform float uPointerAmt;
attribute float aGroup; attribute float aRand;
${NOISE}
vec3 shell(vec3 dir){
  float t=uTime;
  float n=snoise(dir*1.35+vec3(0.,t*.12,t*.05));
  float n2=snoise(dir*3.1-vec3(t*.2,0.,0.));
  float s=uState[int(aGroup)];
  float d=n*(.10+.06*uThink)+n2*.03+s*.11;
  d+=uPulse*.05*sin(aRand*6.2831+t*9.);
  d+=.018*sin(t*.7);
  float near=max(0.,dot(dir,uPointer));
  d+=uPointerAmt*.16*pow(near,8.);
  vec3 p=dir*(1.+d);
  // The intro: each point starts far out and swirls in to its place on the shell.
  float e=1.-uIntro; e*=e;
  float a=e*(2.2+2.6*aRand);
  p.xz=mat2(cos(a),-sin(a),sin(a),cos(a))*p.xz;
  return p*(1.+e*(1.6+4.*aRand));
}`;

const COLOR = /* glsl */ `
vec3 tint(vec3 dir, float r){
  vec3 purple=vec3(.55,.36,.98), blue=vec3(.23,.45,.98), cyan=vec3(.13,.83,.93);
  float k=dir.y*.5+.5+.18*sin(uTime*.25+dir.x*2.);
  vec3 c=k<.5?mix(purple,blue,k*2.):mix(blue,cyan,(k-.5)*2.);
  return mix(c,vec3(.75,.95,1.),uFlash*.55*r);
}`;

const POINT_V = /* glsl */ `
${SHELL}
${COLOR}
uniform float uSize, uRadius;
varying vec3 vColor; varying float vAlpha;
void main(){
  vec3 p=shell(position)*uRadius;
  vec4 mv=modelViewMatrix*vec4(p,1.);
  gl_Position=projectionMatrix*mv;
  float facing=clamp(dot(normalize((modelMatrix*vec4(position,0.)).xyz),vec3(0.,0.,1.))*.5+.5,0.,1.);
  vAlpha=(.18+.82*facing)*(.55+.45*uThink+.4*uPulse)*smoothstep(0.,.35,uIntro);
  vColor=tint(position,aRand);
  gl_PointSize=uSize*(.55+aRand*.9)*(1.+uPulse*.35+uFlash*.4)/-mv.z;
}`;

const POINT_F = /* glsl */ `
varying vec3 vColor; varying float vAlpha;
void main(){
  float d=length(gl_PointCoord-.5);
  float a=smoothstep(.5,.05,d);
  vec3 o=vColor*a*vAlpha; gl_FragColor=vec4(o,max(o.r,max(o.g,o.b)));
}`;

const LINE_V = /* glsl */ `
${SHELL}
${COLOR}
uniform float uRadius;
varying vec3 vColor; varying float vAlpha;
void main(){
  vec3 p=shell(position)*uRadius;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
  float facing=clamp(dot(normalize((modelMatrix*vec4(position,0.)).xyz),vec3(0.,0.,1.))*.5+.5,0.,1.);
  vAlpha=(.05+.2*facing)*(.6+.8*uThink+1.2*uPulse)*pow(uIntro,4.);
  vColor=tint(position,.5);
}`;

const LINE_F = /* glsl */ `
varying vec3 vColor; varying float vAlpha;
void main(){ vec3 o=vColor*vAlpha; gl_FragColor=vec4(o,max(o.r,max(o.g,o.b))); }`;

const CORE_V = /* glsl */ `
uniform float uTime, uThink, uPulse, uFlash, uSize, uIntro;
attribute float aRand;
varying float vAlpha; varying vec3 vColor;
void main(){
  float r=length(position);
  float a=uTime*(.25+.9*uThink)*(1.2-r)+aRand*6.2831;
  vec3 p=vec3(position.x*cos(a)-position.z*sin(a),position.y+.05*sin(uTime*1.3+aRand*9.),position.x*sin(a)+position.z*cos(a));
  float beat=.5+.5*sin(uTime*(1.4+3.*uThink));
  p*=(.85+.25*uThink*beat+.2*uPulse)*(.15+.85*uIntro);
  vec4 mv=modelViewMatrix*vec4(p,1.);
  gl_Position=projectionMatrix*mv;
  vAlpha=(.25+.5*beat*uThink+.6*uPulse+.5*uFlash)*(1.-r*.8);
  vColor=mix(vec3(.62,.5,1.),vec3(.55,.95,1.),clamp(uFlash+aRand*.4,0.,1.));
  gl_PointSize=uSize*(.5+aRand)*(1.+uThink*.5)/-mv.z;
}`;

const GLOW_F = /* glsl */ `
uniform float uTime, uThink, uPulse, uFlash, uIntro;
varying vec2 vUv;
void main(){
  float d=length(vUv-.5)*2.;
  float beat=.5+.5*sin(uTime*(1.4+3.*uThink));
  float a=pow(max(0.,1.-d),2.6)*(.22+.35*uThink*beat+.5*uPulse+.6*uFlash)*uIntro*uIntro;
  vec3 c=mix(vec3(.45,.3,.95),vec3(.35,.85,1.),clamp(uFlash+.3*uThink,0.,1.));
  vec3 o=c*a; gl_FragColor=vec4(o,max(o.r,max(o.g,o.b)));
}`;

function fibonacci(n, rand) {
  const out = new Float32Array(n * 3);
  const g = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const t = g * i + (rand() - 0.5) * 0.4;
    out.set([Math.cos(t) * r, y, Math.sin(t) * r], i * 3);
  }
  return out;
}

function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// `fit` is a ref to the element the sphere should sit inside. The canvas can be larger, so the dust spreads past
// it, but the sphere itself is sized and centred on that element and never reaches past it.
export default function Orb({ className = '', fit }) {
  const host = useRef(null);
  useEffect(() => {
    const el = host.current;
    const small = window.matchMedia('(max-width: 700px)').matches;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const rand = seeded(7);
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'high-performance' });
    } catch {
      el.classList.add('orb-fallback');
      return undefined;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, small ? 1.5 : 1.75));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 50);
    camera.position.set(0, 0, 7.2);
    const group = new THREE.Group();
    scene.add(group);

    const uniforms = {
      uTime: { value: 0 },
      uPulse: { value: 0 },
      uThink: { value: 0 },
      uFlash: { value: 0 },
      uIntro: { value: still ? 1 : 0 },
      uState: { value: new Array(GROUPS).fill(0) },
      uPointer: { value: new THREE.Vector3(0, 0, 1) },
      uPointerAmt: { value: 0 },
      uRadius: { value: 1.75 },
      uSize: { value: (small ? 46 : 58) * renderer.getPixelRatio() },
    };
    // Add light. Each fragment's alpha is its brightest channel, so the canvas holds proper premultiplied colour:
    // dark parts stay see-through and the page shows behind them, and browsers composite it the same way over a
    // blur layer as over the plain page. Light written with zero alpha is dropped by some graphics cards there.
    const additive = {
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneFactor,
    };

    // Shell points, each tied to a group of Omen's hidden units.
    const N = small ? 4200 : 8000;
    const dirs = fibonacci(N, rand);
    const shell = new THREE.BufferGeometry();
    shell.setAttribute('position', new THREE.BufferAttribute(dirs, 3));
    shell.setAttribute('aGroup', new THREE.BufferAttribute(Float32Array.from({ length: N }, () => Math.floor(rand() * GROUPS)), 1));
    shell.setAttribute('aRand', new THREE.BufferAttribute(Float32Array.from({ length: N }, rand), 1));
    group.add(new THREE.Points(shell, new THREE.ShaderMaterial({ uniforms, vertexShader: POINT_V, fragmentShader: POINT_F, ...additive })));

    // Links between near neighbours on a sparser lattice.
    const L = small ? 700 : 1300;
    const ldirs = fibonacci(L, rand);
    const seg = [], lg = [], lr = [];
    for (let i = 0; i < L; i++) {
      const best = [];
      for (let j = 0; j < L; j++) {
        if (j === i) continue;
        const dx = ldirs[i * 3] - ldirs[j * 3], dy = ldirs[i * 3 + 1] - ldirs[j * 3 + 1], dz = ldirs[i * 3 + 2] - ldirs[j * 3 + 2];
        best.push([dx * dx + dy * dy + dz * dz, j]);
      }
      best.sort((a, b) => a[0] - b[0]);
      const g = Math.floor(rand() * GROUPS);
      for (const [, j] of best.slice(0, 2)) {
        if (j < i) continue;
        seg.push(...ldirs.slice(i * 3, i * 3 + 3), ...ldirs.slice(j * 3, j * 3 + 3));
        lg.push(g, g);
        const r = rand();
        lr.push(r, r);
      }
    }
    const lines = new THREE.BufferGeometry();
    lines.setAttribute('position', new THREE.BufferAttribute(new Float32Array(seg), 3));
    lines.setAttribute('aGroup', new THREE.BufferAttribute(new Float32Array(lg), 1));
    lines.setAttribute('aRand', new THREE.BufferAttribute(new Float32Array(lr), 1));
    group.add(new THREE.LineSegments(lines, new THREE.ShaderMaterial({ uniforms, vertexShader: LINE_V, fragmentShader: LINE_F, ...additive })));

    // The inner cluster.
    const C = small ? 700 : 1400;
    const core = new Float32Array(C * 3);
    for (let i = 0; i < C; i++) {
      const v = new THREE.Vector3(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1).normalize().multiplyScalar(Math.pow(rand(), 1.8) * 0.95);
      core.set([v.x, v.y, v.z], i * 3);
    }
    const coreGeo = new THREE.BufferGeometry();
    coreGeo.setAttribute('position', new THREE.BufferAttribute(core, 3));
    coreGeo.setAttribute('aRand', new THREE.BufferAttribute(Float32Array.from({ length: C }, rand), 1));
    group.add(new THREE.Points(coreGeo, new THREE.ShaderMaterial({ uniforms, vertexShader: CORE_V, fragmentShader: POINT_F, ...additive })));

    // A soft light behind the cluster, always facing the camera.
    const glow = new THREE.Mesh(
      new THREE.PlaneGeometry(4.6, 4.6),
      new THREE.ShaderMaterial({
        uniforms,
        vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
        fragmentShader: GLOW_F,
        ...additive,
      }),
    );
    scene.add(glow);

    // Dust drifting around the sphere.
    const DN = small ? 260 : 520;
    const dust = new Float32Array(DN * 3);
    for (let i = 0; i < DN; i++) {
      const v = new THREE.Vector3(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1).normalize().multiplyScalar(2.2 + rand() * 2.8);
      dust.set([v.x, v.y * 0.7, v.z], i * 3);
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dust, 3));
    dustGeo.setAttribute('aRand', new THREE.BufferAttribute(Float32Array.from({ length: DN }, rand), 1));
    const dustMat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: `uniform float uTime,uSize,uPulse,uIntro; attribute float aRand; varying float vAlpha; varying vec3 vColor;
        void main(){ vec3 p=position; float a=uTime*.03*(1.+aRand); p.xz=mat2(cos(a),-sin(a),sin(a),cos(a))*p.xz; p.y+=.15*sin(uTime*.4+aRand*20.);
        vec4 mv=modelViewMatrix*vec4(p,1.); gl_Position=projectionMatrix*mv; vAlpha=(.25+.35*aRand+.3*uPulse)*uIntro; vColor=mix(vec3(.5,.4,1.),vec3(.4,.9,1.),aRand);
        gl_PointSize=uSize*.45*(.4+aRand)/-mv.z; }`,
      fragmentShader: POINT_F,
      ...additive,
    });
    scene.add(new THREE.Points(dustGeo, dustMat));

    // Input: drag to turn it, hover to touch it.
    let dragging = false, lastX = 0, lastY = 0, spinX = 0, spinY = 0, pointerAmt = 0, pointerOn = false;
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), ball = new THREE.Sphere(new THREE.Vector3(), 1.75);
    const hit = new THREE.Vector3();
    const onMove = (e) => {
      const r = el.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      pointerOn = !!ray.ray.intersectSphere(ball, hit);
      if (pointerOn) uniforms.uPointer.value.copy(group.worldToLocal(hit.clone()).normalize());
      if (dragging) {
        spinY += (e.clientX - lastX) * 0.0009;
        spinX += (e.clientY - lastY) * 0.0009;
        lastX = e.clientX;
        lastY = e.clientY;
      }
    };
    const onDown = (e) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
    };
    const onUp = () => (dragging = false);
    const onLeave = () => (pointerOn = false);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerdown', onDown);
    window.addEventListener('pointerup', onUp);
    el.addEventListener('pointerleave', onLeave);

    // Events from the page.
    let pulse = 0, flash = 0, think = 0, thinkTarget = 0;
    let pace = 1, paceTarget = 1, glowBase = 0, glowTarget = 0;
    // The sphere's canvas lives in el, or in a borrowing screen's host while that screen is open.
    let box = el, lend = null;
    // On a move the sphere starts where it was on screen, at the size it was, and glides to its new place.
    const move = (to) => {
      if (box === to) return;
      const was = box.getBoundingClientRect();
      const cx = was.left + W / 2 + at.dx, cy = was.top + H / 2 + at.dy, across = (1.75 * H) / (tan() * at.z);
      to.appendChild(renderer.domElement);
      box = to;
      ro.disconnect();
      ro.observe(box);
      if (!lend && fit?.current) ro.observe(fit.current);
      io.disconnect();
      io.observe(box);
      resize();
      if (still) return;
      const now = box.getBoundingClientRect();
      at.dx = cx - (now.left + W / 2);
      at.dy = cy - (now.top + H / 2);
      at.z = (1.75 * H) / (tan() * Math.max(1, across));
      place();
    };
    const target = new Array(GROUPS).fill(0);
    const onEvent = (kind, v) => {
      if (kind === 'pulse') pulse = Math.min(1.4, pulse + 0.55 * (v || 1));
      if (kind === 'flash') flash = 1;
      if (kind === 'fit') resize();
      if (kind === 'think') thinkTarget = v;
      if (kind === 'mood') [paceTarget, glowTarget] = MOODS[v] ?? [1, 0];
      if (kind === 'borrow') {
        lend = v;
        move(v.host);
      }
      if (kind === 'home' && lend && fit?.current) {
        lend = { ...lend, rect: () => fit.current.getBoundingClientRect(), scale: 0.9 };
        resize();
      }
      if (kind === 'return' && lend) {
        lend = null;
        move(el);
      }
      if (kind === 'state' && v?.length) {
        const per = v.length / GROUPS;
        for (let g = 0; g < GROUPS; g++) {
          let s = 0;
          for (let k = Math.floor(g * per); k < Math.floor((g + 1) * per); k++) s += v[k];
          target[g] = Math.max(-1, Math.min(1, (s / Math.max(1, Math.floor(per)) / 127) * 1.6));
        }
      }
    };
    listeners.add(onEvent);

    // Where the camera should be. When the slot moves, the sphere glides there over a few frames.
    let W = 1, H = 1;
    const aim = { z: 7.2, dx: 0, dy: 0 }, at = { z: 7.2, dx: 0, dy: 0 };
    let placed = false;
    const tan = () => Math.tan((camera.fov * Math.PI) / 360);
    const place = () => {
      if (lend || fit?.current || Math.abs(at.dx) + Math.abs(at.dy) > 0.5) camera.setViewOffset(W, H, -at.dx, -at.dy, W, H);
      else camera.clearViewOffset();
      camera.position.z = at.z;
      // A small sphere on a tall screen puts the camera far back. The far plane follows it, or the sphere is cut off.
      camera.far = Math.max(50, at.z + 12);
      camera.updateProjectionMatrix();
    };
    const resize = () => {
      W = box.clientWidth;
      H = box.clientHeight;
      renderer.setSize(W, H, false);
      camera.aspect = W / Math.max(1, H);
      const slot = fit?.current;
      if (lend || slot) {
        // Size the sphere to the slot, with room for its wobble, then shift the view so it sits at the slot's centre.
        const a = box.getBoundingClientRect(), b = lend ? lend.rect() : slot.getBoundingClientRect();
        // A borrowing screen sets the size itself, so the hero's floor does not push the sphere past its place there.
        const target = lend ? Math.max(64, lend.scale * Math.min(b.width, b.height)) : Math.max(120, 0.9 * Math.min(b.width, b.height));
        aim.z = (1.75 * H) / (tan() * target);
        aim.dx = b.left + b.width / 2 - (a.left + W / 2);
        aim.dy = b.top + b.height / 2 - (a.top + H / 2);
      } else {
        aim.z = camera.aspect >= 1 ? 8.4 : Math.min(9.6, 7.2 / Math.pow(camera.aspect, 0.75));
        aim.dx = aim.dy = 0;
      }
      if (!placed || still) Object.assign(at, aim);
      placed = true;
      place();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    if (fit?.current) ro.observe(fit.current);
    resize();

    // The intro runs once, on its own clock, and ends with a flare as the sphere settles.
    const INTRO = 1.4;
    let intro = still ? INTRO : 0;
    let raf = 0, last = performance.now(), visible = true;
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    io.observe(el);
    const frame = (now) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!visible || document.hidden) return;
      // The mood only shows while the sphere is idle in the hero. Answering and the art screen run at the usual pace.
      const idle = !lend && thinkTarget === 0;
      pace += ((idle ? paceTarget : 1) - pace) * Math.min(1, dt * 0.8);
      glowBase += ((idle ? glowTarget : 0) - glowBase) * Math.min(1, dt * 0.8);
      const speed = still ? 0.15 : pace;
      uniforms.uTime.value += dt * speed;
      if (intro < INTRO) {
        intro = Math.min(INTRO, intro + dt);
        const k = 1 - Math.pow(1 - intro / INTRO, 3);
        uniforms.uIntro.value = k;
        if (intro >= INTRO) {
          flash = 0.8;
          pulse = Math.min(1.4, pulse + 0.6);
        }
      }
      pulse *= Math.exp(-dt * 2.6);
      flash *= Math.exp(-dt * 1.6);
      think += (thinkTarget * 0.5 - think) * Math.min(1, dt * 2.5);
      pointerAmt += ((pointerOn ? 1 : 0) - pointerAmt) * Math.min(1, dt * 4);
      uniforms.uPulse.value = still ? pulse * 0.3 : pulse;
      uniforms.uFlash.value = flash;
      uniforms.uThink.value = Math.max(think, glowBase);
      uniforms.uPointerAmt.value = pointerAmt;
      const st = uniforms.uState.value;
      for (let g = 0; g < GROUPS; g++) st[g] += (target[g] - st[g]) * Math.min(1, dt * 3);
      spinX *= Math.exp(-dt * 3);
      spinY *= Math.exp(-dt * 3);
      group.rotation.y += (0.06 + think * 0.25) * dt * speed + spinY;
      group.rotation.x = Math.max(-0.8, Math.min(0.8, group.rotation.x + spinX)) * (1 - dt * 0.5);
      if (Math.abs(aim.z - at.z) > 1e-3 || Math.abs(aim.dx - at.dx) > 0.2 || Math.abs(aim.dy - at.dy) > 0.2) {
        const k = Math.min(1, dt * 7);
        at.z += (aim.z - at.z) * k;
        at.dx += (aim.dx - at.dx) * k;
        at.dy += (aim.dy - at.dy) * k;
        place();
      }
      glow.quaternion.copy(camera.quaternion);
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      listeners.delete(onEvent);
      ro.disconnect();
      io.disconnect();
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointerleave', onLeave);
      scene.traverse((o) => {
        o.geometry?.dispose();
        o.material?.dispose();
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);
  return <div ref={host} className={`orb ${className}`} aria-hidden="true" />;
}
