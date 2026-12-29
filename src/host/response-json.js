// Only complete, unambiguous objects can turn generated text into a host
// action or an acceptance decision. JSON.parse alone keeps the last duplicate.
export function responseObject(text) {
  if (typeof text !== 'string' || !text.trimStart().startsWith('{')) return null
  try {
    let fields = 0
    const parsed = JSON.parse(text, (_, value) => {
      if (typeof value === 'number' && (!Number.isFinite(value) ||
          Number.isInteger(value) && !Number.isSafeInteger(value))) throw new RangeError()
      if (value && typeof value === 'object' && !Array.isArray(value)) fields += Object.keys(value).length
      return value
    })
    // Consume complete JSON strings, including escaped quotes and embedded colons.
    for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/g)) if (token[1]) fields--
    return fields === 0 ? parsed : null
  } catch {
    return null
  }
}
