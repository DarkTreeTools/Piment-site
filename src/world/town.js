import { T } from '../engine/math.js'
// Shared, flat-coloured miniature kit. One geometry and one batch per silhouette.
function propNoise(x, z, salt = 0) {
  let n =
    Math.imul(Math.round(x * 4096), 1597334677) ^
    Math.imul(Math.round(z * 4096), 3812015801) ^
    Math.imul(salt, 1013904223)
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d)
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b)
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}
// Silhouettes for the miniature city. Both the catalogue and map use this builder.
const cityKit = {
  Maisons: ['Bungalow', 'Jumelé', 'Pignon', 'Rangée', 'Galerie', 'Lucarnes', 'Cottage', 'Pavillon', 'chalet'],
  'Plex et immeubles': ['Triplex', 'Escalier', 'Brique', 'Balcons', 'Cour', 'Duplex', 'Résidence'],
  Commerces: ['Dépanneur', 'Bistro', 'Station', 'Marché', 'Galerie marchande', 'Boutique'],
  'Centre-ville': ['Verrière', 'Hôtel', 'Gradins', 'Bureaux', 'Tour', 'Sommet'],
  Industrie: ['Entrepôt', 'Silos', 'Cheminées', 'Distribution', 'Atelier', 'Usine'],
  'Services publics': ['École', 'Hôpital', 'Caserne', 'Aréna', 'Bibliothèque', 'Mairie'],
  Patrimoine: ['Mansarde', 'Pierre', 'Basilique', 'Clocher', 'Bourg', 'Marinière', 'Phare'],
  Loisirs: ['Parc'],
}
const cityTypes = Object.values(cityKit).flat()
function buildTown(type, v, box, part, cone) {
  const n = cityTypes.indexOf(type),
    ivory = 0xffefd0,
    glass = 0x315369,
    slate = 0x394f60,
    copper = 0x40877d,
    brick = 0xc36343,
    gold = 0xf7b548
  const accent = [brick, copper, 0xd99a34, 0x487eb0, 0xb34744][(n + v * 3) % 5]
  const wall = [0xf2cc8d, 0xf0e1ba, 0x93c3b5, 0xeda47a, 0xd47d55, 0xffe4b1][(n + 3 * v) % 6]
  const roof = [slate, 0xb94f39, 0x457372, 0x455d76][(n + v) % 4]
  const B = (x, y, z, w, h, d, c) => box(c, x, y, z, w, h, d)
  const block = (x, z, w, h, d, c) => B(x, (h - 0.86) / 2, z, w, h + 0.86, d, c)
  const cyl = (x, y, z, r, h, c) => part(new T.CylinderGeometry(r, r, h, 10), c, x, y, z)
  function gable(x, y, z, w, d, h, c) {
    let g = new T.CylinderGeometry(1, 1, d, 3).rotateX(-Math.PI / 2).scale(w / Math.sqrt(3), h / 1.5, 1)
    part(g, c, x, y + h / 3, z)
  }
  function hip(x, y, z, w, d, h, c, top = 0.16) {
    part(
      new T.CylinderGeometry(top, 1, h, 4).rotateY(Math.PI / 4).scale(w * 0.707, 1, d * 0.707),
      c,
      x,
      y + h / 2,
      z,
    )
  }
  function windows(x, y, z, w, count, c = glass) {
    for (let j = 0; j < count; j++)
      B(x + w * ((j + 0.5) / count - 0.5), y, z, (w / count) * 0.53, 0.78, 0.13, c)
  }
  function door(x, z, c = accent) {
    B(x, 0.79, z, 0.76, 1.58, 0.18, c)
    B(x, 1.15, z + 0.1, 0.46, 0.49, 0.06, glass)
  }
  function crown(w, h, d) {
    B(0, h, 0, w + 0.22, 0.28, d + 0.22, slate)
    B(-w * 0.21, h + 0.36, 0, w * 0.31, 0.49, d * 0.48, 0x90a3a5)
  }
  function tree(x, z) {
    block(x, z, 0.19, 1.2, 0.19, 0x865537)
    part(new T.IcosahedronGeometry(0.85, 0).scale(0.83, 1.3, 0.83), v ? 0x699846 : 0x467f51, x, 1.56, z)
  }
  function cross(x, y, z) {
    B(x, y, z, 1.34, 0.4, 0.12, 0xe34936)
    B(x, y, z, 0.4, 1.34, 0.14, 0xe34936)
  }
  if (
    ['Bungalow', 'Jumelé', 'Pignon', 'Rangée', 'Galerie', 'Lucarnes', 'Mansarde', 'Pierre'].includes(type)
  ) {
    let count = type === 'Rangée' ? 3 : type === 'Jumelé' ? 2 : 1,
      w = 5.7 / count
    for (let j = 0; j < count; j++) {
      let x = w * (j - (count - 1) / 2),
        h = (type === 'Bungalow' ? 2.05 : count > 1 ? 3.65 : 2.9) + v * 0.24 + (j % 2) * 0.18
      block(x, 0, w - 0.04, h, 3.45, type === 'Pierre' ? 0xd6c5ad : j % 2 ? ivory : wall)
      if (type === 'Mansarde' || type === 'Lucarnes') {
        hip(x, h, 0, w + 0.45, 3.98, 1.85, roof, type === 'Mansarde' ? 0.66 : 0.32)
        for (let a of [-1.42, 1.42]) {
          B(a, h + 0.42, 1.52, 0.91, 0.91, 0.8, ivory)
          B(a, h + 0.4, 1.96, 0.5, 0.6, 0.1, glass)
          gable(a, h + 0.85, 1.55, 1.08, 1, 0.53, accent)
        }
      } else if (type === 'Bungalow') hip(0, h, 0, 6.15, 4, 1.28, roof, 0.44)
      else gable(x, h, 0, w + 0.16, 3.97, count > 1 ? 1.18 : 2.04, j % 2 ? slate : roof)
      door(x, 1.77, count > 1 ? glass : accent)
      if (count > 1) windows(x, h - 0.86, 1.74, w, 2)
      else {
        for (let f of [-1, 1]) windows(f * 1.68, 1.38, 1.76, 1.95, 2)
        if (type === 'Pignon' || type === 'Pierre') B(0, h + 0.52, 2, 0.69, 0.71, 0.1, ivory)
        if (type === 'Galerie' || type === 'Pierre') {
          B(0, 2.16, 2.17, 5.92, 0.25, 1.24, roof)
          B(0, 0.14, 2.19, 5.84, 0.3, 1.27, ivory)
          for (let xx of [-2.57, -0.77, 0.77, 2.57]) block(xx, 2.56, 0.14, 2.18, 0.14, ivory)
        }
        B(1.57, h + 0.93, -0.68, 0.56, 2.13, 0.65, brick)
      }
    }
  } else if (
    [
      'Triplex',
      'Escalier',
      'Brique',
      'Balcons',
      'Cour',
      'École',
      'Hôpital',
      'Caserne',
      'Bibliothèque',
    ].includes(type)
  ) {
    let floors = { Hôpital: 4, École: 2, Caserne: 1, Bibliothèque: 2, Balcons: 4 }[type] || 3
    let h = floors * 1.72 + 0.48 + v * 0.21,
      fac =
        type === 'Hôpital'
          ? ivory
          : type === 'Caserne'
            ? 0xd14632
            : type === 'Balcons'
              ? wall
              : v
                ? 0xb45b45
                : 0xcd7853
    block(0, 0, 5.6, h, 3.86, fac)
    crown(5.6, h, 3.86)
    for (let j = 0; j < floors; j++) {
      let y = 1.14 + j * 1.72
      windows(0, y, 1.95, 5.45, 4)
      B(2.82, y, 0, 0.1, 0.76, 2.43, glass)
      if (['Triplex', 'Balcons', 'Escalier'].includes(type)) {
        B(0, y - 0.86, 2.28, 4.92, 0.18, 0.8, ivory)
        B(0, y - 0.41, 2.62, 4.92, 0.16, 0.13, slate)
        for (let x of [-2.35, 0, 2.35]) B(x, y - 0.61, 2.62, 0.11, 0.43, 0.11, slate)
        if (type === 'Escalier' && j) box(slate, 0, y - 1.73, 2.95, 3.1, 0.23, 0.6, j % 2 ? 0.6 : -0.6)
      }
    }
    door(0, 2, ivory)
    if (type === 'Cour' || type === 'École')
      for (let f of [-1, 1]) block(2.15 * f, 2, 1.3, h * 0.74, 1.8, wall)
    if (type === 'Hôpital') {
      B(0, h + 0.5, 1.4, 1.82, 1.83, 1.2, ivory)
      cross(0, h + 0.5, 2.05)
    }
    if (type === 'Bibliothèque') {
      gable(0, h, 0, 6.4, 4.88, 1.47, copper)
      for (let x of [-2.4, -0.86, 0.86, 2.4]) block(x, 2.14, 0.31, h, 0.31, ivory)
    }
    if (type === 'Caserne') {
      for (let x of [-1.34, 1.34]) B(x, 0.94, 2.09, 2.13, 1.94, 0.32, ivory)
      block(-2, -1, 1.14, 4.93, 1.2, brick)
      B(-2, 5, -1, 1.42, 0.23, 1.4, slate)
    }
  } else if (['Dépanneur', 'Bistro', 'Station', 'Marché', 'Galerie marchande'].includes(type)) {
    let station = type === 'Station',
      h = station ? 1.9 : 2.6 + v * 0.33,
      d = station ? 1.8 : 3.6,
      z = station ? -1.39 : 0
    block(0, z, 5.8, h, d, wall)
    B(0, h, z, 6.02, 0.35, d + 0.36, accent)
    B(0, 1, z + d / 2 + 0.02, 4.93, 1.36, 0.17, glass)
    door(0.58, z + d / 2 + 0.15, ivory)
    if (station) {
      for (let x of [-1.76, 1.76]) {
        block(x, 1.43, 0.22, 2.43, 0.22, slate)
        block(x, 1.48, 0.66, 1.3, 0.64, brick)
      }
      B(0, 2.55, 1.44, 5.8, 0.4, 2.41, 0xe54e36)
      B(0, 2.8, 1.44, 5.74, 0.11, 2.36, ivory)
    } else {
      for (let i = 0; i < 9; i++) B((i - 4) * 0.6, 1.95, 2.17, 0.6, 0.35, 0.93, i % 2 ? ivory : accent)
      if (type === 'Marché') gable(0, h + 0.14, 0, 6.27, 4, 1.7, roof)
      if (type === 'Bistro')
        for (let x of [-1.6, 1.6]) {
          block(x, 2.96, 0.1, 1.5, 0.1, slate)
          cone(gold, x, 1.56, 2.96, 0.84, 0.48)
        }
      if (type === 'Galerie marchande') B(-1.3, h + 0.57, 0, 2.84, 1.05, 3.44, slate)
      if (type === 'Dépanneur') B(-1.18, h + 0.57, 1.63, 2.34, 1.1, 0.32, accent)
    }
  } else if (['Verrière', 'Hôtel', 'Gradins', 'Bureaux'].includes(type)) {
    let w = 4.78,
      z = 0,
      fac = type === 'Verrière' ? 0x468aa2 : type === 'Hôtel' ? wall : 0x698599
    for (let j = 0; j < 5 + v; j++) {
      if (type === 'Gradins' && j > 1) {
        w -= 0.62
        z -= 0.15
      }
      let y = 0.79 + j * 1.64
      B(0, y - 0.24, z, w, 2.11, w * 0.82, fac)
      B(0, y + 0.73, z, w + 0.25, 0.21, w * 0.82 + 0.22, ivory)
      if (type !== 'Verrière') windows(0, y, z + w * 0.41, w, 4)
    }
    if (type === 'Bureaux') block(-1.6, 0, 0.68, 9 + 1.64 * v, 4.3, slate)
    if (type === 'Hôtel') B(0, 1.74, 2.32, 3.7, 0.34, 1.23, brick)
    if (type === 'Verrière') for (let x of [-2, 0, 2]) block(x, 2, 0.13, 8.26 + v * 1.64, 0.14, 0xafdbdb)
  } else if (['Entrepôt', 'Silos', 'Cheminées', 'Distribution', 'Aréna'].includes(type)) {
    block(0, 0, 6.46, 2.9, 4.2, 0xb5bfc0)
    B(0, 2.76, 0, 6.62, 0.38, 4.37, accent)
    for (let x of [-2, 0, 2]) B(x, 0.97, 2.15, 1.45, 2, 0.16, slate)
    if (type === 'Silos')
      for (let x of [-2, 0, 2]) {
        cyl(x, 2.44, 0, 0.95, 5.9, ivory)
        cone(slate, x, 5.93, 0, 1.03, 1.25)
      }
    if (type === 'Entrepôt') for (let x of [-1.65, 1.65]) gable(x, 2.94, 0, 3.3, 4.6, 1.1, roof)
    if (type === 'Distribution') for (let x of [-2, 0, 2]) B(x, 0.54, 2.93, 1.24, 1.18, 1.7, ivory)
    if (type === 'Cheminées')
      for (let x of [-1.32, 1.32]) {
        cyl(x, 4.45, -0.6, 0.47, 5.6, brick)
        cyl(x, 6.38, -0.6, 0.49, 0.67, ivory)
      }
    if (type === 'Aréna')
      part(
        new T.CylinderGeometry(2.1, 2.1, 6.7, 12).rotateZ(Math.PI / 2).scale(1, 0.72, 1),
        ivory,
        0,
        2.92,
        0,
      )
  } else if (type === 'Basilique') {
    block(0, 0, 4.8, 4.36, 5.23, 0xe3c7a0)
    gable(0, 4.36, 0, 5.18, 5.7, 2.23, copper)
    door(0, 2.69, slate)
    part(new T.CylinderGeometry(0.62, 0.62, 0.16, 12).rotateX(Math.PI / 2), ivory, 0, 3.34, 2.67)
    part(new T.CylinderGeometry(0.46, 0.46, 0.17, 12).rotateX(Math.PI / 2), glass, 0, 3.34, 2.72)
    B(0, 3.34, 2.83, 0.075, 0.86, 0.05, ivory)
    B(0, 3.34, 2.83, 0.86, 0.075, 0.05, ivory)
    for (let x of [-1.98, 1.98]) {
      block(x, 2.17, 1.42, 6.35, 1.39, ivory)
      B(x, 5.26, 2.9, 0.71, 1.09, 0.16, glass)
      cone(copper, x, 7.96, 2.17, 1.11, 3.36)
      cone(gold, x, 9.75, 2.17, 0.23, 0.72)
    }
  } else if (type === 'Parc') {
    block(0, 0, 6.6, 0.18, 4.96, 0x80af60)
    {
      B(0, 0.28, 0, 6, 0.12, 0.65, ivory)
      for (let x of [-2, 0, 2]) tree(x, -1.22)
      tree(1.2, 1.26)
      tree(-1.2, 1.27)
    }
  } else return false
  return true
}

// Same profile identifiers for the terrain mask and gallery.
const naturalProfiles = [
  null,
  ['Milieu aquatique', 1, 0x498fae, ['vague']],
  ['Prairies naturelles', 6, 0xaac569, ['herbes', 'fleurs']],
  ['Broussailles', 5, 0x889c50, ['buisson', 'genévrier']],
  ['Falaises', 7, 0x786f65, ['paroi']],
  ['Tourbières', 9, 0x998758, ['sphaigne', 'linaigrette']],
  ['Marécages', 9, 0x507c67, ['saule', 'aulne']],
  ['Roselières et marais', 9, 0x91a867, ['roseaux', 'quenouille']],
  ['Battures et vase', 7, 0x988571, ['galets']],
  ['Plages et sable', 7, 0xe3c68d, ['oyat', 'galets']],
  ['Terrain rocheux', 7, 0x93928b, ['roche', 'bloc', 'galets']],
  null,
  ['Lichens et toundra', 10, 0xa5a46d, ['lichen', 'genévrier']],
  ['Neige et glace', 8, 0xe4f0f3, ['neige']],
  ['Forêt de feuillus', 2, 0x78b84d, ['erable', 'bouleau', 'chene']],
  ['Forêt de conifères', 2, 0x33755a, ['sapin', 'epinette', 'pin']],
  ['Forêt mixte', 2, 0x499954, ['bouleau', 'sapin', 'erable', 'epinette']],
]

export { naturalProfiles, propNoise, buildTown, cityKit }
