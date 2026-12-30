// État graphique partagé. Le navigateur fournit la fabrique de canvas au démarrage.
import { T } from './math.js'
export const sun = new T.DirectionalLight(0xfff7dd, 2)
sun.position.set(-6, 10, 4)
// Temporary visual comparison, shared by dynamic and terrain occlusion.
export const aoEnabled = { value: true }
export const waveTime = { value: 0 },
  waterWind = { value: new T.Vector2() },
  mapLights = []
export let reliefRatio = 1,
  createCanvas
export function configureCanvas(factory) {
  createCanvas = factory
}
export function setReliefRatio(ratio) {
  reliefRatio = ratio
}
