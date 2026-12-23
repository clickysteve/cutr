/*
 * CUTR <-> BENDR bridge, API version 1.
 *
 * Injected by scripts/build-engine.mjs into a generated copy of the pinned BENDR build, as a
 * separate <script> after BENDR's own. It runs in BENDR's window and shares BENDR's top-level
 * scope (classic scripts in one realm share global lexical bindings), so it can reach BENDR's
 * real engine: its parameter registry, sources, mixer, modulation and renderFrame(). Nothing
 * here re-implements an effect: every pixel comes from BENDR's own shaders.
 *
 * This file is the whole contract between CUTR and BENDR internals. If an upstream update
 * renames something used here, `contract()` reports it and CUTR refuses to start the engine
 * rather than rendering something wrong. The typed side lives in src/bendr/adapter.ts.
 *
 * Globals of BENDR used here (see docs/BENDR-INTEGRATION.md):
 *   P, PLIST, CLIST, MLIST, CHANNELS, SECTIONS, chanBase, mBase, bumpParams, SRC, genMode,
 *   GEN_SHAPES, GEN_WAVES, GEN_COLS, MIXMODES, MIXBLENDS, MIXKEYS, FONTS, PRESETS, BENDS,
 *   bendHeld, bendMix, stillHeld, routes, audioBands, bpm, beatPhase, offline, canvas, gl,
 *   setProcRes, procW, procH, chanRT, CH_RTS, clearRT, flushBuffers, autoGain, syncState,
 *   vrollpos, humpos, renderFrame, resetGlobals, captureState, restoreState, cancelGlide,
 *   activeChan, frameNo, ctxLost, busSrc, mixMode, mixBlend, mixKey, wipeInv, mixMode2,
 *   mixBlend2, mixKey2, wipeInv2, mixModeM, mixBlendM, mixKeyM, wipeInvM, meltMode,
 *   meltMode2, meltModeM, fbWrap, fbMirror, fbBlend, fbNL, fbInvert, fbFlip, outModel,
 *   osdMode, ilMode, flowField, flowEdge, mixTopo, morphA, morphB, toast, makeRT (wrapped),
 *   shakeT, shakeOff, beatPhase, beatCount, chaosState, spikeV, mods, modVal, anaPrev,
 *   anaWasOn, mdAvg, motionPeak, cutV, fieldPrev, fieldOut
 */
(function () {
  'use strict';
  var API_VERSION = 2;
  var MODE = window.__CUTR_MODE || 'engine';

  // ------------------------------------------------------------------ contract check
  function contract() {
    var need = {
      P: typeof P, PLIST: typeof PLIST, CLIST: typeof CLIST, MLIST: typeof MLIST, CHANNELS: typeof CHANNELS,
      chanBase: typeof chanBase, mBase: typeof mBase, SRC: typeof SRC, genMode: typeof genMode,
      renderFrame: typeof renderFrame, setProcRes: typeof setProcRes, captureState: typeof captureState,
      restoreState: typeof restoreState, resetGlobals: typeof resetGlobals, chanRT: typeof chanRT,
      clearRT: typeof clearRT, flushBuffers: typeof flushBuffers, audioBands: typeof audioBands,
      PRESETS: typeof PRESETS, BENDS: typeof BENDS, bendHeld: typeof bendHeld, stillHeld: typeof stillHeld,
      MIXMODES: typeof MIXMODES, MIXBLENDS: typeof MIXBLENDS, MIXKEYS: typeof MIXKEYS, FONTS: typeof FONTS,
      GEN_SHAPES: typeof GEN_SHAPES, busSrc: typeof busSrc, canvas: typeof canvas, gl: typeof gl,
      makeRT: typeof makeRT, COMMON: typeof COMMON, VS: typeof VS, draw: typeof draw,
      perfRec: typeof perfRec, edgeMode: typeof edgeMode, perfFlat: typeof perfFlat,
    };
    var missing = [];
    for (var k in need) if (need[k] === 'undefined') missing.push(k);
    return missing;
  }

  // ------------------------------------------------------------------ determinism
  // Every random number BENDR draws comes from this generator, reseeded by CUTR before each
  // frame from (project seed, frame index): the same frame always draws the same numbers.
  var rngState = 1;
  function mulberry32() {
    rngState |= 0; rngState = (rngState + 0x6d2b79f5) | 0;
    var t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  var nativeRandom = Math.random;

  // A render target BENDR allocates lazily starts transparent black, but one it has flushed is
  // opaque black, so the first frame after an allocation came out different from the same frame
  // after a flush. Clear new targets the way a flush does, so the two are the same state.
  if (typeof makeRT === 'function') {
    var nativeMakeRT = makeRT;
    makeRT = function (w, h, float16) {
      var rt = nativeMakeRT(w, h, float16);
      if (rt) { gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
      return rt;
    };
  }
  var frameSeed = 1, seeded = false;
  function seed(n) {
    frameSeed = n >>> 0;
    rngState = frameSeed;
    seeded = true;
    Math.random = mulberry32;
  }
  function unseed() { seeded = false; Math.random = nativeRandom; }

  // One random stream per stage. BENDR's modulators draw a varying number of random numbers
  // depending on their own history (a chaos target that comes due, a spike, a sample-and-hold
  // wrap), and each channel's sync model does the same. On one shared stream that shifted every
  // number drawn after it, so a channel's picture depended on things it never reads. Each stage
  // now starts its own stream from (frame seed, stage).
  function restream(stage) {
    if (!seeded) return;
    var h = Math.imul(frameSeed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(stage + 1, 0xc2b2ae35);
    rngState = (h ^ (h >>> 13)) >>> 0;
  }
  function wrapStage(name, stageOf, after) {
    if (typeof window[name] !== 'function') return;
    var native = window[name];
    window[name] = function () {
      if (!after) restream(stageOf(arguments));
      var r = native.apply(this, arguments);
      if (after) restream(stageOf(arguments));
      return r;
    };
  }
  // after the modulators: whatever they drew, the rest of the frame starts clean
  wrapStage('updateMod', function () { return 1; }, true);
  wrapStage('updateSyncChannel', function (a) { return 10 + CHANNELS.indexOf(a[0]); }, false);
  wrapStage('renderChannel', function (a) { return 20 + CHANNELS.indexOf(a[0]); }, false);

  // ------------------------------------------------------------------ helpers
  function clampParam(p, v) {
    v = +v;
    if (!isFinite(v)) return p.def;
    return Math.min(p.max, Math.max(p.min, v));
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function selOptions(id) {
    var s = document.getElementById(id);
    return s ? Array.prototype.map.call(s.options, function (o) { return o.value; }) : [];
  }

  // channel buffers only: the feedback store, frame ring, flow store, shader history
  function flushChannel(ch) {
    var c = chanRT[ch];
    if (c && c.allocated) {
      for (var i = 0; i < CH_RTS.length; i++) if (c[CH_RTS[i]]) clearRT(c[CH_RTS[i]]);
      if (c.glslPrev) clearRT(c.glslPrev);
      if (c.ring) { for (var j = 0; j < c.ring.length; j++) clearRT(c.ring[j]); c.ringW = 0; c.ringFilled = 0; }
      c.flowLast = -99;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    autoGain[ch] = 1;
    vrollpos[ch] = 0; humpos[ch] = 0;
    delete syncState[ch];
    if (typeof shakeT !== 'undefined') shakeT[ch] = 0;
    if (typeof shakeOff !== 'undefined' && shakeOff[ch]) { shakeOff[ch].x = 0; shakeOff[ch].y = 0; }
    var S = SRC[ch];
    S.glslFrame = 0;
  }

  // ------------------------------------------------------------------ sources
  var mediaLoads = {}; // ch -> {url, promise}

  function waitVideo(v, url) {
    return new Promise(function (res, rej) {
      if (v.readyState >= 2 && v.src === url) return res(true);
      var done = false;
      var fin = function (ok, err) {
        if (done) return; done = true;
        v.removeEventListener('loadeddata', onOk); v.removeEventListener('error', onErr);
        clearTimeout(timer);
        // another source took the channel before this one loaded: it did not load, but no error
        if (v.src !== url) return res(false);
        ok ? res(true) : rej(err || new Error('video did not load'));
      };
      var onOk = function () { fin(true); };
      var onErr = function () { fin(false, new Error('this browser cannot decode the video')); };
      v.addEventListener('loadeddata', onOk); v.addEventListener('error', onErr);
      var timer = setTimeout(function () { fin(false, new Error('video load timed out')); }, 20000);
    });
  }
  function waitImage(img, url) {
    return new Promise(function (res, rej) {
      if (img.complete && img.naturalWidth > 0 && img.src === url) return res(true);
      // listeners, not onload: a second still on the channel must not orphan this promise
      var fin = function (ok) {
        img.removeEventListener('load', onOk); img.removeEventListener('error', onErr);
        if (img.src !== url) return res(false); // superseded by another still
        ok ? res(true) : rej(new Error('this browser cannot decode the image'));
      };
      var onOk = function () { fin(true); };
      var onErr = function () { fin(false); };
      img.addEventListener('load', onOk); img.addEventListener('error', onErr);
    });
  }

  /** Put a source on a channel. Returns a promise that settles when the source can be drawn. */
  function setSource(ch, src) {
    var S = SRC[ch];
    var kind = src.kind;
    if (kind === 'video' || kind === 'image') {
      var url = src.url;
      if (kind === 'video') {
        if (S.mode !== 'file' || S.still || S.__cutrUrl !== url) {
          try { S.video.pause(); } catch (e) {}
          S.video.srcObject = null;
          S.still = false; S.stillAnim = false;
          S.video.muted = true; S.video.loop = true;
          S.video.preload = 'auto';
          S.video.src = url;
          S.__cutrUrl = url;
          S.name = src.name || 'clip';
          mediaLoads[ch] = waitVideo(S.video, url);
        }
        S.mode = 'file'; S.speed = 1; S.tpRate = 1;
        return mediaLoads[ch] || Promise.resolve(true);
      }
      if (S.mode !== 'file' || !S.still || S.__cutrUrl !== url) {
        try { S.video.pause(); } catch (e) {}
        if (!S.img) { S.img = new Image(); S.img.decoding = 'async'; }
        S.img.src = url;
        S.__cutrUrl = url;
        S.still = true;
        S.stillAnim = !!src.animated;
        S.stillDirty = true;
        S.name = src.name || 'still';
        mediaLoads[ch] = waitImage(S.img, url).then(function (ok) {
          if (!ok) return false;
          S.stillDirty = true;
          S.aspect = (S.img.naturalWidth || 16) / (S.img.naturalHeight || 9);
          return true;
        });
      }
      S.mode = 'file'; S.speed = 1; S.tpRate = 1;
      return mediaLoads[ch] || Promise.resolve(true);
    }
    // generated sources need nothing loaded
    if (S.mode === 'file' && !S.still) { try { S.video.pause(); } catch (e) {} }
    S.still = false; S.stillAnim = false; S.__cutrUrl = '';
    S.speed = 1; S.tpRate = 1;
    if (kind === 'pattern') { S.mode = 'pattern'; S.pattern = src.pattern || 'bars'; S.name = 'pattern'; }
    else if (kind === 'synth') {
      S.mode = 'synth'; S.name = 'synth';
      if (src.genMode) genMode[ch] = { shape: src.genMode.shape | 0, wave: src.genMode.wave | 0, col: src.genMode.col | 0 };
    } else if (kind === 'text') {
      S.mode = 'text'; S.name = 'text';
      if (src.text) for (var k in src.text) if (k in S.text) S.text[k] = src.text[k];
    } else if (kind === 'glsl') {
      S.mode = 'glsl'; S.name = 'shader';
      if (S.glsl !== src.code) { S.glsl = src.code; S.glslProg = null; S.glslErr = ''; }
      S.glslF0 = src.feed0 || 'none'; S.glslF2 = src.feed2 || 'none';
    } else if (kind === 'feed') { S.mode = 'feed'; S.feed = src.feed || 'PGM'; S.name = 'feed'; }
    return Promise.resolve(true);
  }

  // ------------------------------------------------------------------ the API
  var GLOBALS = {
    mixMode: function (v) { mixMode = v | 0; }, mixBlend: function (v) { mixBlend = v | 0; }, mixKey: function (v) { mixKey = v | 0; },
    wipeInv: function (v) { wipeInv = !!v; }, meltMode: function (v) { meltMode = v | 0; },
    mixMode2: function (v) { mixMode2 = v | 0; }, mixBlend2: function (v) { mixBlend2 = v | 0; }, mixKey2: function (v) { mixKey2 = v | 0; },
    wipeInv2: function (v) { wipeInv2 = !!v; }, meltMode2: function (v) { meltMode2 = v | 0; },
    mixModeM: function (v) { mixModeM = v | 0; }, mixBlendM: function (v) { mixBlendM = v | 0; }, mixKeyM: function (v) { mixKeyM = v | 0; },
    wipeInvM: function (v) { wipeInvM = !!v; }, meltModeM: function (v) { meltModeM = v | 0; },
    fbWrap: function (v) { fbWrap = v | 0; }, fbMirror: function (v) { fbMirror = v | 0; }, fbBlend: function (v) { fbBlend = v | 0; },
    fbNL: function (v) { fbNL = v | 0; }, fbInvert: function (v) { fbInvert = !!v; }, fbFlip: function (v) { fbFlip = v | 0; },
    outModel: function (v) { outModel = v | 0; }, osdMode: function (v) { osdMode = v | 0; }, ilMode: function (v) { ilMode = v | 0; },
    flowField: function (v) { flowField = v | 0; }, flowEdge: function (v) { flowEdge = v | 0; },
    keyChroma: function (v) { keyChroma = !!v; },
    edgeMode: function (v) { edgeMode = Math.max(0, Math.min(2, v | 0)); },
    bus1: function (v) { busSrc.b1 = [v[0], v[1]]; }, bus2: function (v) { busSrc.b2 = [v[0], v[1]]; },
  };

  /**
   * Every buffer that carries a picture from one frame to the next: BENDR's own flush (feedback,
   * frame stores, phosphor, frame ring, bus history) plus the interlace field store, which
   * BENDR's flush leaves alone.
   */
  // BENDR's modulation sources (LFOs, envelopes, chaos, spike, beat clock, content analysis)
  // run on from wherever they were. CUTR drives no BENDR routes during playback, but a
  // reset should still mean the same thing every time.
  function resetModState() {
    if (typeof beatPhase !== 'undefined') { beatPhase = 0; beatCount = 0; }
    if (typeof chaosState !== 'undefined') { chaosState.cur = 0; chaosState.target = 0; chaosState.timer = 0; }
    if (typeof spikeV !== 'undefined') spikeV = 0;
    if (typeof mods !== 'undefined') {
      for (var i = 0; i < mods.length; i++) {
        var m = mods[i];
        if (m.type === 'lfo') { m.phase = 0; m.snh = 0; m.lastPh = 0; m.d = 0; }
        else if (m.type === 'env') { m.level = 0; m.stage = 'd'; m.prevGate = false; m.gate = false; m.avg = 0; m.beat = 0; }
      }
    }
    if (typeof modVal !== 'undefined') for (var k in modVal) modVal[k] = 0;
    if (typeof anaPrev !== 'undefined') { anaPrev.fill(0); anaWasOn = false; mdAvg = 0.02; motionPeak = 0.05; cutV = 0; }
  }

  function flushAllState() {
    resetModState();
    flushBuffers();
    for (var c = 0; c < CHANNELS.length; c++) flushChannel(CHANNELS[c]);
    if (typeof fieldPrev !== 'undefined' && fieldPrev) clearRT(fieldPrev);
    if (typeof fieldOut !== 'undefined' && fieldOut) clearRT(fieldOut);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }


  // ------------------------------------------------------------------ CUTR finishing pass
  // Colour Lab's grade, drawn over the finished frame after BENDR's display pass: the frame is
  // copied off the default framebuffer and drawn back through this shader. It is a pure
  // function of the pixel, its position and the uniforms, so it is the same in every render.
  // BENDR's own phosphor store, codec tap and rescan have already read the frame by then, so
  // the grade never feeds back into BENDR.
  var FS_FINISH = COMMON +
    'uniform sampler2D u_src;\n' +
    'uniform float u_exposure,u_black,u_white,u_contrast,u_bright,u_gamma,u_sat,u_vib,u_hue;\n' +
    'uniform vec3 u_gain,u_spot;\n' +
    'uniform float u_swap,u_swapAmt,u_iso,u_isoAmt,u_falseCol,u_thresh,u_gradMap;\n' +
    'uniform float u_palMethod,u_palAmt,u_palSmooth,u_ditherKind,u_ditherAmt,u_palN;\n' +
    'uniform vec3 u_pal[32];\n' +
    'float bayer(vec2 p, float k){\n' +
    '  vec2 a=mod(floor(p),2.0), b=mod(floor(p*0.5),2.0), c=mod(floor(p*0.25),2.0);\n' +
    '  if(k<0.5) return (2.0*a.x+3.0*a.y-4.0*a.x*a.y+0.5)/4.0;\n' +
    '  float v4=(2.0*a.x+3.0*a.y-4.0*a.x*a.y)*4.0+(2.0*b.x+3.0*b.y-4.0*b.x*b.y);\n' +
    '  if(k<1.5) return (v4+0.5)/16.0;\n' +
    '  float v8=v4*4.0+(2.0*c.x+3.0*c.y-4.0*c.x*c.y);\n' +
    '  if(k<2.5) return (v8+0.5)/64.0;\n' +
    '  return h21(floor(p)*0.0137+0.31);\n' +
    '}\n' +
    'vec3 palAt(int i){ return u_pal[clamp(i,0,31)]; }\n' +
    'vec3 nearestPal(vec3 c){\n' +
    '  vec3 best=palAt(0); float bd=1e9;\n' +
    '  for(int i=0;i<32;i++){ if(float(i)>=u_palN) break; vec3 d=c-u_pal[i]; d*=vec3(0.30,0.59,0.11)*3.0+0.2; float e=dot(d,d); if(e<bd){bd=e;best=u_pal[i];} }\n' +
    '  return best;\n' +
    '}\n' +
    'vec3 gradPal(float y, float smooth_){\n' +
    '  float p=clamp(y,0.0,1.0)*(u_palN-1.0); float n0=floor(p); float fr=p-n0;\n' +
    '  if(smooth_<0.5) fr=step(0.5,fr);\n' +
    '  return mix(palAt(int(n0)), palAt(int(min(n0+1.0,u_palN-1.0))), fr);\n' +
    '}\n' +
    'vec3 heat(float y){ return clamp(vec3(1.5-abs(4.0*y-3.0), 1.5-abs(4.0*y-2.0), 1.5-abs(4.0*y-1.0)),0.0,1.0); }\n' +
    'vec3 swapc(vec3 c, float m){\n' +
    '  if(m<0.5) return c; if(m<1.5) return c.rbg; if(m<2.5) return c.grb; if(m<3.5) return c.gbr; if(m<4.5) return c.brg; return c.bgr;\n' +
    '}\n' +
    'void main(){\n' +
    '  vec2 uv=gl_FragCoord.xy/u_res;\n' +
    '  vec3 c=texture(u_src,uv).rgb;\n' +
    '  c*=exp2(u_exposure)*u_gain;\n' +
    '  c=(c-u_black)/max(1e-3,u_white-u_black);\n' +
    '  c=(c-0.5)*u_contrast+0.5+u_bright;\n' +
    '  c=pow(max(c,0.0),vec3(1.0/max(0.05,u_gamma)));\n' +
    '  vec3 y=rgb2yiq(c);\n' +
    '  float a=u_hue*6.2831853; float ca=cos(a), sa=sin(a);\n' +
    '  y.yz=vec2(y.y*ca-y.z*sa, y.y*sa+y.z*ca);\n' +
    '  float chromaN=min(1.0,length(y.yz)/0.5);\n' +
    '  y.yz*=u_sat*(1.0+u_vib*(1.0-chromaN));\n' +
    '  c=clamp(yiq2rgb(y),0.0,1.0);\n' +
    '  if(u_swapAmt>0.0) c=mix(c,swapc(c,u_swap),clamp(u_swapAmt,0.0,1.0));\n' +
    '  if(u_isoAmt>0.0){ float v=u_iso<0.5?c.r:(u_iso<1.5?c.g:c.b); vec3 iso=u_iso<0.5?vec3(v,0.0,0.0):(u_iso<1.5?vec3(0.0,v,0.0):vec3(0.0,0.0,v)); c=mix(c,iso,clamp(u_isoAmt,0.0,1.0)); }\n' +
    '  float L=dot(c,vec3(0.299,0.587,0.114));\n' +
    '  if(u_falseCol>0.0) c=mix(c,heat(L),u_falseCol);\n' +
    '  if(u_gradMap>0.0){ vec3 g = u_palN>1.5 ? gradPal(L,1.0) : mix(vec3(0.0), u_spot, smoothstep(0.0,1.0,L)) + vec3(smoothstep(0.75,1.0,L)); c=mix(c,g,u_gradMap); }\n' +
    '  float dth = u_ditherAmt>0.0 ? (bayer(gl_FragCoord.xy, u_ditherKind)-0.5)*u_ditherAmt : 0.0;\n' +
    '  if(u_thresh>0.0){ L=dot(c,vec3(0.299,0.587,0.114)); vec3 t = (L+dth*0.5)>0.5 ? u_spot : vec3(0.0); c=mix(c,t,u_thresh); }\n' +
    '  if(u_palN>0.5 && u_palAmt>0.0){\n' +
    '    L=dot(c,vec3(0.299,0.587,0.114));\n' +
    '    vec3 p;\n' +
    '    if(u_palMethod<1.5){ vec3 n=nearestPal(c); vec3 ny=rgb2yiq(n), cy=rgb2yiq(c); p=yiq2rgb(vec3(cy.x, mix(cy.yz, ny.yz, 0.85))); }\n' +
    '    else if(u_palMethod<2.5){ p=gradPal(L, u_palSmooth); }\n' +
    '    else if(u_palMethod<3.5){ p=nearestPal(c); }\n' +
    '    else if(u_palMethod<4.5){ p=nearestPal(clamp(c+vec3(dth==0.0?(bayer(gl_FragCoord.xy,u_ditherKind)-0.5)*0.35:dth*0.35),0.0,1.0)); }\n' +
    '    else { vec3 avg=vec3(0.0); for(int i=0;i<32;i++){ if(float(i)>=u_palN) break; avg+=u_pal[i]; } avg/=max(1.0,u_palN); p=clamp(L*avg/max(0.15,dot(avg,vec3(0.299,0.587,0.114))),0.0,1.0); }\n' +
    '    c=mix(c,clamp(p,0.0,1.0),u_palAmt);\n' +
    '  } else if(u_ditherAmt>0.0){ c=floor(c*4.0+0.5+dth*1.0)/4.0; }\n' +
    '  O=vec4(clamp(c,0.0,1.0),1.0);\n' +
    '}\n';

  var finish = null, finProg = null, finTex = null, finW = 0, finH = 0, finFailed = false, finLoc = {};
  function finProgram() {
    if (finProg || finFailed) return finProg;
    var vs = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(vs, VS); gl.compileShader(vs);
    var fs = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(fs, FS_FINISH); gl.compileShader(fs);
    var p = gl.createProgram();
    gl.attachShader(p, vs); gl.attachShader(p, fs); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.error('CUTR finishing pass failed to build:', gl.getShaderInfoLog(fs) || gl.getProgramInfoLog(p));
      finFailed = true;
      return null;
    }
    finProg = p;
    return p;
  }
  function fu(name) { if (!(name in finLoc)) finLoc[name] = gl.getUniformLocation(finProg, name); return finLoc[name]; }
  function finishPass() {
    if (!finish || ctxLost) return;
    var p = finProgram();
    if (!p) return;
    var w = canvas.width, h = canvas.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0);
    if (!finTex || finW !== w || finH !== h) {
      if (finTex) gl.deleteTexture(finTex);
      finTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, finTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, w, h, 0, gl.RGB, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      finW = w; finH = h;
    } else gl.bindTexture(gl.TEXTURE_2D, finTex);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, w, h);
    var blend = gl.isEnabled(gl.BLEND);
    if (blend) gl.disable(gl.BLEND);
    gl.viewport(0, 0, w, h);
    gl.useProgram(p);
    var f = finish;
    gl.uniform2f(fu('u_res'), w, h);
    gl.uniform1i(fu('u_src'), 0);
    gl.uniform1f(fu('u_exposure'), f.exposure); gl.uniform3f(fu('u_gain'), f.gain[0], f.gain[1], f.gain[2]);
    gl.uniform1f(fu('u_black'), f.black); gl.uniform1f(fu('u_white'), f.white);
    gl.uniform1f(fu('u_contrast'), f.contrast); gl.uniform1f(fu('u_bright'), f.bright); gl.uniform1f(fu('u_gamma'), f.gamma);
    gl.uniform1f(fu('u_sat'), f.sat); gl.uniform1f(fu('u_vib'), f.vib); gl.uniform1f(fu('u_hue'), f.hue);
    gl.uniform1f(fu('u_swap'), f.swap); gl.uniform1f(fu('u_swapAmt'), f.swapAmt);
    gl.uniform1f(fu('u_iso'), f.iso); gl.uniform1f(fu('u_isoAmt'), f.isoAmt);
    gl.uniform1f(fu('u_falseCol'), f.falseCol); gl.uniform1f(fu('u_thresh'), f.thresh); gl.uniform3f(fu('u_spot'), f.spot[0], f.spot[1], f.spot[2]);
    gl.uniform1f(fu('u_gradMap'), f.gradMap);
    gl.uniform1f(fu('u_palMethod'), f.palMethod); gl.uniform1f(fu('u_palAmt'), f.palAmt); gl.uniform1f(fu('u_palSmooth'), f.palSmooth);
    gl.uniform1f(fu('u_ditherKind'), f.ditherKind); gl.uniform1f(fu('u_ditherAmt'), f.ditherAmt);
    gl.uniform1f(fu('u_palN'), f.palN);
    var pal = new Float32Array(96);
    for (var i = 0; i < Math.min(96, f.pal.length); i++) pal[i] = f.pal[i];
    gl.uniform3fv(fu('u_pal[0]'), pal);
    draw();
    if (blend) gl.enable(gl.BLEND);
  }

  var api = {
    apiVersion: API_VERSION,
    mode: MODE,
    version: typeof BENDR_VERSION !== 'undefined' ? BENDR_VERSION : 'unknown',
    contract: contract,

    /** Everything CUTR needs to know about this build of BENDR. */
    describe: function () {
      return {
        version: api.version,
        apiVersion: API_VERSION,
        channels: CHANNELS.slice(),
        params: PLIST.map(function (p) { return { id: p.id, name: p.name, sec: p.sec, min: p.min, max: p.max, def: p.def, master: !!p.master }; }),
        sections: SECTIONS.map(function (s) { return { id: s.id, name: s.name }; }),
        patterns: selOptions('selPat'),
        genShapes: GEN_SHAPES.slice(), genWaves: GEN_WAVES.slice(), genCols: GEN_COLS.slice(),
        mixModes: MIXMODES.slice(), mixBlends: MIXBLENDS.slice(), mixKeys: MIXKEYS.slice(),
        fonts: Object.keys(FONTS),
        presets: PRESETS.map(function (p) { return p[0]; }),
        bends: Object.keys(BENDS),
        maxTexture: typeof MAX_TEX !== 'undefined' ? MAX_TEX : 4096,
      };
    },

    /** A BENDR preset as data: its flat parameter map, its routes and its switches. */
    preset: function (name) {
      for (var i = 0; i < PRESETS.length; i++) {
        var p = PRESETS[i];
        if (p[0] === name) return { name: p[0], bases: clone(p[1] || {}), routes: clone(p[2] || []), toggles: clone(p[3] || {}) };
      }
      return null;
    },

    /** Processing raster. Returns the actual size (BENDR rounds to even pixels). */
    setRaster: function (height, aspect) {
      if (!setProcRes(height, aspect)) return null;
      canvas.width = procW; canvas.height = procH;
      return { w: procW, h: procH };
    },
    raster: function () { return { w: procW, h: procH }; },
    canvas: function () { return canvas; },

    /** Back to a known state: every parameter at its default, no routes, nothing held. */
    resetAll: function () {
      if (typeof cancelGlide === 'function') cancelGlide();
      resetGlobals();
      for (var i = 0; i < CHANNELS.length; i++) {
        var ch = CHANNELS[i];
        for (var j = 0; j < CLIST.length; j++) chanBase[ch][CLIST[j].id] = CLIST[j].def;
        stillHeld[ch] = false;
      }
      for (var m = 0; m < MLIST.length; m++) mBase[MLIST[m].id] = MLIST[m].def;
      routes = [];
      morphA = null; morphB = null;
      for (var b in bendHeld) { bendHeld[b] = false; bendMix[b] = 0; }
      flushAllState();
      bumpParams();
    },

    setSource: setSource,

    /**
     * Set a channel's whole parameter state: every per-channel parameter not in `params`
     * goes to its default. Values are clamped to BENDR's ranges.
     */
    setChannelParams: function (ch, params) {
      for (var j = 0; j < CLIST.length; j++) {
        var p = CLIST[j];
        chanBase[ch][p.id] = params && params[p.id] !== undefined ? clampParam(p, params[p.id]) : p.def;
      }
      bumpParams();
    },
    /** Change some parameters (channel ch, or the master section with ch = 'M'). */
    patchParams: function (ch, params) {
      for (var id in params) {
        var p = P[id];
        if (!p) continue;
        if (p.master) mBase[id] = clampParam(p, params[id]);
        else if (ch !== 'M') chanBase[ch][id] = clampParam(p, params[id]);
      }
      bumpParams();
    },
    /** Set the whole master section: master parameters not given go to their default. */
    setMasterParams: function (params) {
      for (var m = 0; m < MLIST.length; m++) {
        var p = MLIST[m];
        mBase[p.id] = params && params[p.id] !== undefined ? clampParam(p, params[p.id]) : p.def;
      }
      bumpParams();
    },
    setGlobals: function (g) {
      for (var k in g) if (GLOBALS[k]) GLOBALS[k](g[k]);
    },
    setRoutes: function (rs) {
      routes = (rs || []).map(function (r) { return { src: r.src, dst: r.dst, amt: +r.amt || 0, ch: r.ch || 'A', inv: !!r.inv, curve: r.curve | 0 }; });
    },
    /** Reset a channel's temporal state (feedback, frame ring, flow, sync model) and clock. */
    resetChannel: function (ch, clock) {
      flushChannel(ch);
      SRC[ch].patClock = clock || 0;
    },
    flushAll: function () { flushAllState(); },
    setClock: function (ch, t) { SRC[ch].patClock = t; },

    /** Audio analysis for this frame, 0..1.5 like BENDR's own band followers. */
    setAudio: function (a) {
      audioBands.bass = +a.bass || 0; audioBands.mid = +a.mid || 0; audioBands.high = +a.high || 0;
    },
    setTempo: function (b, phase) {
      bpm = Math.max(20, Math.min(300, +b || 120));
      beatPhase = Math.max(0, Math.min(0.999999, +phase || 0));
    },
    /** Hold bend pads on one channel (the others are released). */
    setBends: function (held, ch) {
      activeChan = ch || 'A';
      for (var b in bendHeld) bendHeld[b] = !!(held && held[b]);
    },
    setStill: function (ch, on) { stillHeld[ch] = !!on; },

    /** Bring a video channel to `t` seconds and wait until the frame is there. */
    seekVideo: function (ch, t) {
      var v = SRC[ch].video;
      return new Promise(function (res) {
        var d = v.duration;
        var to = d && isFinite(d) ? Math.max(0, Math.min(t, d - 0.001)) : Math.max(0, t);
        if (Math.abs(v.currentTime - to) < 1e-4 && v.readyState >= 2) return res(true);
        var done = false;
        var fin = function (ok) { if (done) return; done = true; clearTimeout(timer); v.removeEventListener('seeked', on); res(ok); };
        var on = function () { fin(true); };
        var timer = setTimeout(function () { fin(false); }, 8000);
        v.addEventListener('seeked', on);
        try { v.currentTime = to; } catch (e) { fin(false); }
        // a seek to where the video already is (held on its last frame, past a short clip's end)
        // starts nothing, so no 'seeked' comes: the frame there is the one to show
        if (!done && !v.seeking) fin(v.readyState >= 2);
      });
    },
    /** Realtime: keep a video channel playing near `t` (seeks only when it has drifted). */
    driveVideo: function (ch, t, rate, playing) {
      var S = SRC[ch], v = S.video;
      if (S.mode !== 'file' || S.still || v.readyState < 1) return;
      var d = v.duration;
      var to = d && isFinite(d) ? Math.max(0, Math.min(t, d - 0.05)) : t;
      var r = Math.max(0.0625, Math.min(16, Math.abs(rate) || 1));
      if (!playing || rate <= 0) {
        if (!v.paused) v.pause();
        if (Math.abs(v.currentTime - to) > 1 / 50 && !v.seeking) v.currentTime = to;
        return;
      }
      if (v.playbackRate !== r) v.playbackRate = r;
      if (Math.abs(v.currentTime - to) > 0.2 && !v.seeking) v.currentTime = to;
      if (v.paused) v.play().catch(function () {});
    },
    pauseVideos: function () {
      for (var c = 0; c < CHANNELS.length; c++) { try { SRC[CHANNELS[c]].video.pause(); } catch (e) {} }
    },
    videoState: function (ch) {
      var v = SRC[ch].video;
      return { readyState: v.readyState, time: v.currentTime, duration: v.duration, paused: v.paused, w: v.videoWidth, h: v.videoHeight };
    },

    seed: seed,
    unseed: unseed,

    /** Render one frame at engine time `now` after `dt` seconds. */
    /**
     * Render one frame. `frame` (optional) sets BENDR's frame counter first: its shaders' per-frame
     * noise (u_frame), the interlace field parity and the frame-hold effect all read it, so the
     * same frame number gives the same picture however many frames were rendered before.
     */
    render: function (now, dt, frame) {
      if (ctxLost) return false;
      if (typeof frame === 'number' && isFinite(frame)) frameNo = Math.max(0, Math.floor(frame));
      renderFrame(now, dt);
      finishPass();
      return true;
    },
    /** Colour Lab's finishing pass: uniforms, or null for none. */
    setFinish: function (f) { finish = f || null; },
    /** The performance take loaded with the last patch (BENDR's own recorder data). */
    perfInfo: function () {
      var keys = {};
      for (var i = 0; i < perfRec.data.length; i++) for (var k in perfRec.data[i].v) keys[k] = 1;
      return { frames: perfRec.data.length, len: perfRec.len, keys: Object.keys(keys).length };
    },
    /** Every control as BENDR's performance recorder samples it (its perfFlat). */
    perfFlat: function () { return perfFlat(); },
    stats: function () { return { frameNo: frameNo, w: procW, h: procH, ctxLost: !!ctxLost }; },

    /** The whole rig as a BENDR patch file object ({app:"bendr", v:5, ...}). */
    capturePatch: function () {
      var st = captureState();
      return Object.assign({ app: 'bendr', v: 5 }, clone(st));
    },
    /** Load a BENDR patch file object exactly as BENDR's own LOAD does (minus the undo step). */
    applyPatch: function (st) {
      restoreState(clone(st));
      bumpParams();
    },
    /** Channel and master bases as plain maps (what a patch holds for the parameters). */
    bases: function () {
      var out = { chan: {}, master: {} };
      for (var i = 0; i < CHANNELS.length; i++) out.chan[CHANNELS[i]] = Object.assign({}, chanBase[CHANNELS[i]]);
      out.master = Object.assign({}, mBase);
      return out;
    },
  };

  var missing = contract();
  api.ready = missing.length === 0;
  api.missing = missing;

  if (MODE === 'engine') {
    // BENDR has finished starting. Its interval timers only refresh its own panel, which
    // nobody sees here, so they stop; CUTR drives every frame from now on.
    (window.__cutrIntervals || []).forEach(function (id) { clearInterval(id); });
    if (window.__cutrRealSetInterval) window.setInterval = window.__cutrRealSetInterval;
    offline = true; // BENDR's own loop and canvas sizing stand down
    document.documentElement.style.background = '#000';
  }
  window.__cutr = api;
  try { window.dispatchEvent(new Event('cutr-bridge-ready')); } catch (e) {}
})();
