/*
 * Ohmydesk 原生 scene 预览运行时（Two samples）
 *
 * 这是针对两份 Wallpaper Engine scene 样本做的 CEF/WebGL 近似运行时：
 * - 4K SCI-FI Black Hole: 全屏纹理 + 两张 waterflow mask + 轻量粒子
 * - 3D Earth Close Orbit: 球体 daymap + 云层 + 大气 fresnel + 银河背景
 *
 * 不依赖 Wallpaper Engine、不录制视频；纹理来自 .pkg 解包后的原生资源。
 * 对未知 scene 不假装成通用引擎：只认 blackhole / earth 两个 preset。
 */
(() => {
  'use strict';

  const VERSION = '0.5.10';
  // Wallpaper Engine 的 CEF 在部分机器上没有可用 GPU，WebGL 会落到软件
  // 光栅化；4K 全屏 + 60fps 的 scene 会直接吃满一两个 CPU 核。背景层
  // 本来就有模糊/透明度，不需要像素级原生分辨率，这里统一降采样并限帧。
  // 硬件 WebGL 保持较清晰的背景；检测到 SwiftShader/llvmpipe 等软件
  // 光栅化时进一步降到 720x405 + 12fps。scene 只是背景层，画面本来就有
  // 透明度/模糊，清晰度换 CPU 是值得的。
  const SCENE_QUALITY = {
    hardware: { maxWidth: 1440, maxHeight: 810, fps: 24 },
    software: { maxWidth: 720, maxHeight: 405, fps: 12 },
  };
  let THREE = null;

  function sceneSurface(container, renderer) {
    const cssW = Math.max(1, container.clientWidth || 1);
    const cssH = Math.max(1, container.clientHeight || 1);
    const quality = (renderer && renderer.__sceneQuality)
      || SCENE_QUALITY.hardware;
    const scale = Math.min(1, quality.maxWidth / cssW, quality.maxHeight / cssH);
    return {
      cssW,
      cssH,
      width: Math.max(1, Math.round(cssW * scale)),
      height: Math.max(1, Math.round(cssH * scale)),
    };
  }

  function detectSceneQuality(renderer) {
    let name = '';
    try {
      const gl = renderer.getContext();
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || '');
    } catch (_) { /* ignore */ }
    const software = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
    const hardware = /nvidia|geforce|radeon|\bamd\b|\bintel\b|apple|mali|adreno|powervr/i.test(name);
    // CEF 有时拿不到 unmasked renderer，名字为空或 "WebKit WebGL"。
    // 这种未知情况按软件渲染处理，优先保证 CPU，不让 4K 全屏 shader 失控。
    return hardware && !software ? SCENE_QUALITY.hardware : SCENE_QUALITY.software;
  }

  function ensureThree() {
    if (THREE) return THREE;
    if (!window.THREE) throw new Error('three.min.js 未加载');
    THREE = window.THREE;
    return THREE;
  }

  function makeRenderer(container, alpha = false) {
    const renderer = new THREE.WebGLRenderer({ alpha, antialias: false, powerPreference: 'default' });
    // 背景 scene 的 canvas 用 CSS 铺满容器；这里固定 1 倍像素比并另做
    // 分辨率上限，避免 devicePixelRatio=1.5/2 时把绘制面积再放大一倍。
    renderer.setPixelRatio(1);
    renderer.__sceneQuality = detectSceneQuality(renderer);
    const surface = sceneSurface(container, renderer);
    renderer.setSize(surface.width, surface.height, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.82;
    renderer.domElement.className = 'scene-canvas';
    container.appendChild(renderer.domElement);
    return renderer;
  }

  function loadTexture(loader, url, opts = {}) {
    return new Promise((resolve) => {
      loader.load(url, (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.encoding = THREE.sRGBEncoding;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        if (opts.repeat) {
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.ClampToEdgeWrapping;
        }
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        resolve(tex);
      }, undefined, () => resolve(null));
    });
  }

  // 场景自带的环境音是可选的：默认静音，避免一进桌面就出声。
  // 真实播放由设置里的开关或演示页按钮触发；CEF 拦截自动播放时
  // 下一次用户点击会再次尝试。
  function createSceneAudio(container, baseUrl, options = {}) {
    let audio = null;
    let enabled = Boolean(options.audio);
    let paused = false;
    let failed = false;
    function ensure() {
      if (audio || failed) return audio;
      try {
        audio = new Audio(`${baseUrl}ambient.mp3`);
        audio.loop = true;
        audio.preload = 'auto';
        audio.volume = Math.max(0, Math.min(1, Number(options.volume) || 0.6));
        audio.style.display = 'none';
        audio.setAttribute('data-scene-audio', '1');
        audio.addEventListener('error', () => { failed = true; });
        container.appendChild(audio);
      } catch (_) {
        failed = true;
      }
      return audio;
    }
    function sync() {
      const el = ensure();
      if (!el) return;
      if (enabled && !paused) el.play().catch(() => { /* 等待用户手势 */ });
      else el.pause();
    }
    if (enabled) sync();
    return {
      get enabled() { return enabled; },
      get element() { return audio; },
      setEnabled(value) {
        enabled = Boolean(value);
        sync();
      },
      setPaused(value) {
        paused = Boolean(value);
        sync();
      },
      dispose() {
        if (!audio) return;
        try { audio.pause(); } catch (_) { /* ignore */ }
        audio.removeAttribute('src');
        try { audio.load(); } catch (_) { /* ignore */ }
        audio.remove();
        audio = null;
      },
    };
  }

  function createBlackhole(container, options = {}) {
    ensureThree();
    const renderer = makeRenderer(container);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const loader = new THREE.TextureLoader();
    const baseUrl = options.baseUrl || './scene/blackhole/';
    const uniforms = {
      uImage: { value: null },
      uFlowA: { value: null },
      uFlowB: { value: null },
      uPhase: { value: null },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uImageResolution: { value: new THREE.Vector2(16, 9) },
      uTime: { value: 0 },
      uParallax: { value: new THREE.Vector2(0, 0) },
    };

    const material = new THREE.ShaderMaterial({
      uniforms,
      depthTest: false,
      depthWrite: false,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D uImage;
        uniform sampler2D uFlowA;
        uniform sampler2D uFlowB;
        uniform sampler2D uPhase;
        uniform vec2 uResolution;
        uniform vec2 uImageResolution;
        uniform float uTime;
        uniform vec2 uParallax;

        vec2 coverUv(vec2 uv) {
          float sa = uResolution.x / max(1.0, uResolution.y);
          float ia = uImageResolution.x / max(1.0, uImageResolution.y);
          if (sa > ia) uv.y = (uv.y - 0.5) * (ia / sa) + 0.5;
          else uv.x = (uv.x - 0.5) * (sa / ia) + 0.5;
          return uv;
        }

        vec2 flowAt(sampler2D m, vec2 uv) {
          return (texture2D(m, uv).rg - vec2(0.498)) * 2.0;
        }

        vec2 rotate2d(vec2 p, float a) {
          float c = cos(a);
          float s = sin(a);
          return mat2(c, -s, s, c) * p;
        }

        void main() {
          vec2 uv = coverUv(vUv + uParallax * 0.0018);
          vec2 rel = uv - 0.5;
          // 原 scene 的水流是沿 mask 方向缓慢推挤；这里额外加一个极慢的整体涡旋，
          // 让 CEF 里能明确看出黑洞在“转”，但不改变构图。
          float swirl = 0.055 * sin(uTime * 0.14) * smoothstep(0.65, 0.08, length(rel));
          uv = rotate2d(rel, swirl) + 0.5;
          vec4 base = texture2D(uImage, uv);

          float phase = texture2D(uPhase, vUv * vec2(1.0, 1.0)).r;
          vec2 f1 = flowAt(uFlowA, uv);
          vec2 f2 = flowAt(uFlowB, uv);
          // 对齐 pkg 里 effects/waterflow/effect.json 的两层参数：
          // 第一层 speed=0.1，第二层 speed=0.5；原 shader 的位移幅度是 flowMask*0.1。
          float flowAmount = clamp(length(f1) * 0.85 + length(f2) * 0.55, 0.0, 0.92);
          float speedA = 0.10;
          float speedB = 0.50;
          float c1 = fract(uTime * speedA);
          float c2 = fract(uTime * speedA + 0.5);
          float c3 = fract(uTime * speedB);
          float c4 = fract(uTime * speedB + 0.5);
          float blendA = 2.0 * abs(c1 - 0.5);
          float blendB = 2.0 * abs(c3 - 0.5);
          vec2 offA1 = f1 * 0.18 * vec2(c1 - 0.5, c1 - 0.5);
          vec2 offA2 = f1 * 0.18 * vec2(c2 - 0.5, c2 - 0.5);
          vec2 offB1 = f2 * 0.18 * vec2(c3 - 0.5, c3 - 0.5);
          vec2 offB2 = f2 * 0.18 * vec2(c4 - 0.5, c4 - 0.5);
          vec4 flowA = mix(texture2D(uImage, uv + offA1), texture2D(uImage, uv + offA2), blendA);
          vec4 flowB = mix(texture2D(uImage, uv + offB1), texture2D(uImage, uv + offB2), blendB);
          vec4 flow = mix(flowA, flowB, smoothstep(0.18, 0.82, phase));
          vec3 col = mix(base.rgb, flow.rgb, flowAmount);

          // 沿环带缓慢流动的亮度波，进一步避免“整张图钉死”的观感。
          float radius = length(rel);
          float ringMask = smoothstep(0.36, 0.24, radius) * smoothstep(0.10, 0.22, radius);
          float wave = 0.5 + 0.5 * sin(atan(rel.y, rel.x) * 5.0 - uTime * 0.55);
          col += base.rgb * ringMask * wave * 0.08;

          // 中心轻微呼吸，保持“活着”的观感，但不改变原图构图。
          float vignette = smoothstep(0.92, 0.18, length(vUv - 0.5));
          col *= 0.94 + 0.06 * vignette;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    quad.frustumCulled = false;
    scene.add(quad);

    // 轻量粒子：fog / explosion / shooting star 的近似。粒子处在 NDC 空间，
    // 不会盖过主体，只在黑洞边缘做出缓慢漂浮的尘埃。
    const count = 96;
    const positions = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const phases = new Float32Array(count);
    let seed = 7;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < count; i += 1) {
      const a = rand() * Math.PI * 2;
      const r = 0.16 + Math.pow(rand(), 0.7) * 0.56;
      positions[i * 3] = Math.cos(a) * r * 1.5;
      positions[i * 3 + 1] = Math.sin(a) * r;
      positions[i * 3 + 2] = 0;
      sizes[i] = 1.4 + rand() * 4.2;
      phases[i] = rand() * Math.PI * 2;
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    pGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    pGeo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    const pMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uTime: uniforms.uTime, uPixelRatio: { value: renderer.getPixelRatio() } },
      vertexShader: `
        attribute float aSize;
        attribute float aPhase;
        uniform float uTime;
        uniform float uPixelRatio;
        varying float vAlpha;
        void main() {
          vec3 p = position;
          p.x += sin(uTime * 0.04 + aPhase) * 0.025;
          p.y += cos(uTime * 0.035 + aPhase) * 0.020;
          gl_Position = vec4(p.xy, 0.0, 1.0);
          gl_PointSize = aSize * uPixelRatio * (1.2 + 0.4 * sin(uTime * 0.8 + aPhase));
          vAlpha = 0.18 + 0.34 * (0.5 + 0.5 * sin(uTime * 0.9 + aPhase));
        }
      `,
      fragmentShader: `
        varying float vAlpha;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float a = smoothstep(0.5, 0.0, length(d));
          gl_FragColor = vec4(1.0, 0.86, 0.72, a * vAlpha);
        }
      `,
    });
    const particles = new THREE.Points(pGeo, pMat);
    particles.frustumCulled = false;
    scene.add(particles);

    const sceneAudio = createSceneAudio(container, baseUrl, options);

    let disposed = false;
    let raf = 0;
    let paused = false;
    let lastFrame = 0;
    let started = 0;
    const clock = new THREE.Clock();
    const mouse = new THREE.Vector2();

    function resize() {
      const surface = sceneSurface(container, renderer);
      renderer.setSize(surface.width, surface.height, false);
      uniforms.uResolution.value.set(surface.width, surface.height);
      pMat.uniforms.uPixelRatio.value = renderer.getPixelRatio();
    }

    function tick(now = performance.now()) {
      if (disposed) return;
      raf = requestAnimationFrame(tick);
      if (paused || document.hidden) return;
      const fps = renderer.__sceneQuality?.fps || 24;
      if (now - lastFrame < 1000 / fps) return;
      lastFrame = now;
      const t = clock.getElapsedTime();
      uniforms.uTime.value = t;
      uniforms.uParallax.value.lerp(mouse, 0.04);
      particles.rotation.z = Math.sin(t * 0.012) * 0.01;
      renderer.render(scene, camera);
    }

    function onPointer(e) {
      const rect = container.getBoundingClientRect();
      mouse.set(((e.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2, ((e.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * -2);
    }

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    if (ro) ro.observe(container);
    window.addEventListener('resize', resize);
    container.addEventListener('pointermove', onPointer, { passive: true });
    resize();

    Promise.all([
      loadTexture(loader, `${baseUrl}bg.jpg`),
      loadTexture(loader, `${baseUrl}flow-a.jpg`),
      loadTexture(loader, `${baseUrl}flow-b.jpg`),
      loadTexture(loader, `${baseUrl}phase.png`),
    ]).then(([image, flowA, flowB, phase]) => {
      if (disposed) return;
      uniforms.uImage.value = image;
      uniforms.uFlowA.value = flowA || image;
      uniforms.uFlowB.value = flowB || image;
      uniforms.uPhase.value = phase;
      if (image?.image) uniforms.uImageResolution.value.set(image.image.width, image.image.height);
      started = performance.now();
      tick();
      options.onReady?.();
    });

    return {
      type: 'blackhole',
      setPaused(v) {
        paused = Boolean(v);
        sceneAudio.setPaused(paused);
      },
      setAudioEnabled(v) { sceneAudio.setEnabled(v); },
      get audioEnabled() { return sceneAudio.enabled; },
      resize,
      dispose() {
        disposed = true;
        cancelAnimationFrame(raf);
        sceneAudio.dispose();
        if (ro) ro.disconnect();
        window.removeEventListener('resize', resize);
        container.removeEventListener('pointermove', onPointer);
        renderer.dispose();
        material.dispose();
        pMat.dispose();
        pGeo.dispose();
        renderer.domElement.remove();
      },
    };
  }

  function createEarth(container, options = {}) {
    ensureThree();
    const renderer = makeRenderer(container);
    // 参考预览图：地球大部分处在夜侧，只有左侧弧线被阳光擦亮。
    renderer.toneMappingExposure = 0.76;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x000000);
    const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 1200);
    camera.position.set(0, 0, 0);
    camera.lookAt(0, 0, -1);

    const loader = new THREE.TextureLoader();
    const baseUrl = options.baseUrl || './scene/earth/';
    const earthGroup = new THREE.Group();
    scene.add(earthGroup);

    // 银河背景球：直接使用 8192x2048 的 equirect 纹理。
    const skyGeo = new THREE.SphereGeometry(480, 64, 32);
    const skyMat = new THREE.MeshBasicMaterial({ side: THREE.BackSide, depthWrite: false });
    const sky = new THREE.Mesh(skyGeo, skyMat);
    scene.add(sky);

    const R = 21;
    const earthGeo = new THREE.SphereGeometry(R, 128, 96);
    const earthMat = new THREE.MeshPhongMaterial({
      color: 0x93a8c1,
      emissive: new THREE.Color(0x02060e),
      emissiveIntensity: 0.55,
      shininess: 2,
      specular: new THREE.Color(0x0b1c32),
    });
    const earth = new THREE.Mesh(earthGeo, earthMat);
    earth.position.set(-8, -24, -52);
    earth.rotation.set(0.18, -1.1, 0.36);
    earthGroup.add(earth);

    const cloudGeo = new THREE.SphereGeometry(R * 1.012, 96, 64);
    const cloudMat = new THREE.MeshPhongMaterial({
      color: 0xdfe9f6,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
      blending: THREE.NormalBlending,
      shininess: 0,
    });
    const clouds = new THREE.Mesh(cloudGeo, cloudMat);
    clouds.position.copy(earth.position);
    clouds.rotation.copy(earth.rotation);
    earthGroup.add(clouds);

    const atmoGeo = new THREE.SphereGeometry(R * 1.035, 96, 64);
    const atmoMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      uniforms: {
        uColor: { value: new THREE.Color(0x4aa8ff) },
        uPower: { value: 3.2 },
        uStrength: { value: 1.25 },
      },
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vView;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vNormal = normalize(normalMatrix * normal);
          vView = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        varying vec3 vNormal;
        varying vec3 vView;
        uniform vec3 uColor;
        uniform float uPower;
        uniform float uStrength;
        void main() {
          float rim = pow(1.0 - max(dot(normalize(vNormal), normalize(vView)), 0.0), uPower);
          gl_FragColor = vec4(uColor, rim * uStrength);
        }
      `,
    });
    const atmosphere = new THREE.Mesh(atmoGeo, atmoMat);
    atmosphere.position.copy(earth.position);
    earthGroup.add(atmosphere);

    const sun = new THREE.DirectionalLight(0xdfe9ff, 0.62);
    sun.position.set(-52, 12, -18);
    scene.add(sun);
    // 背光只擦亮左侧弧线，模拟预览图里“亮边 + 大面积夜侧”的观感。
    const rimLight = new THREE.DirectionalLight(0x9cc7ff, 0.85);
    rimLight.position.set(-24, 5, -92);
    scene.add(rimLight);
    const fill = new THREE.DirectionalLight(0x2b5f9e, 0.05);
    fill.position.set(24, -8, -24);
    scene.add(fill);
    scene.add(new THREE.AmbientLight(0x04070e, 0.05));

    // 稀疏星点，补充背景纹理里的星点层次。
    const starCount = 900;
    const starPos = new Float32Array(starCount * 3);
    let seed = 13;
    const rand = () => { seed = (seed * 48271) % 2147483647; return (seed - 1) / 2147483646; };
    for (let i = 0; i < starCount; i += 1) {
      const z = -120 - rand() * 280;
      const a = rand() * Math.PI * 2;
      const r = 30 + rand() * 260;
      starPos[i * 3] = Math.cos(a) * r;
      starPos[i * 3 + 1] = Math.sin(a) * r * 0.65;
      starPos[i * 3 + 2] = z;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    const starMat = new THREE.PointsMaterial({ color: 0xbfd8ff, size: 0.4, sizeAttenuation: true, transparent: true, opacity: 0.46, depthWrite: false });
    const stars = new THREE.Points(starGeo, starMat);
    scene.add(stars);

    let disposed = false;
    let raf = 0;
    let paused = false;
    let lastFrame = 0;
    const clock = new THREE.Clock();
    const mouse = new THREE.Vector2();
    let targetX = 0;
    let targetY = 0;

    function resize() {
      const surface = sceneSurface(container, renderer);
      renderer.setSize(surface.width, surface.height, false);
      camera.aspect = surface.width / Math.max(1, surface.height);
      camera.updateProjectionMatrix();
    }

    function onPointer(e) {
      const rect = container.getBoundingClientRect();
      mouse.set(((e.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2, ((e.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * -2);
    }

    function tick(now = performance.now()) {
      if (disposed) return;
      raf = requestAnimationFrame(tick);
      if (paused || document.hidden) return;
      const fps = renderer.__sceneQuality?.fps || 24;
      if (now - lastFrame < 1000 / fps) return;
      lastFrame = now;
      const t = clock.getElapsedTime();
      targetX += (mouse.x * 0.025 - targetX) * 0.02;
      targetY += (mouse.y * 0.02 - targetY) * 0.02;
      earth.rotation.y = -1.1 + t * 0.018 + targetX;
      clouds.rotation.y = earth.rotation.y + t * 0.006 + 0.02;
      earthGroup.position.x = targetX * 0.6;
      earthGroup.position.y = targetY * 0.4;
      sky.rotation.x = -0.24;
      sky.rotation.y = -0.55 + t * 0.0012;
      stars.rotation.y = t * 0.0008;
      renderer.render(scene, camera);
    }

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    if (ro) ro.observe(container);
    window.addEventListener('resize', resize);
    container.addEventListener('pointermove', onPointer, { passive: true });
    resize();

    Promise.all([
      loadTexture(loader, `${baseUrl}daymap.jpg`),
      loadTexture(loader, `${baseUrl}clouds.jpg`),
      loadTexture(loader, `${baseUrl}universe.jpg`),
      loadTexture(loader, `${baseUrl}rim.jpg`),
    ]).then(([daymap, cloudsTex, universe, rim]) => {
      if (disposed) return;
      if (daymap) {
        daymap.wrapS = THREE.RepeatWrapping;
        daymap.wrapT = THREE.ClampToEdgeWrapping;
        earthMat.map = daymap;
        earthMat.needsUpdate = true;
      }
      if (cloudsTex) {
        cloudsTex.wrapS = THREE.RepeatWrapping;
        cloudsTex.wrapT = THREE.ClampToEdgeWrapping;
        cloudMat.alphaMap = cloudsTex;
        cloudMat.needsUpdate = true;
      }
      if (universe) {
        universe.wrapS = THREE.RepeatWrapping;
        universe.wrapT = THREE.ClampToEdgeWrapping;
        skyMat.map = universe;
        skyMat.needsUpdate = true;
      }
      tick();
      options.onReady?.();
    });

    return {
      type: 'earth',
      setPaused(v) { paused = Boolean(v); },
      setAudioEnabled() { /* 该样本没有独立音轨 */ },
      get audioEnabled() { return false; },
      resize,
      dispose() {
        disposed = true;
        cancelAnimationFrame(raf);
        if (ro) ro.disconnect();
        window.removeEventListener('resize', resize);
        container.removeEventListener('pointermove', onPointer);
        renderer.dispose();
        scene.traverse((o) => {
          if (o.geometry) o.geometry.dispose();
          if (o.material) {
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            mats.forEach((m) => { if (m.map) m.map.dispose(); if (m.alphaMap) m.alphaMap.dispose(); m.dispose(); });
          }
        });
        renderer.domElement.remove();
      },
    };
  }

  function create(container, sceneId, options = {}) {
    if (!container) throw new Error('scene container missing');
    if (sceneId === 'earth') return createEarth(container, options);
    if (sceneId === 'blackhole') return createBlackhole(container, options);
    throw new Error(`未知 scene: ${sceneId}`);
  }

  window.OhmydeskScene = { version: VERSION, create, presets: ['blackhole', 'earth'] };
})();
