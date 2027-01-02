// Use the same spacing along a contour regardless of curvature. Only
// junctions and end caps need the tighter road construction tolerance.
export function featureStep(width, junction=false) {
  return Math.max(.0008,width*(junction ? .17 : .44))
}
