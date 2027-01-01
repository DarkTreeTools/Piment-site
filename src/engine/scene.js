// Détache les objets du parcours précédent et libère les ressources associées.
import { state } from '../state.js'
export function clearRide(marker) {
  for (let m of [...state.S.children])
    if (!m.isLight && m !== marker && m.name !== 'Ciel' && !m.userData.routeOverlay) {
      state.S.remove(m)
      releaseResources(m)
    }
}

// Disposing GPU allocations leaves the CPU geometry and materials reusable.
export function releaseResources(m) {
  const resources = new Set()
  m.traverse(o => {
    if (o.isInstancedMesh) resources.add(o)
    resources.add(o.geometry)
    for (const material of [o.material].flat()) resources.add(material)
  })
  for (const resource of resources) resource?.dispose()
}
