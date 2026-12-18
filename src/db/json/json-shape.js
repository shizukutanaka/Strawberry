function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateArrayOfObjects(parsed) {
  if (!Array.isArray(parsed)) {
    throw new Error('parsed JSON is not an array');
  }
  for (const [index, row] of parsed.entries()) {
    if (!isPlainObject(row)) {
      throw new Error(`array element at index ${index} is not a plain object`);
    }
  }
}

module.exports = { isPlainObject, validateArrayOfObjects };
