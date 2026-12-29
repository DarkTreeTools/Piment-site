import { T } from './math.js'
const { smoothstep, lerp } = T.MathUtils

// L'azimut distingue l'aube du soir sans imposer d'heure civile.
export function daylight({ alt, east }) {
  const morning = smoothstep(east, -0.35, 0.35)
  const day = smoothstep(alt, -9, 6)
  const high = smoothstep(alt, 2, 34)
  const low = smoothstep(alt, -10, -1) * (1 - high)
  const blend = (evening, dawn) => new T.Color(evening).lerp(new T.Color(dawn), morning)
  const sky = new T.Color(0x253459).lerp(new T.Color(0x7ecaf4), day)
  const gold = blend(0xff9246, 0xffb3a3)
  const horizon = sky.clone().lerp(gold, low)
  const zenith = new T.Color(0x10182f).lerp(new T.Color(0x338cca), day).lerp(blend(0x714b92, 0x728fd5), low)
  return {
    backdrop: new T.Color(0x263247).lerp(new T.Color(0x9bbccc), day).lerp(blend(0xe1af8a, 0xdfc4bf), low),
    low,
    sky,
    gold,
    horizon,
    zenith,
    direct: gold.clone().lerp(new T.Color(0xfff7df), high),
    // Renforcer le soleil rasant sans changer l'orientation des ombres.
    intensity: smoothstep(alt, 0, 1.8) * lerp(8.5, 3.65, smoothstep(alt, 3, 48)),
    diffuse: new T.Color(0x748bd6).lerp(new T.Color(0x99caff), day).lerp(blend(0xb393ef, 0x94b4fa), low),
    bounce: new T.Color(0x414466).lerp(new T.Color(0xe5c793), day).lerp(gold, low * 0.76),
    ambient: 0.22 + 0.55 * day + 0.49 * low,
  }
}
