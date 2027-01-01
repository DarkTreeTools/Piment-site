import test from 'node:test'
import assert from 'node:assert/strict'
import { parseGPX } from '../src/world/gpx.js'

// The browser integration test covers XML decoding. These fixtures exercise
// segment accounting through the same namespace-aware DOM methods.
function node(localName, children=[], attributes={}, textContent='') {
  return {
    localName, textContent,
    getAttribute(key) { return attributes[key] ?? null },
    getElementsByTagNameNS(ns, name) {
      assert.equal(ns,'*')
      return children.flatMap(child => [
        ...(child.localName===name?[child]:[]),
        ...child.getElementsByTagNameNS(ns,name),
      ])
    },
  }
}
function parse(segments, route=false) {
  const root=node('gpx', segments.map(group=>node(route?'rte':'trkseg',group.map(([lon,e,time]) =>
    node(route?'rtept':'trkpt',[
      ...(e==null?[]:[node('ele',[],{},String(e))]),
      ...(time?[node('time',[],{},time)]:[]),
    ],{lon:String(lon),lat:'45'})))))
  class Parser { parseFromString() { return Object.assign(root,{documentElement:root}) } }
  return parseGPX('', Parser)
}

test('discarded fragments do not change the origin, elevation or validity', () => {
  const valid=[[1,0,'start'],[1.001,9,'later']]
  const trace=parse([[[-70,null]],valid,[[80,9000],[80,9000]],[[2,9],[2.001,4]]])
  assert.equal(trace.valid,true)
  assert.equal(trace.lo,0)
  assert.equal(trace.hi,9)
  assert.equal(trace.groups.length,2)
  assert.equal(trace.groups[0][0].x,0)
  assert.equal(trace.groups[0][0].time,'start')
  assert.equal(trace.groups[0][1].time,null)
  assert.ok(Math.abs(trace.total-parse([valid]).total*2)<1e-6)
  assert.deepEqual(trace.groups,parse([valid,[[2,9],[2.001,4]]]).groups)
})

test('routes, duplicate samples and missing heights retain their semantics', () => {
  const t=parse([[[0,10],[0,1000],[.01,null]]],true)
  assert.equal(t.valid,false)
  assert.equal(t.groups[0].length,2)
  assert.equal(t.hi,10)
  assert.throws(()=>parse([[[0,0],[200,1]]]), /invalides/)
  assert.throws(()=>parse([[[0,10],[0,10]]]), /Aucune trace/)
})
test('dropped sub-centimetre jitter cannot shift later coordinates', () => {
  const start = [1, 0], end = [1.02, 4]
  const jitter = Array.from({length:1000}, () => [1.0000001, 9000])
  assert.deepEqual(parse([[start, ...jitter, end]]), parse([[start, end]]))
})
