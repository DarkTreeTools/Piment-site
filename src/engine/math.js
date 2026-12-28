import * as THREE from '../../lib/three.module.js'

const T = THREE

const modelAssetScale = 0.5
const { sin, cos, PI } = Math,
  tau = 2 * PI,
  V = T.Vector3

export { T, V, PI, cos, sin, tau, modelAssetScale }
