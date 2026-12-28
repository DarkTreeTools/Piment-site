import { database } from '../../data/ephemeris.js'
import { rad } from '../geo.js'
import { sin, cos, V, T } from './math.js'
import { state } from '../state.js'
import { clearAirGLSL } from './atmosphere.js'

function sunAngles(d, p) {
  let day = (+d - Date.UTC(2020, 0, 1)) / 86400000,
    i = Math.floor(day),
    t = day - i,
    D = +d / 86400000 - 10957.5
  let ra, dec, source
  if (i >= 0 && i + 1 < database.length) {
    let [a, b] = database[i],
      [c, e] = database[i + 1]
    ra = a + (((c - a + 540) % 360) - 180) * t
    dec = (b + (e - b) * t) * rad
    source = 'NASA/JPL Horizons'
  } else {
    let m = (357.529 + 0.98560028 * D) * rad,
      L = (280.459 + 0.98564736 * D + 1.915 * sin(m) + 0.02 * sin(2 * m)) * rad,
      eps = (23.439 - 0.00000036 * D) * rad
    ra = Math.atan2(cos(eps) * sin(L), cos(L)) / rad
    dec = Math.asin(sin(eps) * sin(L))
    source = 'Estimation hors base'
  }
  let hour = (280.46061837 + 360.98564736629 * D - ra) * rad + p.lon
  let east = -cos(dec) * sin(hour),
    north = sin(dec) * cos(p.lat) - cos(dec) * cos(hour) * sin(p.lat),
    up = sin(dec) * sin(p.lat) + cos(dec) * cos(hour) * cos(p.lat)
  return {
    east,
    north,
    up,
    az: (Math.atan2(east, north) / rad + 360) % 360,
    alt: Math.asin(up) / rad,
    source,
  }
}

function createDome() {
  const uniforms = {
    solarDir: (state.S.userData.airSun ??= { value: new V(0, 1, 0) }),
    charcoal: { value: new T.Color() },
  }
  const material = new T.ShaderMaterial({
    uniforms,
    side: T.BackSide,
    depthWrite: false,
    vertexShader: `
 varying vec3 skyDir;
 void main(){
 skyDir=position;
 vec4 p=projectionMatrix*vec4(mat3(viewMatrix)*position,1.);
 gl_Position=p.xyww;
 }`,
    fragmentShader: `
 ${clearAirGLSL()}
 uniform vec3 solarDir,charcoal;
 varying vec3 skyDir;
 void main(){
 vec3 d=normalize(skyDir);
 float s=solarDir.y,day=smoothstep(-.095,.16,s);
 vec3 sky=clearAir(d,solarDir,1.);
 sky*=vec3(1.)+vec3(-.045,.085,.19)*day*smoothstep(.015,.52,d.y);
  vec3 light=exp(-vec3(.052,.121,.286)/sqrt(max(s,0.)*max(s,0.)+.004));
 float chord=length(d-solarDir);
 float above=smoothstep(-.00025,.00025,d.y)*smoothstep(-.005,0.,s);
 float halo=.35/(1.+180.*chord*chord)+2.2/(1.+12500.*chord*chord);
 float aa=max(.00015,fwidth(chord));
 float disc=1.-smoothstep(.00465-aa,.00465+aa,chord);

 sky+=above*(light*halo+disc*vec3(1.6,1.15,.63));
 vec3 base=charcoal*(.55+.45*day)*(.78+.22*(1.+min(0.,d.y)));
 gl_FragColor=vec4(mix(base,sky,smoothstep(-.89,.025,d.y)),1.);
 #include <colorspace_fragment>
 }`,
  })
  const dome = new T.Mesh(new T.SphereGeometry(1, 40, 24), material)
  dome.frustumCulled = false
  dome.renderOrder = 999
  dome.name = 'Ciel'
  state.S.add(dome)
  return uniforms
}

export { createDome, sunAngles }
