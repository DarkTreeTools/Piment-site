export function replaceShader(source, pattern, replacement) {
  if (!(typeof pattern === 'string' ? source.includes(pattern) : pattern.test(source))) {
    throw Error('Fragment Three.js absent : ' + String(pattern).slice(0, 120))
  }
  return source.replace(pattern, replacement)
}
