// Longitude et latitude en radians. Coordonnées Mercator en fractions du monde.
export const rad = Math.PI / 180
export const circumferenceM = 40075017
export const earthRadiusM = 6371000
export const mercatorX = lon => 0.5 + lon / (2 * Math.PI)
export const mercatorZ = lat => 0.5 - Math.asinh(Math.tan(lat)) / (2 * Math.PI)
export const unitsPerMetre = (span, lat) => span / (circumferenceM * Math.cos(lat))

// Projection locale du GPX, avec continuité lors du franchissement de l’antiméridien.
export function localOffset(prev, lat, lon) {
  const delta = lon - prev.lon
  return {
    dx: earthRadiusM * Math.atan2(Math.sin(delta), Math.cos(delta)) * Math.cos((lat + prev.lat) / 2),
    dz: earthRadiusM * (prev.lat - lat),
  }
}

export function haversineMetres(a, b) {
  const h =
    Math.sin((b.lat - a.lat) / 2) ** 2 +
    Math.cos(a.lat) * Math.cos(b.lat) * Math.sin((b.lon - a.lon) / 2) ** 2
  return 2 * earthRadiusM * Math.asin(Math.min(1, Math.sqrt(h)))
}
