import { naturalProfiles, buildTown, propNoise } from './town.js'
import { T, tau, V } from '../engine/math.js'
import { replaceShader } from '../shaders.js'
import { fastTerrain, lightMode } from '../engine/context.js'
import { varyFinish } from '../engine/atmosphere.js'
import { vegetation as PIMENT_PROPS } from '../config.js'
function naturalType(tags) {
  const key = tags.natural || tags.subclass || tags.landuse || tags.class
  if (key === 'wood' || key === 'forest') {
    return { broadleaved: 14, needleleaved: 15, mixed: 16 }[tags.leaf_type] || 16
  }
  const type = tags.wetland || key
  return (
    {
      grassland: 2,
      grass: 2,
      scrub: 3,
      heath: 3,
      wetland: 7,
      bog: 5,
      fen: 5,
      peatland: 5,
      swamp: 6,
      marsh: 7,
      reedbed: 7,
      saltmarsh: 7,
      tidalflat: 8,
      mud: 8,
      beach: 9,
      sand: 9,
      bare_rock: 10,
      rock: 10,
      cliff: 4,
      scree: 10,
      shingle: 10,
      fell: 12,
      tundra: 12,
      lichen: 12,
      glacier: 13,
      snow: 13,
      ice: 13,
    }[type] || 0
  )
}
// Water stays transparent. The extra palette entries are only used for ground shading.
function makeHabitatBlend(mask, width, height, landColors) {
  const started = performance.now()
  const terrain = mask.slice()
  const extraColors = new Map()
  if (landColors) {
    for (let i = 0; i < terrain.length; i++) {
      if (terrain[i] || !landColors[i]) continue
      const color = landColors[i]
      if (!extraColors.has(color)) extraColors.set(color, naturalProfiles.length + extraColors.size)
      terrain[i] = extraColors.get(color)
    }
  }
  const marked = terrain.slice()
  const colors = new Uint8Array(mask.length * 4)
  const weights = new Uint8Array(mask.length * 4)
  const palette = naturalProfiles.map(profile => profile && new T.Color(profile[2]))
  for (const [color, id] of extraColors) palette[id] = new T.Color(color)
  const channels = { 2: 0, 3: 0, 12: 0, 4: 1, 10: 1, 5: 2, 6: 2, 7: 2, 8: 2, 9: 3 }
  for (let i = 0; i < mask.length; i++) {
    const id = terrain[i]
    if (id < 2 || !palette[id]) continue
    const x = i % width,
      y = Math.floor(i / width)
    for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
      for (let col = Math.max(0, x - 1); col <= Math.min(width - 1, x + 1); col++) {
        const neighbor = terrain[row * width + col]
        if (neighbor > 1 && neighbor !== id) marked[i] = id + 128
      }
    }
    const offset = 4 * i
    const color = palette[id]
    colors[offset] = Math.round(color.r * 255)
    colors[offset + 1] = Math.round(color.g * 255)
    colors[offset + 2] = Math.round(color.b * 255)
    colors[offset + 3] = 255
    if (channels[id] != null) weights[offset + channels[id]] = 255
  }
  function filtered(data) {
    const map = new T.DataTexture(data, width, height, T.RGBAFormat)
    map.magFilter = map.minFilter = T.LinearFilter
    map.needsUpdate = true
    return map
  }
  const base = filtered(colors),
    patterns = filtered(weights)
  return {
    marked,
    base,
    patterns,
    ms: performance.now() - started,
    bytes: colors.byteLength + weights.byteLength,
  }
}
function naturalMaterial(material, mask, width, height, spanX, spanZ, landColors) {
  const blend = makeHabitatBlend(mask, width, height, landColors)
  material.userData.blendStats = { bytes: blend.bytes, ms: blend.ms }
  const texture = new T.DataTexture(blend.marked, width, height, T.RedFormat)
  texture.needsUpdate = true
  material.userData.mask = texture
  const previous = material.onBeforeCompile
  material.onBeforeCompile = function (shader, renderer) {
    previous.call(this, shader, renderer)
    if (!shader.vertexShader.includes('varying vec3 groundPos;')) {
      shader.vertexShader =
        'varying vec3 groundPos;\n' +
        replaceShader(
          shader.vertexShader,
          '#include <begin_vertex>',
          '#include <begin_vertex>\ngroundPos=position*.045;',
        )
      shader.fragmentShader = 'varying vec3 groundPos;\n' + shader.fragmentShader
    }
    shader.uniforms.fastTerrain = fastTerrain
    shader.uniforms.habitatColors = { value: blend.base }
    shader.uniforms.habitatPatterns = { value: blend.patterns }
    shader.uniforms.naturalGrid = { value: new T.Vector2(width, height) }
    shader.uniforms.naturalMask = { value: texture }
    shader.uniforms.naturalSpan = { value: new T.Vector2(spanX, spanZ) }
    shader.fragmentShader =
      'uniform bool fastTerrain;uniform sampler2D habitatColors,habitatPatterns;uniform vec2 naturalGrid;uniform sampler2D naturalMask;uniform vec2 naturalSpan;\n' +
      replaceShader(
        shader.fragmentShader,
        '#include <color_fragment>',
        `#include <color_fragment>
      vec2 habitatUV=groundPos.xz/naturalSpan+.5;
      float habitatId=floor(texture2D(naturalMask,habitatUV).r*255.+.5);
      bool boundary=habitatId>127.;
      if(boundary)habitatId-=128.;
      // Shared with farm and city overlays after the detail branch.
      float edgeNoise=0.;
      vec2 edgeShift=vec2(0.);
      if(fastTerrain){
        vec4 soilBase=texture2D(habitatColors,habitatUV);
        if(boundary && habitatId>1.5 && soilBase.a>.001)diffuseColor.rgb=soilBase.rgb/soilBase.a;
      }else{
      vec2 terrainUV=groundPos.xz*13.;
      float scaleFade=1.-smoothstep(.3,1.5,length(fwidth(terrainUV)));
      // World-space noise gives the transition a broken edge without moving the geometry.
      vec2 edgeCoord=groundPos.xz*83.;
      float detailFade=1.-smoothstep(.32,1.3,length(fwidth(edgeCoord)));
      edgeNoise=grit(edgeCoord)*detailFade;
      edgeShift=vec2(edgeNoise,grit(edgeCoord.yx+19.)*detailFade)*.24/naturalGrid;
      if(boundary||(habitatId>.5&&habitatId<16.5)){
        vec2 grid=floor(terrainUV);
        float seed=fract(sin(dot(grid,vec2(12.9898,78.233)))*43758.5453);
        vec2 local=fract(terrainUV)-.5;
        float soilPattern=sin(terrainUV.x*.77+sin(terrainUV.y*.84))*cos(terrainUV.y*.62+sin(terrainUV.x*.53));
        float ripple=sin(terrainUV.y*6.+2.*sin(terrainUV.x*1.7)+soilPattern);
        float highlight=smoothstep(.45,.49,abs(local.x+local.y*.28));
        vec3 tint;
        if(boundary){
        vec2 cell=(habitatUV+edgeShift)*naturalGrid;
        // Flat centers preserve small patches. Keep the transition fixed in world space.
        vec2 blendUV=(floor(cell-.5)+.5+smoothstep(vec2(.21),vec2(.79),fract(cell-.5)))/naturalGrid;
        vec4 base=texture2D(habitatColors,blendUV);
        vec4 weights=texture2D(habitatPatterns,blendUV)/max(base.a,.001);
        tint=vec3(.15,.12,.055)*soilPattern+vec3(.08*(seed-.5));
        if(habitatId>1.5 && base.a>.001){
          diffuseColor.rgb=base.rgb/base.a;
          tint*=max(0.,1.-dot(weights,vec4(1.)));
          if(weights.x>0.){
            float blades=smoothstep(.7,.98,sin(local.x*24.+local.y*6.+seed*8.))*(1.-smoothstep(.03,.36,length(local)));
            tint+=weights.x*(vec3(.15,.1,.025)*soilPattern+vec3(.19,.19,.07)*blades);
          }
          if(weights.y>0.){
            float strata=sin(groundPos.y*84.+terrainUV.x*1.9+soilPattern);
            tint+=weights.y*vec3(.13*strata-.15*highlight+.1*(seed-.5));
          }
          if(weights.z>0.){
            float pool=smoothstep(.36,.7,soilPattern+.14*ripple);
            tint+=weights.z*(vec3(-.26,.03,.24)*pool+vec3(.09*ripple+.05*seed));
          }
          tint+=weights.w*vec3(.09*ripple+.08*soilPattern+.09*smoothstep(.87,1.,ripple));
        }
        }else{
        tint=vec3(.1,.09,.04)*soilPattern;
        if(habitatId==2.||habitatId==3.||habitatId==12.){
          float blades=smoothstep(.7,.98,sin(local.x*24.+local.y*6.+seed*8.))*(1.-smoothstep(.03,.36,length(local)));
          tint=vec3(.15,.1,.025)*soilPattern+vec3(.19,.19,.07)*blades;
        }else if(habitatId==4.||habitatId==10.){
          float strata=sin(groundPos.y*84.+terrainUV.x*1.9+soilPattern);
          tint=vec3(.13*strata-.15*highlight+.1*(seed-.5));
        }else if(habitatId>=5.&&habitatId<=8.){
          float pool=smoothstep(.36,.7,soilPattern+.14*ripple);
          tint=vec3(-.26,.03,.24)*pool+vec3(.09*ripple+.05*seed);
        }else if(habitatId==9.||habitatId==1.){
          tint=vec3(.09*ripple+.08*soilPattern+.09*smoothstep(.87,1.,ripple));
        }else if(habitatId==13.){
          tint=vec3(.045,.035,.02)*soilPattern;
        }else{
          tint=vec3(.15,.12,.055)*soilPattern+vec3(.08*(seed-.5));
        }
        }
        diffuseColor.rgb*=1.+tint*scaleFade;
      }
      }`,
      )
  }
  material.addEventListener('dispose', () => {
    texture.dispose()
    blend.base.dispose()
    blend.patterns.dispose()
  })
}

function miniModel(name) {
  const [type, variant] = name.split('~')
  name = type
  const pos = [],
    rgb = []
  function part(g, c, x, y, z, rx = 0, ry = 0, rz = 0) {
    g.rotateX(rx)
    g.rotateY(ry)
    g.rotateZ(rz)
    g.translate(x, y, z)
    let a = g.attributes.position,
      col = new T.Color(c)
    for (let i = 0; i < (g.index?.count || a.count); i++) {
      let k = g.index ? g.index.getX(i) : i
      pos.push(a.getX(k), a.getY(k), a.getZ(k))
      rgb.push(col.r, col.g, col.b)
    }
    g.dispose()
  }
  const box = (c, x, y, z, w, h, d, r = 0) => part(new T.BoxGeometry(w, h, d), c, x, y, z, 0, 0, r)
  const rock = (c, x, y, z, w, h, d) =>
    part(new T.IcosahedronGeometry(1, 0).scale(w, h, d), c, x, y, z, 0.23, 0.45)
  const cone = (c, x, y, z, r, h) => part(new T.ConeGeometry(r, h, 6), c, x, y, z)
  const trunk = (h, c = 0x795035) => part(new T.CylinderGeometry(0.29, 0.46, h + 1, 5), c, 0, h / 2 - 0.5, 0)
  const pine = (a, b, h, w) => {
    trunk(3)
    cone(a, 0, h * 0.42, 0, w, h * 0.58)
    cone(b, 0, h * 0.7, 0, w * 0.77, h * 0.64)
  }
  if (!buildTown(name, Number(variant) || 0, box, part, cone))
    switch (name) {
      case 'Clocher':
      case 'Mairie': {
        let church = name === 'Clocher'
        box(0xffedcb, 0, 1.3, 0, 4.9, 3.9, 3.45)
        let roof = church ? 0x36766e : 0x425571
        part(new T.CylinderGeometry(0, 1, 1.9, 4).rotateY(Math.PI / 4).scale(4.15, 1, 3), roof, 0, 4.15, 0)
        box(0xfff0d7, 0, 2.62, 1.3, 1.72, 6.55, 1.72)
        part(
          new T.ConeGeometry(1.52, church ? 3.3 : 1.6, 4).rotateY(Math.PI / 4),
          roof,
          0,
          church ? 7.48 : 6.65,
          1.3,
        )
        box(0x5b403a, 0, 1, 2.18, 0.88, 2, 0.1)
        box(0x345366, 0, 4.95, 2.18, 0.68, 0.87, 0.1)
        if (church) {
          box(0xffcf51, 0, 9.32, 1.3, 0.18, 1.04, 0.18)
          box(0xffcf51, 0, 9.46, 1.3, 0.76, 0.18, 0.18)
        }
        break
      }
      case 'Cottage':
      case 'Marinière':
      case 'Pavillon':
      case 'Bourg': {
        let village = name === 'Bourg',
          coast = name === 'Marinière',
          sub = name === 'Pavillon'
        let w = sub ? 5 : 4,
          h = village ? 3.65 : 2.75
        box(coast ? 0x94d6cf : sub ? 0xe5d3ac : 0xffedd1, 0, (h - 0.8) * 0.5, 0, w, h + 0.8, 3.45)
        let roof = coast ? 0x20647a : sub ? 0x586873 : village ? 0xbb4b32 : 0x963d2c
        part(
          new T.CylinderGeometry(0, 1, 1.7, 4).rotateY(Math.PI / 4).scale((w + 0.8) * 0.71, 1, 3),
          roof,
          0,
          h + 0.84,
          0,
        )
        box(0x634439, 0, 0.88, 1.76, 0.81, 1.78, 0.14)
        for (let a of [-1, 1]) box(0x427184, a * 1.26, 1.5, 1.76, 0.84, 0.87, 0.13)
        if (village) box(0x803629, 1.1, h + 0.98, -0.6, 0.51, 1.99, 0.61)
        break
      }
      case 'Boutique':
      case 'Duplex': {
        let shop = name === 'Boutique',
          h = shop ? 3.8 : 5.2
        box(shop ? 0xe9ae6a : 0xc77155, 0, h / 2 - 0.39, 0, 4.75, h + 0.78, 3.9)
        box(0x374d5e, 0, h, 0, 4.96, 0.45, 4.16)
        box(0x305064, 0, 1.05, 1.99, 3.93, 1.44, 0.15)
        if (shop) box(0xffead0, 0, 2.03, 2.21, 4.86, 0.29, 0.88)
        else box(0x3a5568, 0, 3.57, 1.99, 3.62, 0.88, 0.16)
        break
      }
      case 'Résidence':
      case 'Tour':
      case 'Sommet': {
        let top = name === 'Sommet',
          tower = name !== 'Résidence',
          h = top ? 13 : tower ? 9 : 6
        box(tower ? 0x447696 : 0xe4cba8, 0, h * 0.5 - 0.44, 0, 4.45, h + 0.88, 4.05)
        if (tower) for (let x of [-1.95, 1.95]) box(0xa8d1db, x, h * 0.5, 0, 0.47, h, 4.24)
        else for (let y of [2, 4]) box(0x557389, 0, y, 0, 4.55, 0.83, 4.14)
        box(0x365163, 0, h, 0, 4.7, 0.55, 4.31)
        box(0xaac3ca, 0, h + 0.42, 0, top ? 3 : 2, top ? 2.6 : 0.65, 2.35)
        if (top) box(0xfac75c, 0, h + 2.38, 0, 0.23, 2.1, 0.23)
        break
      }
      case 'Atelier':
      case 'Usine': {
        box(0xa5b5b6, 0, 1, 0, 6.9, 3.6, 4.45)
        box(0x566675, 0, 2.9, 0, 7.24, 0.56, 4.77)
        box(0xd78139, 0, 2.27, 2.3, 6.95, 0.5, 0.18)
        box(0x405a69, 1, 1, 2.29, 2.1, 1.95, 0.14)
        if (name === 'Usine') {
          part(new T.CylinderGeometry(0.43, 0.67, 7.4, 6), 0xb95539, -2, 3.42, -1)
          part(new T.CylinderGeometry(0.5, 0.52, 0.83, 6), 0xffefd4, -2, 5.93, -1)
        }
        break
      }
      case 'Phare':
        part(new T.CylinderGeometry(0.78, 1.56, 6.25, 7), 0xfff8dd, 0, 2.53, 0)
        part(new T.CylinderGeometry(1.08, 1.25, 1.39, 7), 0xe04534, 0, 3, 0)
        part(new T.CylinderGeometry(1.32, 1.32, 0.43, 7), 0x314959, 0, 5.63, 0)
        box(0xffca51, 0, 6.32, 0, 1.28, 1.28, 1.28)
        cone(0xce402b, 0, 7.38, 0, 1.42, 1.15)
        break

      case 'genévrier':
      case 'aulne': {
        const tall = name === 'aulne'
        for (let i = -1; i <= 1; i++) {
          if (tall) box(0x67462f, i, 1, 0, 0.22, 2.6, 0.22)
          rock(i ? 0x507a47 : 0x689052, i, tall ? 2.2 : 0.55, i * 0.43, 1.35, tall ? 1.8 : 0.82, 1.24)
        }
        break
      }
      case 'galets':
      case 'bloc':
      case 'lichen':
      case 'sphaigne': {
        const moss = name === 'lichen' || name === 'sphaigne'
        for (let i = 0; i < 7; i++) {
          const a = i * 2.4,
            r = Math.sqrt(i) * 0.8
          const c = moss ? (name === 'lichen' ? 0xc3c680 : 0xac7749) : 0x968b7b
          rock(
            i % 2 ? c : moss ? 0x879453 : 0xbab1a0,
            r * Math.cos(a),
            0.14,
            r * Math.sin(a),
            0.85,
            name === 'bloc' ? 1.35 : 0.49,
            0.75,
          )
        }
        break
      }
      case 'herbes':
      case 'oyat':
      case 'roseaux':
      case 'quenouille':
      case 'linaigrette': {
        const cattail = name === 'quenouille',
          cotton = name === 'linaigrette',
          reed = name === 'roseaux'
        const wet = cattail || reed
        const palette =
          name === 'oyat'
            ? [0xab9849, 0xd9c479, 0x988e48]
            : wet
              ? [0x467440, 0x819a39, 0x628639]
              : [0x679739, 0xacc74c, 0x86b443]
        // Three triangles per tapered leaf. The bend varies around each tuft.
        for (let i = 0; i < 16; i++) {
          const angle = i * 2.39996,
            dx = Math.cos(angle),
            dz = Math.sin(angle)
          const radius = 0.11 + 0.09 * (i % 5),
            reach = 0.42 + 0.19 * (i % 6)
          const height = (wet ? 2.65 : 1.48) * (0.57 + 0.43 * Math.sin(i * 3.73) ** 2)
          const width = wet ? 0.115 : 0.13
          function point(t, side, y) {
            return [dx * (radius + t) - dz * side, y, dz * (radius + t) + dx * side]
          }
          const a = point(0, -width, -0.12),
            b = point(0, width, -0.12)
          const c = point(reach * 0.34, -width * 0.61, height * 0.69),
            d = point(reach * 0.34, width * 0.61, height * 0.69)
          const tip = point(reach, 0, height)
          const blade = new T.BufferGeometry()
          blade.setAttribute(
            'position',
            new T.Float32BufferAttribute([...a, ...b, ...c, ...c, ...b, ...d, ...c, ...d, ...tip], 3),
          )
          part(blade, palette[i % 3], 0, 0, 0)
        }
        if (wet || cotton)
          for (let i = 0; i < 4; i++) {
            const x = (i - 1.5) * 0.52,
              z = Math.sin(i * 4) * 0.54,
              h = (wet ? 2.9 : 1.73) + 0.38 * Math.sin(i * 2)
            part(new T.CylinderGeometry(0.032, 0.051, h, 4, 1, true), 0x708444, x, h / 2, z)
            if (cattail) {
              part(new T.CylinderGeometry(0.108, 0.126, 0.76, 6), 0x74391d, x, h + 0.25, z)
              cone(0xb38951, x, h + 0.75, z, 0.029, 0.29)
            } else if (cotton) rock(0xfff7dc, x, h, z, 0.19, 0.23, 0.18)
            else cone(0xc9a764, x, h + 0.13, z, 0.145, 0.64)
          }
        break
      }

      case 'vague':
        for (let i = 0; i < 3; i++)
          rock(i === 1 ? 0xd2f6fa : 0x55b8c7, i * 0.57 - 0.6, 0.13, i - 1, 2.1, 0.22, 0.37)
        break
      case 'paroi':
        for (let i = 0; i < 4; i++)
          rock(i % 2 ? 0x8b8179 : 0xb2a396, 0, i * 0.48, 0.14 * i, 2.45 - i * 0.19, 0.75, 1.65)
        break
      case 'sapin':
        pine(0x174e43, 0x277456, 8.9, 2.55)
        cone(0x438d60, 0.13, 8, 0, 1.18, 3.45)
        break
      case 'epinette':
        pine(0x163e3f, 0x206054, 11, 2.05)
        cone(0x39856a, 0, 9, 0, 1.12, 4.9)
        break
      case 'pin':
        trunk(6)
        rock(0x326848, 0, 5, 0, 2.9, 1.8, 2.5)
        rock(0x579047, 0.45, 6.9, 0, 2.1, 1.8, 2)
        break
      case 'erable':
        trunk(4)
        rock(0x529332, -1, 4, 0, 2.4, 2.4, 2.5)
        rock(0x8bc33b, 1, 5, 0.3, 2.4, 2.7, 2.5)
        break
      case 'bouleau':
        trunk(5, 0xf7edcd)
        rock(0x85b343, -0.43, 5.3, 0, 1.88, 2.54, 1.67)
        rock(0xb7d967, 0.52, 7, 0.1, 1.46, 2.23, 1.48)
        break
      case 'chene':
        trunk(4)
        rock(0x448234, 0, 4.1, 0, 3.6, 2.4, 3.1)
        rock(0x72ab38, -0.65, 5.7, 0, 2.6, 1.9, 2.6)
        break
      case 'saule':
        trunk(3)
        rock(0x6fac56, 0, 3.7, 0, 3.2, 2.9, 3)
        break
      case 'buisson':
        rock(0x638834, -0.85, 0.65, 0, 1.55, 1.25, 1.6)
        rock(0x9bb541, 1, 0.9, 0, 1.7, 1.65, 1.5)
        break
      case 'roche':
      case 'neige':
        rock(0x777a79, 0, 0.4, 0, 2.6, 2.6, 2)
        rock(0xa9a699, 2, 0.2, 1, 1.6, 1.3, 1.3)
        if (name === 'neige') rock(0xf6ffff, 0, 1.8, 0, 2.1, 1.48, 1.65)
        break
      case 'foin':
        part(new T.CylinderGeometry(1.45, 1.45, 3, 8), 0xd28b33, 0, 1.1, 0, Math.PI / 2)
        for (let z of [-1.51, 1.51])
          part(new T.CylinderGeometry(1.19, 1.19, 0.06, 8), 0xffdf80, 0, 1.1, z, Math.PI / 2)
        break
      case 'fermette':
      case 'grange':
      case 'chalet':
      case 'maison': {
        let farm = name === 'grange',
          blue = name === 'chalet',
          w = farm ? 5.6 : 4,
          d = farm ? 6 : 3.8
        box(
          farm ? 0xc74531 : blue ? 0x83b2b9 : name === 'fermette' ? 0xfffceb : 0xffe4b6,
          0,
          1.05,
          0,
          w,
          3.4,
          d,
        )
        let roof = blue ? 0x23485c : farm ? 0x464353 : 0xdd5831
        part(
          new T.CylinderGeometry(0, 1, 2, 4)
            .rotateY(Math.PI / 4)
            .scale((w + 0.85) * 0.707, 1, (d + 0.85) * 0.707),
          roof,
          0,
          3.74,
          0,
        )
        box(farm ? 0xffedc2 : 0x654139, 0, 1, d / 2, farm ? 2.4 : 1, 2, 0.15)
        if (!farm) box(0x825345, 1, 3.7, -0.6, 0.65, 1.7, 0.65)
        break
      }
      case 'immeuble':
        box(0xe6ccaa, 0, 2.5, 0, 4.3, 6, 4)
        box(0x415f72, 0, 5.6, 0, 4.65, 0.55, 4.35)
        for (let y of [2, 4]) box(0x46728a, 0, y, 0, 4.42, 0.82, 4.12)
        break
      case 'silo':
        part(new T.CylinderGeometry(1.45, 1.5, 7, 8), 0xb6cbd0, 0, 2.8, 0)
        cone(0x597284, 0, 6.9, 0, 1.62, 1.5)
        for (let h of [2, 5]) part(new T.CylinderGeometry(1.53, 1.53, 0.22, 8), 0x748b98, 0, h, 0)
        break
      case 'benne':
      case 'pelle': {
        const gold = 0xffb11b,
          ink = 0x303844
        box(ink, 0, 0.82, 0, 5, 0.68, 2.5)
        for (let x of [-1.68, 1.68])
          for (let z of [-1.25, 1.25]) {
            part(new T.CylinderGeometry(0.83, 0.83, 0.68, 10), ink, x, 0.72, z, Math.PI / 2)
            part(new T.CylinderGeometry(0.38, 0.38, 0.71, 10), gold, x, 0.72, z, Math.PI / 2)
          }
        box(gold, 0, 1.46, 0, 5.4, 0.7, 2.86)
        let x = name === 'benne' ? 1.76 : -0.72
        box(0x315d70, x, 2.41, 0, 1.54, 1.26, 2.24)
        box(gold, x, 3.12, 0, 1.86, 0.27, 2.58)
        if (name === 'benne') {
          box(gold, -1, 1.96, 0, 3.98, 0.32, 3.48)
          for (let z of [-1.55, 1.55]) box(gold, -1, 2.48, z, 3.96, 1.12, 0.38)
          box(gold, -2.86, 2.49, 0, 0.36, 1.15, 3.3)
          rock(0xa29483, -0.93, 2.24, 0, 1.87, 1.06, 1.47)
        } else {
          box(gold, 1.63, 3.24, 0, 4.1, 0.64, 0.78, 1.04)
          box(gold, 3.48, 3.55, 0, 3.46, 0.55, 0.66, -1.06)
          box(ink, 4.14, 1.86, 0, 1.4, 1.14, 2.08, -0.36)
        }
        break
      }

      case 'tracteur':
        box(0x338346, 0, 0.96, 0, 1.7, 1.2, 3.6)
        box(0xb1deeb, 0, 2, -0.72, 1.45, 1.25, 1.55)
        box(0x43833f, 0, 2.75, -0.72, 1.9, 0.28, 1.95)
        for (let a of [-1, 1])
          for (let b of [-1, 1]) {
            let r = b < 0 ? 1 : 0.62
            part(new T.CylinderGeometry(r, r, 0.64, 7), 0x293038, a, r - 0.12, b * 1.1, 0, 0, Math.PI / 2)
            box(0xffc44b, 1.34 * a, r - 0.12, b * 1.1, 0.12, r * 0.84, r * 0.84)
          }
        break
      case 'vache':
      case 'mouton':
      case 'cheval': {
        let sheep = name === 'mouton',
          horse = name === 'cheval',
          c = horse ? 0xa3542f : 0xfff2d5,
          h = horse ? 1.67 : 1.15
        if (sheep) rock(c, 0, h, 0, 1.5, 1.12, 1.04)
        else box(c, 0, h, 0, 2.7, 1.25, 1.3)
        if (horse) {
          box(c, 1.16, 2.31, 0, 0.78, 1.6, 0.8, -0.32)
          box(0x483129, -1.43, 1.34, 0, 0.28, 1.65, 0.3)
        }
        if (name === 'vache') {
          box(0x313139, -0.63, h, 0, 0.91, 1.31, 1.36)
          box(0x313139, 0.56, h + 0.23, 0, 0.56, 0.86, 1.36)
        }
        box(0x443538, 1.62, horse ? 3 : 1.52, 0, 1.07, 0.91, 0.9)
        for (let x of [-0.88, 0.88])
          for (let z of [-0.43, 0.43]) box(horse ? 0x4e352e : 0x5b493f, x, h * 0.38, z, 0.29, h, 0.29)
        break
      }
      case 'peuplier':
        trunk(4)
        rock(0x639527, 0, 5.6, 0, 1.7, 5.4, 1.6)
        break
      case 'haie':
        rock(0x557f29, 0, 0.77, 0, 3.7, 1.85, 1.38)
        break
      case 'pommier':
        trunk(2)
        rock(0x629637, 0, 2.98, 0, 2.12, 2.17, 2.12)
        for (let a of [-1, 1]) rock(0xf75128, a, 3.35, 1.25, 0.45, 0.45, 0.45)
        break
      case 'vigne':
        box(0x89623d, 0, 0.8, 0, 0.36, 2, 0.38)
        rock(0x466f34, 0, 1.62, 0, 2.5, 1.1, 0.93)
        break
      case 'cloture':
        box(0x9d663c, -2.5, 0.79, 0, 0.38, 2.4, 0.38)
        for (let y of [0.56, 1.53]) box(0xf3da9e, 0, y, 0, 5.15, 0.27, 0.26)
        break
      case 'epouvantail':
        box(0x744926, 0, 1.5, 0, 0.27, 4, 0.25)
        box(0xd34a27, 0, 2.6, 0, 3.5, 0.65, 0.68)
        rock(0xf9c158, 0, 3.45, 0, 0.68, 0.69, 0.68)
        cone(0x94532d, 0, 4, 0, 1, 0.96)
        break
      case 'moulin':
        part(new T.CylinderGeometry(1.4, 2.3, 7, 7), 0xffebbd, 0, 2.9, 0)
        cone(0xc2492c, 0, 7, 0, 1.96, 2.2)
        for (let a of [0.62, 2.19]) box(0xfef4d7, 0, 5.1, 1.95, 9, 0.68, 0.27, a)
        rock(0x724338, 0, 5.1, 2.22, 0.62, 0.62, 0.62)
        break
      case 'fleurs':
        for (let a of [-1, 0, 1]) {
          cone(0x70a126, a, 0.39, a * 0.54, 0.46, 1.2)
          rock(a ? 0xffef94 : 0xfff8ed, a, 1, a * 0.54, 0.53, 0.35, 0.51)
        }
        break

      default:
        throw Error(name)
    }
  let g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.setAttribute(
    'color',
    new T.BufferAttribute(
      Uint8Array.from(rgb, v => Math.round(v * 255)),
      3,
      true,
    ),
  )
  g.computeVertexNormals()
  return g
}
function miniBatch(parent, items, scale, near = false) {
  let groups = new Map()
  for (let item of items) {
    if (!groups.has(item.name)) groups.set(item.name, [])
    groups.get(item.name).push(item)
  }
  for (let [name, rows] of groups) {
    // Partition once in world space. Both modes use the same buffers and positions.
    const small = /^(herbes|fleurs|lichen|sphaigne|oyat|linaigrette|roseaux|quenouille|vigne)$/.test(name)
    const tree =
      /^(sapin|epinette|pin|erable|bouleau|chene|saule|buisson|peuplier|pommier|genévrier|aulne)$/.test(name)
    let keep = rows.length
    if (rows.length > 12) {
      const fraction = small ? 0.09 : tree ? 0.3 : rows.length > 100 ? 0.62 : 1
      if (fraction < 1) {
        const selected = [],
          rest = []
        for (const item of rows) (propNoise(item.x, item.z, 91) < fraction ? selected : rest).push(item)
        keep = selected.length
        rows = selected.concat(rest)
      }
    }
    let m = new T.InstancedMesh(
      miniModel(name),
      new T.MeshStandardMaterial({
        vertexColors: true,
        flatShading: true,
        side: ['herbes', 'roseaux', 'quenouille', 'oyat', 'linaigrette'].includes(name)
          ? T.DoubleSide
          : T.FrontSide,
      }),
      rows.length,
    )
    m.name = 'Biome · ' + name
    m.userData.lightCount = keep
    m.count = lightMode ? keep : rows.length
    if (!near) varyFinish(m, m.material)
    rows.forEach(({ x, y, z, size = 1, yaw: fixed }, i) => {
      let plant =
        /^(sapin|epinette|pin|erable|bouleau|chene|saule|buisson|roseaux|herbes|peuplier|haie|pommier|vigne|fleurs|genévrier|aulne|sphaigne|lichen|linaigrette|oyat|quenouille)$/.test(
          name,
        )
      let k =
        (plant ? PIMENT_PROPS.vegetationScale : 1) *
        PIMENT_PROPS.scale *
        size *
        scale *
        (fixed != null ? 1 : 0.82 + 0.34 * propNoise(x, z, 2))
      let yaw =
        fixed != null
          ? fixed
          : ['maison', 'chalet', 'immeuble', 'grange'].includes(name)
            ? (Math.floor(propNoise(x, z, 4) * 4) * Math.PI) / 2
            : propNoise(x, z, 4) * tau
      m.setMatrixAt(
        i,
        new T.Matrix4()
          .makeRotationY(yaw)
          .scale(new V(k, name.includes('~') ? k * (0.91 + 0.19 * propNoise(x, z, 27)) : k, k))
          .setPosition(x, y, z),
      )
      m.setColorAt(i, new T.Color().setScalar(0.83 + 0.32 * propNoise(x, z, 3)))
    })
    m.castShadow = m.receiveShadow = near
    parent.add(m)
  }
}

export { naturalType, naturalMaterial, miniBatch, miniModel }
