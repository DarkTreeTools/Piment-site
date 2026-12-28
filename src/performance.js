// Un rapport par import. Les plages imbriquées ou parallèles ne se somment pas.
export function importTimings(id, start = performance.now()) {
  const rows = []
  const elapsed = () => Math.round(performance.now() - start)
  function begin(label) {
    const from = elapsed()
    return () => rows.push({ Étape: label, Début: from, Durée: elapsed() - from })
  }
  const milestones = {}
  function mark(label) {
    milestones[label] = elapsed()
  }
  function report(status) {
    console.groupCollapsed('Piment · Import ' + id + ' · ' + status + ' (ms)')
    console.table([milestones])
    console.table(rows.sort((a, b) => a.Début - b.Début))
    console.groupEnd()
  }
  return { begin, mark, report }
}
