// État graphique partagé. Le navigateur fournit la fabrique de canvas au démarrage.
import { T } from './math.js'
export const sun = new T.DirectionalLight(0xfff7dd, 2)
sun.position.set(-6, 10, 4)
export const waveTime = { value: 0 },
  fastTerrain = { value: false },
  mapLights = []
export let lightMode = true,
  reliefRatio = 1,
  createCanvas
export function configureCanvas(factory) {
  createCanvas = factory
}
export function setLightMode(enabled) {
  lightMode = enabled
}
export function setReliefRatio(ratio) {
  reliefRatio = ratio
}
