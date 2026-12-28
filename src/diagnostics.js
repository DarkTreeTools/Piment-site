// Un journal par import. Les anciens travaux asynchrones ne doivent pas alimenter le suivant.
let diagnosticLog = new Map()

function incidents() {
  return Array.from(diagnosticLog.values(), item => ({ ...item }))
}

function clearIncidents() {
  diagnosticLog = new Map()
  document.getElementById('diagnostics').open = false
  renderIncidents()
}

function incidentReporter() {
  const log = diagnosticLog
  return (source, error) => {
    if (log === diagnosticLog) report(source, error)
  }
}

function report(source, error) {
  // Les messages bruts peuvent contenir des URL et des coordonnées du parcours.
  const raw = String(error?.message ?? error)
  const status = raw.match(/^(?:Valhalla )?(?:HTTP )?([1-5]\d\d)$/)
  let message = 'données indisponibles ou invalides'
  if (status) message = 'HTTP ' + status[1]
  else if (error?.name === 'TimeoutError' || /timed out|timeout/i.test(raw)) message = 'délai dépassé'
  else if (/failed to fetch|networkerror|load failed/i.test(raw)) message = 'échec réseau'
  else if (raw === 'Aucune route reconnue') message = 'aucune route reconnue'
  const key = source + ':' + message
  if (diagnosticLog.has(key)) return
  diagnosticLog.set(key, { source, message, time: new Date().toISOString() })
  console.warn(source, message)
  renderIncidents()
}

function renderIncidents() {
  const panel = document.getElementById('diagnostics')
  const entries = incidents()
  const count = new Set(entries.map(item => item.source)).size
  panel.hidden = !count
  panel.querySelector('summary').textContent =
    count === 1 ? '⚠ 1 source en difficulté' : '⚠ ' + count + ' sources en difficulté'
  panel.querySelector('ul').replaceChildren(
    ...entries.map(({ source, message }) => {
      const line = document.createElement('li')
      line.textContent = source + ' (' + message + ')'
      return line
    }),
  )
}

export { incidentReporter, clearIncidents, report, incidents }
