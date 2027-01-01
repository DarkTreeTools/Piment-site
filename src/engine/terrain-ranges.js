// Three clears updateRanges after uploading. A culled mesh may have
// pending changes from several frames. Keep their union until it is drawn.
export function markRange(attribute, start, end) {
  if (start >= end) return
  for (const range of attribute.updateRanges) {
    start = Math.min(start, range.start)
    end = Math.max(end, range.start + range.count)
  }
  attribute.clearUpdateRanges()
  attribute.addUpdateRange(start, end - start)
  attribute.needsUpdate = true
}
